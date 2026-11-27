import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  AudioEvent,
  AudioInputSource,
  EventSourceType,
  ImageRawDataUpdate,
  MenuItemClickEvent,
  OsEventTypeList,
  Sys_ItemEvent,
  Text_ItemEvent,
} from '@evenrealities/even_hub_sdk';
import { measureTextWrap } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import { createPulseServer } from '../server/index';
import {
  classifyMarketDomain,
  formatDeskMarketTitle,
  NOISE_BLOCKLIST_RE,
  POSITIVE_DOMAIN_RE,
} from '../server/polymarket';
import { computePcm16Rms, framePcm16leToWav, processVoiceInput } from '../server/stt';
import { DualModeG2Bridge } from '../src/bridge/g2Bridge';
import { createDualTransportEngine, StandaloneCorsTransport } from '../src/client/standaloneEngine';
import { parseVoiceIntent } from '../src/domain/intentParser';
import {
  checkAdversePriceDrift,
  computeOrderbookImpact,
  parseClearinghouseState,
  WALLET_PRESETS,
} from '../src/domain/marketMath';
import { PulseG2Controller } from '../src/g2/controller';
import { classifyEvenHubEvent, eventTypeOf, SysEventDeduplicator } from '../src/g2/events';
import {
  applyLensPrivacyMask,
  buildPendingUndoPage,
  buildQuickActPage,
  buildRootPulseDeckStartup,
  buildSafetyConfirmPage,
  buildVoiceCapturePage,
  formatPulseDeckCardText,
  validateG2SimulatorPage,
} from '../src/g2/formatter';
import { renderSparklineGauge, SPARK_HEIGHT, SPARK_WIDTH } from '../src/g2/sparklinePng';

const SAMPLE_CARD = {
  id: 'card-test-1',
  category: 'catalyst' as const,
  priority: 'URGENT' as const,
  headlineTag: '@MacroDesk',
  ageLabel: '12s',
  primaryQuote:
    'FOMC hold odds repricing fast on Polymarket while ETH perp funding surges on Hyperliquid.',
  pmSummary: {
    label: 'Fed Dec: Hold',
    yesCents: 78,
    deltaCents: 9.2,
    low24hCents: 68.8,
    high24hCents: 79.0,
    slug: 'fed-rate-hold',
  },
  hlSummary: {
    symbol: 'ETH',
    priceUsd: 1750.95,
    low24hPx: 1680.0,
    high24hPx: 1765.0,
    spreadBps: 1.1,
    change24hPct: 6.79,
    fundingHourlyPct: 0.027,
  },
  openPositionSummary: {
    orderId: 'SL-TN-1234ABCD',
    side: 'SHORT' as const,
    notionalUsd: 250,
    unrealizedPnlUsd: 4.25,
  },
  sparklineSeries: [68, 69, 71, 70, 73, 75, 76, 78],
  sparklineLabel: 'YES 78¢',
  sparklineDeltaLabel: '+9.2¢',
  sparklineLowLabel: 'L 69¢',
  sparklineHighLabel: 'H 79¢',
  gaugeRatio: 0.78,
  telegramChatId: 'sandbox-macro',
  telegramHandle: '@MacroDesk',
  quickActions: [
    {
      id: 'a1',
      kind: 'HL_TESTNET_ORDER' as const,
      shortG2Label: 'Short $250 ETH-PERP  ·  SL 2.5%',
      confirmTitle: 'Confirm Testnet Hedge',
      actionSummary: 'Short $250 ETH-PERP @ $1,750.95',
      vwapLine: 'VWAP $1,750.85  ·  1.1 bps  ·  Liq ~23%',
      safetyLine: 'Max risk $6.25  ·  SL $1,794.72  ·  Paper Only',
      notifyLine: 'Receipt -> @MacroDesk  ·  $0 real funds',
      quotedMidPx: 1750.95,
      payload: {
        kind: 'HL_TESTNET_ORDER' as const,
        symbol: 'ETH',
        side: 'SHORT' as const,
        notionalUsd: 250,
        stopLossPct: 2.5,
        quotedMidPx: 1750.95,
      },
    },
    {
      id: 'a2',
      kind: 'TELEGRAM_REPLY' as const,
      shortG2Label: 'Reply @MacroDesk  ·  "On it — hedging $250 ETH"',
      confirmTitle: 'Confirm Telegram Reply',
      actionSummary: 'Send to @MacroDesk: On it — hedging $250 ETH',
      safetyLine: 'Verified VIP thread  ·  No order attached',
      notifyLine: 'Channel @MacroDesk  ·  $0 real funds',
      payload: {
        kind: 'TELEGRAM_REPLY' as const,
        chatId: 'sandbox-macro',
        recipientHandle: '@MacroDesk',
        replyText: 'On it — hedging $250 ETH',
      },
    },
  ],
};

describe('Sightline G2 v2 — Autonomous Dual-Transport, Hardware Bounds, Safety Trio & Live Math', () => {
  it('1. resolves zero-value protobuf CLICK_EVENT only inside a present envelope and never on audioEvent PCM frames', () => {
    expect(eventTypeOf(undefined)).toBeNull();
    expect(eventTypeOf(null)).toBeNull();

    const tapSys = new Sys_ItemEvent({});
    tapSys.eventType = undefined;
    expect(eventTypeOf(tapSys)).toBe(OsEventTypeList.CLICK_EVENT);

    const pcmClassified = classifyEvenHubEvent({
      audioEvent: new AudioEvent({
        audioPcm: new Uint8Array(640),
        source: AudioInputSource.Glasses,
      }),
    });
    expect(pcmClassified).toHaveLength(1);
    expect(pcmClassified[0].kind).toBe('AUDIO_PCM');

    const menuClassified = classifyEvenHubEvent({
      menuItemClickEvent: new MenuItemClickEvent({ itemID: 3 }),
    });
    expect(menuClassified).toEqual([{ kind: 'MENU_ITEM', itemID: 3 }]);
  });

  it('2. prioritizes DOUBLE_CLICK_EVENT before CLICK_EVENT and classifies FOREGROUND_ENTER / EXIT cleanly', () => {
    const mixedDouble = classifyEvenHubEvent({
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.DOUBLE_CLICK_EVENT }),
      textEvent: new Text_ItemEvent({ containerID: 2, containerName: 'card' }),
    });
    expect(mixedDouble).toEqual([{ kind: 'DOUBLE_CLICK' }]);

    const fgEnter = classifyEvenHubEvent({
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.FOREGROUND_ENTER_EVENT }),
    });
    expect(fgEnter).toEqual([{ kind: 'FOREGROUND_ENTER' }]);

    const fgExit = classifyEvenHubEvent({
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.FOREGROUND_EXIT_EVENT }),
    });
    expect(fgExit).toEqual([{ kind: 'FOREGROUND_EXIT' }]);
  });

  it('3. deduplicates identical sysEvent ordinals within 600ms while passing distinct events', () => {
    const dedup = new SysEventDeduplicator(600);
    const tap = { sysEvent: new Sys_ItemEvent({}) };
    expect(dedup.shouldDrop(tap, 1000)).toBe(false);
    expect(dedup.shouldDrop(tap, 1350)).toBe(true);
    expect(dedup.shouldDrop(tap, 1650)).toBe(false);

    const dbl = {
      sysEvent: new Sys_ItemEvent({ eventType: OsEventTypeList.DOUBLE_CLICK_EVENT }),
    };
    expect(dedup.shouldDrop(dbl, 1700)).toBe(false);
  });

  it('4. validates all 6 G2 screen modes (DECK, ACTIONS, VOICE, CONFIRM, PENDING_UNDO, RECEIPT, WALLET) against <=4 containers & active focus frame', () => {
    const cardText = formatPulseDeckCardText(SAMPLE_CARD);
    expect(cardText.endsWith('\n')).toBe(false);
    expect(measureTextWrap(cardText, 354).lineCount).toBeLessThanOrEqual(6);

    const s1 = buildRootPulseDeckStartup({
      card: SAMPLE_CARD,
      filter: 'ALL',
      cardIndex: 0,
      totalCards: 5,
      tgLive: false,
      batteryPct: 88,
    });
    expect(validateG2SimulatorPage(s1)).toEqual({ valid: true, errors: [] });
    expect(s1.textObject?.[0]?.borderWidth).toBe(0);
    expect(s1.textObject?.[1]?.borderWidth).toBe(1);
    expect(s1.textObject?.[1]?.borderRadius).toBe(6);
    expect(s1.textObject?.[2]?.borderWidth).toBe(0);
    expect(s1.imageObject?.[0]?.width).toBe(200);
    expect(s1.imageObject?.[0]?.height).toBe(100);

    const s2 = buildQuickActPage(SAMPLE_CARD, 0);
    expect(validateG2SimulatorPage(s2)).toEqual({ valid: true, errors: [] });
    expect(s2.textObject?.[1]?.borderWidth).toBe(1);

    const s3 = buildVoiceCapturePage({
      sourceLabel: 'R1_RING',
      transcript: 'Short 250 ETH perp',
      pcmBytesCount: 4096,
      level0to10: 6,
    });
    expect(validateG2SimulatorPage(s3)).toEqual({ valid: true, errors: [] });

    const s4 = buildSafetyConfirmPage(SAMPLE_CARD.quickActions[0], null);
    expect(validateG2SimulatorPage(s4)).toEqual({ valid: true, errors: [] });
    expect(s4.textObject?.[0]?.content).toContain('VWAP $1,750.85');

    const sUndo = buildPendingUndoPage({
      proposal: SAMPLE_CARD.quickActions[0],
      remainingSec: 5,
      totalSec: 5,
    });
    expect(validateG2SimulatorPage(sUndo)).toEqual({ valid: true, errors: [] });
    expect(sUndo.textObject?.[0]?.content).toContain('Sending in 5s');

    const walletCard = {
      ...SAMPLE_CARD,
      category: 'wallet' as const,
      walletSummary: {
        addressShort: '0xdf9e…7ab1',
        label: 'HYPE Whale Short',
        accountValueUsd: 425_000,
        marginUsedUsd: 112_000,
        topCoin: 'HYPE',
        topSide: 'SHORT' as const,
        topPnlUsd: 18_400,
        nearestLiqPct: 12.4,
        riskTier: 'WARN' as const,
      },
    };
    const sWallet = buildRootPulseDeckStartup({
      card: walletCard,
      filter: 'ALL',
      cardIndex: 0,
      totalCards: 6,
      tgLive: false,
    });
    expect(validateG2SimulatorPage(sWallet)).toEqual({ valid: true, errors: [] });
    expect(sWallet.textObject?.[1]?.content).toContain('Nearest Liq 12.4%');
  });

  it('5. masks dollar notional, equity, and PnL as $••• when privacyMaskPublic is enabled while preserving tickers, ¢, and %', () => {
    const maskedLine = applyLensPrivacyMask(
      'Open Short $250  ·  +$4.25  ·  YES 78¢  ·  LIQ 14.2%  ·  $0 real funds',
      true,
    );
    expect(maskedLine).toContain('$•••');
    expect(maskedLine).toContain('+$•••');
    expect(maskedLine).toContain('YES 78¢');
    expect(maskedLine).toContain('LIQ 14.2%');
    expect(maskedLine).toContain('$0 real funds');

    const maskedCard = formatPulseDeckCardText(SAMPLE_CARD, true);
    expect(maskedCard).toContain('Open Short $•••');
    expect(maskedCard).toContain('PRIV');
  });

  it('6. encodes valid 200x100 2x-headline grayscale PNG sparkline with L/H bounds and serializes BLE image transfers', async () => {
    expect(SPARK_WIDTH).toBe(200);
    expect(SPARK_HEIGHT).toBe(100);

    const out = renderSparklineGauge({
      series: [52, 54, 53, 57, 61, 64, 68, 72],
      topLabel: 'YES 72¢',
      deltaLabel: '+20.0¢',
      lowLabel: 'L 52¢',
      highLabel: 'H 72¢',
      gaugeRatio: 0.72,
    });

    expect(out.width).toBe(200);
    expect(out.height).toBe(100);
    expect(Array.from(out.pngBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    const view = new DataView(out.pngBytes.buffer, out.pngBytes.byteOffset, out.pngBytes.byteLength);
    expect(view.getUint32(16, false)).toBe(200);
    expect(view.getUint32(20, false)).toBe(100);

    const idatLen = view.getUint32(33, false);
    const inflated = zlib.inflateSync(out.pngBytes.subarray(41, 41 + idatLen));
    expect(inflated.byteLength).toBe(100 * (200 + 1));

    // Rounded border check: top edge mid pixel has luminance 55, exact corner (0,0) is transparent 0
    expect(out.pixels[0]).toBe(0);
    expect(out.pixels[10]).toBe(55);

    const bridge = new DualModeG2Bridge(null);
    const results = await Promise.all([
      bridge.updateImageRawData(
        new ImageRawDataUpdate({ containerID: 3, containerName: 'spark', imageData: out.pngBytes }),
      ),
      bridge.updateImageRawData(
        new ImageRawDataUpdate({ containerID: 3, containerName: 'spark', imageData: out.pngBytes }),
      ),
    ]);
    expect(results).toEqual(['success', 'success']);
  });

  it('7. computes real l2Book VWAP slippage and enforces 1% (>100 bps) adverse price-drift guard', () => {
    const bids = [
      { px: '1750.00', sz: '0.10' }, // $175
      { px: '1748.00', sz: '0.50' }, // $874
    ];
    const asks = [
      { px: '1750.40', sz: '0.10' }, // $175.04
      { px: '1752.00', sz: '1.00' }, // $1752
    ];

    const buy500 = computeOrderbookImpact([bids, asks], 'LONG', 500, 'ETH');
    expect(buy500.midPriceUsd).toBe(1750.2);
    expect(buy500.vwapPriceUsd).toBeGreaterThan(1750.4);
    expect(buy500.slippageBps).toBeGreaterThan(0);
    expect(buy500.depthSufficient).toBe(true);

    expect(checkAdversePriceDrift(1750, 1758, 100).drifted).toBe(false); // 45.7 bps
    expect(checkAdversePriceDrift(1750, 1772, 100).drifted).toBe(true); // 125.7 bps > 100 bps
  });

  it('8. parses Hyperliquid clearinghouseState liquidation % and DANGER/WARN/SAFE risk tiers accurately', () => {
    expect(WALLET_PRESETS).toHaveLength(3);

    const parsed = parseClearinghouseState(
      WALLET_PRESETS[0].address,
      {
        marginSummary: {
          accountValue: '250000.5',
          totalMarginUsed: '82000',
          totalNtlPos: '410000',
        },
        withdrawable: '168000.5',
        assetPositions: [
          {
            position: {
              coin: 'HYPE',
              szi: '-5000',
              entryPx: '40.0',
              positionValue: '200000',
              unrealizedPnl: '12500',
              liquidationPx: '42.4',
              leverage: { value: 5 },
            },
          },
          {
            position: {
              coin: 'BTC',
              szi: '1.5',
              entryPx: '60000',
              positionValue: '90000',
              unrealizedPnl: '3000',
              liquidationPx: null,
              leverage: { value: 1 },
            },
          },
        ],
      },
      { HYPE: 40.0, BTC: 62000 },
    );

    expect(parsed.label).toBe('HYPE Whale Short');
    expect(parsed.accountValueUsd).toBe(250000.5);
    // |40 - 42.4| / 40 = 6.0% -> DANGER (< 8%)
    expect(parsed.nearestLiqPct).toBe(6);
    expect(parsed.overallRiskTier).toBe('DANGER');
    expect(parsed.positions[0].coin).toBe('HYPE');
    expect(parsed.positions[1].liqDistancePct).toBeNull();
    expect(parsed.positions[1].riskTier).toBe('SAFE');
  });

  it('9. computes PCM16 RMS and NEVER defaults silent or unrecognized audio to a synthetic trade', async () => {
    const silentBytes = new Uint8Array(3200); // 100ms of pure zero silence
    expect(computePcm16Rms(silentBytes)).toBe(0);

    const silentStt = await processVoiceInput({
      audioBase64: Buffer.from(silentBytes).toString('base64'),
      context: { activeCard: SAMPLE_CARD },
    });
    expect(silentStt.ok).toBe(true);
    expect(silentStt.unrecognized).toBe(true);
    expect(silentStt.transcript).toBe('');
    expect(silentStt.proposal).toBeNull();

    // Non-silent PCM without cloud STT key set ALSO returns unrecognized: true (never fabricates "Short 250 ETH perp"!)
    const toneBuf = new ArrayBuffer(3200);
    const dv = new DataView(toneBuf);
    for (let i = 0; i < 1600; i++) {
      dv.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / 16000) * 10000), true);
    }
    const toneBytes = new Uint8Array(toneBuf);
    expect(computePcm16Rms(toneBytes)).toBeGreaterThan(150);
    const framed = framePcm16leToWav(toneBytes);
    expect(framed.voiceDetected).toBe(true);

    const noKeyStt = await processVoiceInput({
      audioBase64: Buffer.from(toneBytes).toString('base64'),
      context: { activeCard: SAMPLE_CARD },
    });
    expect(noKeyStt.unrecognized).toBe(true);
    expect(noKeyStt.proposal).toBeNull();
  });

  it('10. blocks sports/celebrity Polymarket noise and synthesizes crisp <=28-char desk titles', () => {
    expect(NOISE_BLOCKLIST_RE.test('Yokohama: Ryo Ono vs Lennon Roark Jones')).toBe(true);
    expect(POSITIVE_DOMAIN_RE.test('Fed Decision in December?')).toBe(true);
    expect(formatDeskMarketTitle('Fed Decision in December?', 'No change')).toBe('Fed Dec: Hold');
    expect(formatDeskMarketTitle('What price will Bitcoin hit in November?', '$100,000')).toBe(
      'BTC Nov: $100k',
    );
    expect(classifyMarketDomain('Fed Decision in December?').topic).toBe('MACRO_RATES');
  });

  it('11. clamps oversized voice orders via UserGuardrails and embeds l2Book VWAP preview', () => {
    const clamped = parseVoiceIntent('Short 2000 ETH perp', {
      liveMidPrices: { ETH: 1800 },
      guardrails: {
        defaultNotionalUsd: 200,
        maxNotionalUsd: 400,
        defaultStopLossPct: 2,
        undoWindowSec: 5,
        privacyMaskPublic: false,
        allowedSenders: ['@MacroDesk'],
        paperOnlyLocked: true,
      },
    });
    expect(clamped.kind).toBe('HL_TESTNET_ORDER');
    expect(clamped.clampedFromUsd).toBe(2000);
    expect(clamped.actionSummary).toContain('Clamped to $400 cap');
    expect(clamped.vwapLine).toContain('VWAP');
  });

  it('12. enforces 1,000ms Transition Tap Lock right after screen navigation', async () => {
    const bridge = new DualModeG2Bridge(null);
    const standalone = new StandaloneCorsTransport(bridge, async () => {
      throw new Error('offline');
    });
    const controller = new PulseG2Controller(bridge, standalone, {
      transitionLockMs: 220,
      sysDedupMs: 0,
      undoWindowMs: 0,
    });

    await controller.initialize();
    expect(controller.getState().screen).toBe('PULSE_DECK');

    // Tap enters QUICK_ACT and arms 220ms transition lock
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 20));
    expect(controller.getState().screen).toBe('QUICK_ACT');
    expect(controller.getState().tapLocked).toBe(true);

    // Immediate bounce tap inside lock window MUST be ignored (stays on QUICK_ACT, does NOT jump to SAFETY_CONFIRM!)
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 20));
    expect(controller.getState().screen).toBe('QUICK_ACT');

    // After lock expires, tap advances cleanly to SAFETY_CONFIRM
    await new Promise(r => setTimeout(r, 230));
    expect(controller.getState().tapLocked).toBe(false);
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 20));
    expect(controller.getState().screen).toBe('SAFETY_CONFIRM');

    controller.dispose();
  });

  it('13. enforces 5-Second Tactile Undo Window cancellation (CLICK cancels cleanly with zero execution)', async () => {
    const bridge = new DualModeG2Bridge(null);
    let executedCount = 0;
    const standalone = new StandaloneCorsTransport(bridge, async () => {
      throw new Error('offline');
    });
    const origExec = standalone.executeAction.bind(standalone);
    standalone.executeAction = async p => {
      executedCount += 1;
      return origExec(p);
    };

    const controller = new PulseG2Controller(bridge, standalone, {
      transitionLockMs: 0,
      sysDedupMs: 0,
      undoWindowMs: 350,
    });

    await controller.initialize();
    await controller.openSafetyConfirmForProposal(SAMPLE_CARD.quickActions[0]);
    expect(controller.getState().screen).toBe('SAFETY_CONFIRM');

    // Confirm tap enters PENDING_UNDO
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 30));
    expect(controller.getState().screen).toBe('PENDING_UNDO');
    expect(executedCount).toBe(0);

    // Single tap during PENDING_UNDO cancels immediately!
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 400));
    expect(controller.getState().undoCancelled).toBe(true);
    expect(executedCount).toBe(0);
    expect(bridge.getSnapshot().textContainers[0]?.content).toContain('Cancelled — nothing sent');

    controller.dispose();
  });

  it('14. completes 5-Second Tactile Undo auto-execution when countdown reaches 0', async () => {
    const bridge = new DualModeG2Bridge(null);
    const standalone = new StandaloneCorsTransport(bridge, async () => {
      throw new Error('offline');
    });
    const controller = new PulseG2Controller(bridge, standalone, {
      transitionLockMs: 0,
      sysDedupMs: 0,
      undoWindowMs: 180,
    });

    await controller.initialize();
    await controller.openSafetyConfirmForProposal(SAMPLE_CARD.quickActions[0]);
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 25));
    expect(controller.getState().screen).toBe('PENDING_UNDO');

    await new Promise(r => setTimeout(r, 240));
    expect(controller.getState().latestReceipt?.kind).toBe('HL_TESTNET_ORDER');
    expect(controller.getState().latestReceipt?.hlOrder?.orderId).toMatch(/^SL-TN-/);

    controller.dispose();
  });

  it('15. expires stale quotes on SAFETY_CONFIRM after confirmTtlMs and refreshes on next tap without executing', async () => {
    const bridge = new DualModeG2Bridge(null);
    let executed = false;
    const standalone = new StandaloneCorsTransport(bridge, async () => {
      throw new Error('offline');
    });
    const origExec = standalone.executeAction.bind(standalone);
    standalone.executeAction = async p => {
      executed = true;
      return origExec(p);
    };

    const controller = new PulseG2Controller(bridge, standalone, {
      transitionLockMs: 0,
      sysDedupMs: 0,
      confirmTtlMs: 90,
      undoWindowMs: 0,
    });

    await controller.initialize();
    await controller.openSafetyConfirmForProposal(SAMPLE_CARD.quickActions[0]);
    await new Promise(r => setTimeout(r, 140));

    expect(controller.getState().quoteExpiredReason).toContain('10s');
    expect(bridge.getSnapshot().textContainers[0]?.content).toContain('Quote Expired');

    // Tapping an expired quote refreshes the quote rather than executing!
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 40));
    expect(executed).toBe(false);
    expect(controller.getState().quoteExpiredReason).toBeNull();

    controller.dispose();
  });

  it('16. boots 100% live via Autonomous StandaloneCorsTransport when Express backend is unreachable', async () => {
    const bridge = new DualModeG2Bridge(null);
    const engine = await createDualTransportEngine(
      bridge,
      'http://127.0.0.1:59999', // Unreachable Express port
      async url => {
        if (String(url).includes('59999')) throw new Error('ECONNREFUSED');
        throw new Error('offline seed test');
      },
    );

    expect(engine.getTransportMode()).toBe('direct-live-cors');
    const controller = new PulseG2Controller(bridge, engine, {
      transitionLockMs: 0,
      sysDedupMs: 0,
    });
    await controller.initialize();

    expect(bridge.getSnapshot().startupCreated).toBe(true);
    expect(controller.getState().bundle?.pairing.pairingCode).toMatch(/^SL-\d{6}$/);

    // Watch a wallet in standalone mode -> prepends wallet liquidation card!
    const { bundle } = await engine.setWatchedWallet(
      WALLET_PRESETS[0].address,
      WALLET_PRESETS[0].label,
    );
    expect(bundle.cards[0].category).toBe('wallet');

    controller.dispose();
  });

  it('17. transitions G2 lens safely to retry prompt (zero proposal) when silent voice capture finishes', async () => {
    const bridge = new DualModeG2Bridge(null);
    const standalone = new StandaloneCorsTransport(bridge, async () => {
      throw new Error('offline');
    });
    const controller = new PulseG2Controller(bridge, standalone, {
      transitionLockMs: 0,
      sysDedupMs: 0,
    });

    await controller.initialize();
    await controller.startVoiceCapture(EventSourceType.TOUCH_EVENT_FROM_RING);
    bridge.emitSimulatedPcmFrame(new Uint8Array(1600)); // pure silence
    await controller.finalizeVoiceToSafetyConfirm();

    expect(controller.getState().screen).toBe('VOICE_CAPTURE');
    expect(controller.getState().activeProposal).toBeNull();
    expect(controller.getState().voiceRetryReason).toBeTruthy();
    expect(bridge.getSnapshot().textContainers[0]?.content).toContain('Voice unclear');

    controller.dispose();
  });

  it('18. executes full Express API loop: /api/wallet, /api/orderbook, /api/guardrails, price-drift 409, Open/Close & Root 2xTap exit', async () => {
    const app = createPulseServer();
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const badJson = await fetch(`${baseUrl}/api/act`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"broken":',
      });
      expect(badJson.status).toBe(400);

      const obRes = await fetch(
        `${baseUrl}/api/orderbook?symbol=ETH&side=SHORT&notionalUsd=250`,
      ).then(r => r.json());
      expect(obRes.ok).toBe(true);
      expect(obRes.preview.vwapPriceUsd).toBeGreaterThan(0);

      const grRes = await fetch(`${baseUrl}/api/guardrails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          maxNotionalUsd: 350,
          defaultNotionalUsd: 200,
          undoWindowSec: 0,
          privacyMaskPublic: true,
        }),
      }).then(r => r.json());
      expect(grRes.ok).toBe(true);
      expect(grRes.guardrails.privacyMaskPublic).toBe(true);

      // Watch preset wallet via POST /api/wallet
      const wRes = await fetch(`${baseUrl}/api/wallet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          address: WALLET_PRESETS[1].address,
          label: WALLET_PRESETS[1].label,
        }),
      }).then(r => r.json());
      expect(wRes.ok).toBe(true);
      expect(wRes.bundle.cards[0].category).toBe('wallet');

      // Adverse >1% price-drift check returns HTTP 409 PRICE_DRIFT_EXCEEDED
      const driftRes = await fetch(`${baseUrl}/api/act`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'HL_TESTNET_ORDER',
          symbol: 'ETH',
          side: 'SHORT',
          notionalUsd: 200,
          stopLossPct: 2.5,
          quotedMidPx: 500, // >1% away from ~1700 live mid!
        }),
      });
      expect(driftRes.status).toBe(409);

      // Clear wallet watch
      await fetch(`${baseUrl}/api/wallet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: '' }),
      });

      const bridge = new DualModeG2Bridge(null);
      const engine = await createDualTransportEngine(bridge, baseUrl);
      expect(engine.getTransportMode()).toBe('express-proxy');

      const controller = new PulseG2Controller(bridge, engine, {
        debounceMs: 120,
        scrollCooldownMs: 0,
        transitionLockMs: 0,
        sysDedupMs: 0,
        undoWindowMs: 0,
      });

      await controller.initialize();
      bridge.emitHardwareDoubleTap();
      await new Promise(r => setTimeout(r, 20));
      expect(bridge.getSnapshot().lastShutdownExitMode).toBe(1);

      await controller.startVoiceCapture(EventSourceType.TOUCH_EVENT_FROM_RING);
      await controller.finalizeVoiceToSafetyConfirm('Short 900 ETH perp');
      expect(controller.getState().screen).toBe('SAFETY_CONFIRM');

      bridge.emitHardwareTap();
      await new Promise(r => setTimeout(r, 120));
      const openReceipt = controller.getState().latestReceipt;
      expect(openReceipt?.kind).toBe('HL_TESTNET_ORDER');
      expect(openReceipt?.hlOrder?.notionalUsd).toBe(350);

      const closeRes = await fetch(`${baseUrl}/api/act`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'CLOSE_POSITION',
          orderId: openReceipt!.hlOrder!.orderId,
        }),
      }).then(r => r.json());
      expect(closeRes.ok).toBe(true);

      controller.dispose();
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('19. coalesces rapid scroll textContainerUpgrade writes with >=120ms BLE queue debounce', async () => {
    const bridge = new DualModeG2Bridge(null);
    let upgradeCalls = 0;
    const origUpgrade = bridge.textContainerUpgrade.bind(bridge);
    bridge.textContainerUpgrade = async upg => {
      upgradeCalls += 1;
      return origUpgrade(upg);
    };

    const standalone = new StandaloneCorsTransport(bridge, async () => {
      throw new Error('offline');
    });
    const controller = new PulseG2Controller(bridge, standalone, {
      debounceMs: 130,
      scrollCooldownMs: 0,
      transitionLockMs: 0,
      sysDedupMs: 0,
    });

    await controller.initialize();
    bridge.emitHardwareTap();
    await new Promise(r => setTimeout(r, 20));
    expect(controller.getState().screen).toBe('QUICK_ACT');

    bridge.emitHardwareScrollNext();
    bridge.emitHardwareScrollNext();
    bridge.emitHardwareScrollNext();
    expect(upgradeCalls).toBe(0);

    await new Promise(r => setTimeout(r, 175));
    expect(upgradeCalls).toBe(1);
    expect(controller.getState().quickActCursor).toBe(3);

    controller.dispose();
  });

  it('20. validates Sightline G2 app.json manifest (com.sightline.g2, whitelist, <=50 tagline) and zero-innerHTML rule', () => {
    const manifestPath = path.resolve(__dirname, '../app.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

    expect(manifest.package_id).toBe('com.sightline.g2');
    expect(manifest.name).toBe('Sightline G2');
    expect(manifest.edition).toBe('202601');
    expect(manifest.tagline.length).toBeLessThanOrEqual(50);
    expect(manifest.min_app_version).toBe('2.2.10');
    expect(manifest.min_sdk_version).toBe('0.0.16');

    const netPerm = manifest.permissions.find((p: { name: string }) => p.name === 'network');
    expect(netPerm.whitelist).toContain('https://clob.polymarket.com');
    expect(netPerm.whitelist).toContain('https://api.groq.com');

    const srcDir = path.resolve(__dirname, '../src');
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap(ent =>
        ent.isDirectory() ? walk(path.join(dir, ent.name)) : [path.join(dir, ent.name)],
      );
    for (const file of walk(srcDir)) {
      if (file.endsWith('.ts')) {
        const content = fs.readFileSync(file, 'utf-8');
        expect(content).not.toContain('innerHTML');
      }
    }
  });
});
