import crypto from 'node:crypto';
import type {
  PairingStatus,
  TelegramReplyEntry,
  TelegramVipMessage,
} from '../src/domain/types';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const BOT_TOKEN_RE = /^\d{6,14}:[A-Za-z0-9_-]{20,80}$/;

let runtimeBotToken: string | null = (() => {
  const envVal = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (envVal && BOT_TOKEN_RE.test(envVal)) {
    return envVal;
  }
  return null;
})();

let runtimeBotUsername: string | null = null;
let lastUpdateOffset = 0;

function generateSixDigitCode(): string {
  const n = crypto.randomInt(100000, 999999);
  return `SL-${n}`;
}

let pairingCode = generateSixDigitCode();
let pairedChatId: string | null = (() => {
  const envChat = process.env.TELEGRAM_DEFAULT_CHAT_ID?.trim();
  if (envChat && /^-?\d+$/.test(envChat)) return envChat;
  return null;
})();
let pairedHandle: string | null = pairedChatId ? '@PairedTrader' : null;

export const SEEDED_VIP_MESSAGES: TelegramVipMessage[] = [
  {
    messageId: 'tg-seed-101',
    chatId: 'sandbox-macro',
    senderHandle: '@MacroDesk',
    senderTitle: 'VIP Macro & Rates',
    text: 'FOMC rate-hold odds repricing fast on Polymarket while ETH perp funding heats up — review Testnet hedge?',
    timestamp: new Date(Date.now() - 42_000).toISOString(),
    priority: 'URGENT',
    linkedPerpSymbol: 'ETH',
    linkedMarketQuery: 'fed',
    mode: 'sandbox-loopback',
    replies: [],
  },
  {
    messageId: 'tg-seed-102',
    chatId: 'sandbox-whale',
    senderHandle: '@HyperliquidWhale',
    senderTitle: 'HL Perp Flow Monitor',
    text: 'BTC perp basis expanding on Hyperliquid alongside spot ETF demand — watching breakout momentum.',
    timestamp: new Date(Date.now() - 195_000).toISOString(),
    priority: 'HIGH',
    linkedPerpSymbol: 'BTC',
    linkedMarketQuery: 'btc',
    mode: 'sandbox-loopback',
    replies: [],
  },
  {
    messageId: 'tg-seed-103',
    chatId: 'sandbox-ops',
    senderHandle: '@DevOpsOnCall',
    senderTitle: 'Desk Risk & Execution',
    text: 'SOL volatility expanding ahead of US close while you are in meeting — keep risk limits armed or stand down?',
    timestamp: new Date(Date.now() - 480_000).toISOString(),
    priority: 'NORMAL',
    linkedPerpSymbol: 'SOL',
    linkedMarketQuery: 'sol',
    mode: 'sandbox-loopback',
    replies: [],
  },
];

const vipMessages: TelegramVipMessage[] = SEEDED_VIP_MESSAGES.map(m => ({
  ...m,
  replies: [...m.replies],
}));

const INJECT_SCENARIOS: Array<{
  senderHandle: string;
  senderTitle: string;
  chatId: string;
  text: string;
  priority: 'URGENT' | 'HIGH';
  linkedPerpSymbol: string;
  linkedMarketQuery: string;
}> = [
  {
    senderHandle: '@MacroDesk',
    senderTitle: 'VIP Macro & Rates',
    chatId: 'sandbox-macro',
    text: 'FOMC hold odds surging +9¢ on Polymarket while ETH funding spikes — hedge ETH exposure?',
    priority: 'URGENT',
    linkedPerpSymbol: 'ETH',
    linkedMarketQuery: 'fed',
  },
  {
    senderHandle: '@HyperliquidWhale',
    senderTitle: 'HL Perp Flow Monitor',
    chatId: 'sandbox-whale',
    text: 'Aggressive BTC perp basis sweep on Hyperliquid alongside spot ETF inflow surge — review long trigger.',
    priority: 'URGENT',
    linkedPerpSymbol: 'BTC',
    linkedMarketQuery: 'btc',
  },
  {
    senderHandle: '@DeskRisk',
    senderTitle: 'Desk Risk & Execution',
    chatId: 'sandbox-ops',
    text: 'SOL volatility expanding ahead of US close while you are in meeting — hold risk limits or stand down?',
    priority: 'HIGH',
    linkedPerpSymbol: 'SOL',
    linkedMarketQuery: 'sol',
  },
];
let scenarioCursor = 0;

export function getPairingStatus(): PairingStatus {
  const botConnected = Boolean(runtimeBotToken);
  return {
    pairingCode,
    pairCommand: `/pair ${pairingCode}`,
    paired: Boolean(pairedChatId) || !botConnected,
    pairedChatId: pairedChatId ?? 'sandbox-macro',
    pairedHandle: pairedHandle ?? '@MacroDesk (Sandbox)',
    botConnected,
    botUsername: runtimeBotUsername,
    mode: botConnected && pairedChatId ? 'live-bot' : 'sandbox-loopback',
  };
}

export function rotatePairingCode(): PairingStatus {
  pairingCode = generateSixDigitCode();
  return getPairingStatus();
}

export async function connectTelegramBotToken(
  rawToken: string,
  optionalChatId?: string,
): Promise<{
  ok: boolean;
  status: PairingStatus;
  error?: string;
}> {
  const token = rawToken.trim();
  if (!BOT_TOKEN_RE.test(token)) {
    return {
      ok: false,
      status: getPairingStatus(),
      error: 'Invalid Telegram Bot Token format (expected <bot_id>:<secret>).',
    };
  }

  try {
    const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/getMe`, {
      signal: AbortSignal.timeout(6000),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      result?: { username?: string; first_name?: string };
      description?: string;
    };
    if (!res.ok || !data.ok || !data.result) {
      return {
        ok: false,
        status: getPairingStatus(),
        error: data.description || `Telegram API returned HTTP ${res.status}`,
      };
    }

    runtimeBotToken = token;
    runtimeBotUsername = data.result.username
      ? `@${data.result.username}`
      : data.result.first_name ?? '@SightlineG2Bot';
    if (optionalChatId && /^-?\d+$/.test(optionalChatId.trim())) {
      pairedChatId = optionalChatId.trim();
      pairedHandle = `Chat ${pairedChatId}`;
    }

    await pollLiveTelegramUpdates();
    return { ok: true, status: getPairingStatus() };
  } catch {
    return {
      ok: false,
      status: getPairingStatus(),
      error: 'Unable to reach api.telegram.org — check token or network.',
    };
  }
}

export async function pollLiveTelegramUpdates(): Promise<void> {
  if (!runtimeBotToken) return;
  try {
    const url = `${TELEGRAM_API_BASE}/bot${runtimeBotToken}/getUpdates?offset=${lastUpdateOffset}&limit=10&timeout=0`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const data = (await res.json()) as {
      ok?: boolean;
      result?: Array<{
        update_id: number;
        message?: {
          message_id: number;
          date: number;
          text?: string;
          chat: { id: number; title?: string; username?: string; first_name?: string };
          from?: { username?: string; first_name?: string };
        };
      }>;
    };
    if (!data.ok || !Array.isArray(data.result)) return;

    for (const upd of data.result) {
      lastUpdateOffset = Math.max(lastUpdateOffset, upd.update_id + 1);
      const msg = upd.message;
      if (!msg?.text) continue;
      const text = msg.text.trim();
      const chatIdStr = String(msg.chat.id);
      const handle = msg.from?.username
        ? `@${msg.from.username}`
        : msg.chat.username
          ? `@${msg.chat.username}`
          : msg.from?.first_name || 'TGUser';

      const digitsOnly = pairingCode.replace(/^SL-|^PAIR-/, '');
      if (
        text.toUpperCase().includes(pairingCode) ||
        new RegExp(`^/pair\\s+${digitsOnly}\\b`, 'i').test(text)
      ) {
        pairedChatId = chatIdStr;
        pairedHandle = handle;
        await sendTelegramOutboxMessage({
          chatId: chatIdStr,
          recipientHandle: handle,
          text: `[Sightline G2] Paired with Even Realities G2 HUD (${pairingCode}). Priority alerts & execution receipts active.`,
          kind: 'EXECUTION_RECEIPT',
        });
        continue;
      }

      const existingId = `tg-live-${msg.message_id}`;
      if (!vipMessages.some(m => m.messageId === existingId)) {
        const detectedSym = /\bbtc\b/i.test(text)
          ? 'BTC'
          : /\bsol\b/i.test(text)
            ? 'SOL'
            : /\bhype\b/i.test(text)
              ? 'HYPE'
              : 'ETH';

        vipMessages.unshift({
          messageId: existingId,
          chatId: chatIdStr,
          senderHandle: handle,
          senderTitle: msg.chat.title || 'Live Telegram Chat',
          text: text.slice(0, 280),
          timestamp: new Date(msg.date * 1000).toISOString(),
          priority: 'URGENT',
          linkedPerpSymbol: detectedSym,
          linkedMarketQuery: detectedSym.toLowerCase(),
          mode: 'live-bot',
          replies: [],
        });
      }
    }
    if (vipMessages.length > 25) vipMessages.length = 25;
  } catch {
    // Non-fatal
  }
}

export function injectSandboxVipAlert(customInput?: {
  senderHandle?: string;
  senderTitle?: string;
  text?: string;
  linkedPerpSymbol?: string;
  linkedMarketQuery?: string;
}): TelegramVipMessage {
  const preset = INJECT_SCENARIOS[scenarioCursor % INJECT_SCENARIOS.length];
  scenarioCursor += 1;

  const senderHandle =
    customInput?.senderHandle && /^@[A-Za-z0-9_]{2,28}$/.test(customInput.senderHandle.trim())
      ? customInput.senderHandle.trim()
      : preset.senderHandle;

  const rawText = customInput?.text?.trim();
  const text = rawText && rawText.length > 0 ? rawText.slice(0, 240) : preset.text;
  const linkedPerpSymbol =
    customInput?.linkedPerpSymbol?.toUpperCase() || preset.linkedPerpSymbol;
  const linkedMarketQuery =
    customInput?.linkedMarketQuery?.trim().toLowerCase() ||
    (customInput?.linkedPerpSymbol
      ? customInput.linkedPerpSymbol.trim().toLowerCase()
      : preset.linkedMarketQuery);

  const senderTitle =
    customInput?.senderTitle?.trim().slice(0, 36) ||
    (senderHandle === '@HyperliquidWhale'
      ? 'HL Perp Flow Monitor'
      : senderHandle === '@DeskRisk' || senderHandle === '@DevOpsOnCall'
        ? 'Desk Risk & Execution'
        : 'VIP Macro & Rates');

  const injected: TelegramVipMessage = {
    messageId: `tg-sim-${Date.now().toString(36).toUpperCase()}`,
    chatId: preset.chatId,
    senderHandle,
    senderTitle,
    text,
    timestamp: new Date().toISOString(),
    priority: 'URGENT',
    linkedPerpSymbol,
    linkedMarketQuery,
    mode: 'sandbox-loopback',
    replies: [],
  };

  vipMessages.unshift(injected);
  if (vipMessages.length > 25) vipMessages.length = 25;
  return injected;
}

export async function sendTelegramOutboxMessage(params: {
  chatId?: string;
  recipientHandle: string;
  text: string;
  kind: TelegramReplyEntry['kind'];
  sourceMessageId?: string;
}): Promise<{
  messageId: string;
  mode: 'sandbox-loopback' | 'live-bot';
  recipientHandle: string;
  text: string;
}> {
  const targetChatId = pairedChatId || params.chatId || 'sandbox-macro';
  let deliveredLiveId: string | null = null;

  if (runtimeBotToken && /^-?\d+$/.test(targetChatId)) {
    try {
      const res = await fetch(`${TELEGRAM_API_BASE}/bot${runtimeBotToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: targetChatId,
          text: params.text,
        }),
        signal: AbortSignal.timeout(6000),
      });
      const json = (await res.json()) as { ok?: boolean; result?: { message_id?: number } };
      if (res.ok && json.ok && json.result?.message_id) {
        deliveredLiveId = `tg-msg-${json.result.message_id}`;
      }
    } catch {
      deliveredLiveId = null;
    }
  }

  const messageId =
    deliveredLiveId ?? `tg-loop-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const mode: 'sandbox-loopback' | 'live-bot' = deliveredLiveId ? 'live-bot' : 'sandbox-loopback';

  const replyEntry: TelegramReplyEntry = {
    replyId: messageId,
    text: params.text,
    sentAt: new Date().toISOString(),
    kind: params.kind,
  };

  const targetMsg =
    (params.sourceMessageId && vipMessages.find(m => m.messageId === params.sourceMessageId)) ||
    vipMessages.find(m => m.senderHandle === params.recipientHandle) ||
    vipMessages[0];

  if (targetMsg) {
    targetMsg.replies.unshift(replyEntry);
  }

  return {
    messageId,
    mode,
    recipientHandle: params.recipientHandle,
    text: params.text,
  };
}

export async function getTelegramVipMessages(): Promise<TelegramVipMessage[]> {
  await pollLiveTelegramUpdates();
  return vipMessages.map(m => ({ ...m, replies: [...m.replies] }));
}
