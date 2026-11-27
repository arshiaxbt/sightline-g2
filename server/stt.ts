import { parseVoiceIntent, type VoiceIntentContext } from '../src/domain/intentParser';
import { computePcm16Rms } from '../src/domain/marketMath';
import type { SttResponse } from '../src/domain/types';

export { computePcm16Rms };

const SAMPLE_RATE_HZ = 16_000;
const NUM_CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const SILENCE_RMS_THRESHOLD_INT16 = 150;

/**
 * Frames raw 16kHz mono s16le PCM bytes from Even G2 `audioEvent.audioPcm`
 * into a standard 44-byte RIFF/WAVE file buffer and computes RMS energy + VAD.
 */
export function framePcm16leToWav(pcmBytes: Uint8Array): {
  wavBuffer: Buffer;
  durationMs: number;
  rmsEnergy: number;
  pcmRmsInt16: number;
  voiceDetected: boolean;
} {
  const evenByteLen = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const sampleCount = evenByteLen / 2;
  const durationMs = Math.round((sampleCount / SAMPLE_RATE_HZ) * 1000);

  const pcmRmsInt16 = computePcm16Rms(pcmBytes);
  const rmsEnergy = Number((pcmRmsInt16 / 32768).toFixed(4));
  const voiceDetected = pcmRmsInt16 >= SILENCE_RMS_THRESHOLD_INT16 && sampleCount >= 400;

  const byteRate = (SAMPLE_RATE_HZ * NUM_CHANNELS * BITS_PER_SAMPLE) / 8;
  const blockAlign = (NUM_CHANNELS * BITS_PER_SAMPLE) / 8;
  const wavBuffer = Buffer.alloc(44 + evenByteLen);

  wavBuffer.write('RIFF', 0, 'ascii');
  wavBuffer.writeUInt32LE(36 + evenByteLen, 4);
  wavBuffer.write('WAVE', 8, 'ascii');
  wavBuffer.write('fmt ', 12, 'ascii');
  wavBuffer.writeUInt32LE(16, 16);
  wavBuffer.writeUInt16LE(1, 20);
  wavBuffer.writeUInt16LE(NUM_CHANNELS, 22);
  wavBuffer.writeUInt32LE(SAMPLE_RATE_HZ, 24);
  wavBuffer.writeUInt32LE(byteRate, 28);
  wavBuffer.writeUInt16LE(blockAlign, 32);
  wavBuffer.writeUInt16LE(BITS_PER_SAMPLE, 34);
  wavBuffer.write('data', 36, 'ascii');
  wavBuffer.writeUInt32LE(evenByteLen, 40);

  if (evenByteLen > 0) {
    Buffer.from(pcmBytes.buffer, pcmBytes.byteOffset, evenByteLen).copy(wavBuffer, 44);
  }

  return { wavBuffer, durationMs, rmsEnergy, pcmRmsInt16, voiceDetected };
}

async function tryCloudWhisperTranscription(wavBuffer: Buffer): Promise<string | null> {
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();

  const useGroq = Boolean(groqKey && groqKey !== 'YOUR_GROQ_API_KEY_HERE');
  const useOpenAi = Boolean(openaiKey && openaiKey !== 'YOUR_OPENAI_API_KEY_HERE');
  if (!useGroq && !useOpenAi) {
    return null;
  }

  const endpoint = useGroq
    ? 'https://api.groq.com/openai/v1/audio/transcriptions'
    : 'https://api.openai.com/v1/audio/transcriptions';
  const model = useGroq ? 'whisper-large-v3-turbo' : 'whisper-1';
  const token = useGroq ? groqKey! : openaiKey!;

  try {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' });
    form.append('file', blob, 'g2-voice.wav');
    form.append('model', model);
    form.append('language', 'en');

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(7500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { text?: string };
    return data.text?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Honest Voice Pipeline:
 * NEVER fabricates a synthetic trade command (such as "Short 250 ETH perp") on silent
 * or unrecognized audio! Returns `unrecognized: true` with `proposal: null` so the G2 HUD
 * prompts a safe retry instead of proposing an unintended trade.
 */
export async function processVoiceInput(params: {
  pcmBase64?: string;
  audioBase64?: string;
  transcriptHint?: string;
  context: VoiceIntentContext;
}): Promise<SttResponse> {
  let pcmBytes = new Uint8Array(0);
  const rawB64 = params.audioBase64 ?? params.pcmBase64;
  if (rawB64 && typeof rawB64 === 'string') {
    const cleanB64 = rawB64.slice(0, 600_000);
    pcmBytes = new Uint8Array(Buffer.from(cleanB64, 'base64'));
  }

  const { wavBuffer, durationMs, rmsEnergy, pcmRmsInt16, voiceDetected } =
    framePcm16leToWav(pcmBytes);

  let transcript = params.transcriptHint?.trim() || '';
  let engine: SttResponse['engine'] = 'browser-hint';

  if (!transcript && voiceDetected && pcmBytes.byteLength >= 800) {
    const whisperText = await tryCloudWhisperTranscription(wavBuffer);
    if (whisperText) {
      transcript = whisperText;
      engine = 'cloud-whisper';
    }
  }

  if (!transcript) {
    const reason =
      pcmRmsInt16 < SILENCE_RMS_THRESHOLD_INT16
        ? 'No speech detected (PCM RMS < 150 silence floor)'
        : 'No speech detected or STT key unset';
    return {
      ok: true,
      transcript: '',
      unrecognized: true,
      reason,
      wavBytesLength: wavBuffer.byteLength,
      durationMs,
      rmsEnergy,
      pcmRmsInt16,
      voiceDetected: false,
      engine: 'unrecognized-silence',
      proposal: null,
    };
  }

  const proposal = parseVoiceIntent(transcript, params.context);

  return {
    ok: true,
    transcript,
    unrecognized: false,
    wavBytesLength: wavBuffer.byteLength,
    durationMs,
    rmsEnergy,
    pcmRmsInt16,
    voiceDetected: true,
    engine,
    proposal,
  };
}
