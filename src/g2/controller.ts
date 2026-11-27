import {
  AudioInputSource,
  EventSourceType,
  ImageRawDataUpdate,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk';
import type { DualModeG2Bridge } from '../bridge/g2Bridge';
import { formatUsdCompact } from '../domain/intentParser';
import { checkAdversePriceDrift } from '../domain/marketMath';
import type {
  ExecuteActionReceipt,
  ExecuteActionRequest,
  FeedFilterMode,
  PulseCard,
  QuickActionProposal,
  SignalsBundleResponse,
  SttResponse,
} from '../domain/types';
import { classifyEvenHubEvent, SysEventDeduplicator } from './events';
import {
  applyLensPrivacyMask,
  buildPendingUndoPage,
  buildQuickActPage,
  buildRootPulseDeckRebuild,
  buildRootPulseDeckStartup,
  buildSafetyConfirmPage,
  buildVoiceCapturePage,
  formatDeckHeaderText,
  formatPendingUndoBodyText,
  formatPulseDeckCardText,
  formatQuickActMenuText,
  formatVoiceCaptureBodyText,
  stripTrailingNewlines,
} from './formatter';
import { renderSparklineGauge } from './sparklinePng';

export type G2ScreenName =
  | 'PULSE_DECK'
  | 'QUICK_ACT'
  | 'VOICE_CAPTURE'
  | 'SAFETY_CONFIRM'
  | 'PENDING_UNDO';

export interface G2ControllerTransport {
  fetchSignals(forceRefresh?: boolean): Promise<SignalsBundleResponse>;
  executeAction(payload: ExecuteActionRequest): Promise<ExecuteActionReceipt>;
  submitVoiceStt(params: {
    pcmBase64?: string;
    audioBase64?: string;
    transcriptHint?: string;
    activeCardId?: string;
  }): Promise<SttResponse>;
}

export interface PulseG2ControllerOptions {
  debounceMs?: number;
  scrollCooldownMs?: number;
  transitionLockMs?: number;
  confirmTtlMs?: number;
  undoWindowMs?: number;
  sysDedupMs?: number;
}

export interface G2ControllerState {
  screen: G2ScreenName;
  filter: FeedFilterMode;
  selectedCardIndex: number;
  quickActCursor: number;
  voiceTranscript: string;
  voiceSourceLabel: string;
  voicePcmBytes: number;
  voiceLevel: number;
  voiceRetryReason: string | null;
  activeProposal: QuickActionProposal | null;
  quoteExpiredReason: string | null;
  undoRemainingSec: number;
  undoCancelled: boolean;
  tapLocked: boolean;
  inForeground: boolean;
  latestReceipt: ExecuteActionReceipt | null;
  bundle: SignalsBundleResponse | null;
  lastSparkPixels: Uint8Array | null;
  busy: boolean;
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export class PulseG2Controller {
  private readonly bridge: DualModeG2Bridge;
  private readonly transport: G2ControllerTransport;
  private readonly debounceMs: number;
  private readonly scrollCooldownMs: number;
  private readonly transitionLockMs: number;
  private readonly confirmTtlMs: number;
  private readonly explicitUndoWindowMs?: number;
  private readonly sysDedup: SysEventDeduplicator;
  private readonly stateListeners = new Set<(state: G2ControllerState) => void>();

  private state: G2ControllerState = {
    screen: 'PULSE_DECK',
    filter: 'ALL',
    selectedCardIndex: 0,
    quickActCursor: 0,
    voiceTranscript: '',
    voiceSourceLabel: 'GLASSES_R',
    voicePcmBytes: 0,
    voiceLevel: 2,
    voiceRetryReason: null,
    activeProposal: null,
    quoteExpiredReason: null,
    undoRemainingSec: 0,
    undoCancelled: false,
    tapLocked: false,
    inForeground: true,
    latestReceipt: null,
    bundle: null,
    lastSparkPixels: null,
    busy: false,
  };

  private pendingUpgrades = new Map<number, TextContainerUpgrade>();
  private upgradeTimer: ReturnType<typeof setTimeout> | null = null;
  private transitionUnlockTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  private undoTickTimer: ReturnType<typeof setInterval> | null = null;
  private undoFinalizeTimer: ReturnType<typeof setTimeout> | null = null;

  private transitionLockUntilMs = 0;
  private confirmOpenedAtMs = 0;
  private lastScrollAtMs = 0;
  private pcmChunks: Uint8Array[] = [];
  private unsubscribeBridge: (() => void) | null = null;

  constructor(
    bridge: DualModeG2Bridge,
    transport: G2ControllerTransport,
    options?: PulseG2ControllerOptions,
  ) {
    this.bridge = bridge;
    this.transport = transport;
    this.debounceMs = Math.max(120, options?.debounceMs ?? 125);
    this.scrollCooldownMs = options?.scrollCooldownMs ?? 180;
    this.transitionLockMs = options?.transitionLockMs ?? 1000;
    this.confirmTtlMs = options?.confirmTtlMs ?? 10_000;
    this.explicitUndoWindowMs = options?.undoWindowMs;
    this.sysDedup = new SysEventDeduplicator(options?.sysDedupMs ?? 600);
  }

  getState(): G2ControllerState {
    return { ...this.state };
  }

  onStateChange(cb: (state: G2ControllerState) => void): () => void {
    this.stateListeners.add(cb);
    cb(this.getState());
    return () => this.stateListeners.delete(cb);
  }

  private emitState(): void {
    const snap = this.getState();
    for (const cb of this.stateListeners) cb(snap);
  }

  private isPrivacyMasked(): boolean {
    return Boolean(this.state.bundle?.guardrails.privacyMaskPublic);
  }

  private armTransitionLock(): void {
    if (this.transitionUnlockTimer) {
      clearTimeout(this.transitionUnlockTimer);
      this.transitionUnlockTimer = null;
    }
    if (this.transitionLockMs <= 0) {
      this.transitionLockUntilMs = 0;
      this.state.tapLocked = false;
      return;
    }
    this.transitionLockUntilMs = Date.now() + this.transitionLockMs;
    this.state.tapLocked = true;
    this.transitionUnlockTimer = setTimeout(() => {
      this.transitionUnlockTimer = null;
      this.state.tapLocked = false;
      this.emitState();
    }, this.transitionLockMs);
  }

  private clearSafetyTimers(): void {
    if (this.confirmExpiryTimer) {
      clearTimeout(this.confirmExpiryTimer);
      this.confirmExpiryTimer = null;
    }
    if (this.undoTickTimer) {
      clearInterval(this.undoTickTimer);
      this.undoTickTimer = null;
    }
    if (this.undoFinalizeTimer) {
      clearTimeout(this.undoFinalizeTimer);
      this.undoFinalizeTimer = null;
    }
  }

  getFilteredCards(): PulseCard[] {
    const all = this.state.bundle?.cards ?? [];
    if (this.state.filter === 'TELEGRAM') {
      const tg = all.filter(
        c => c.category === 'telegram' || c.category === 'catalyst' || c.category === 'wallet',
      );
      return tg.length > 0 ? tg : all;
    }
    if (this.state.filter === 'MARKETS') {
      const mk = all.filter(
        c => c.category === 'market' || c.category === 'catalyst' || c.category === 'wallet',
      );
      return mk.length > 0 ? mk : all;
    }
    return all;
  }

  getActiveCard(): PulseCard | undefined {
    const cards = this.getFilteredCards();
    if (cards.length === 0) return undefined;
    const idx = Math.max(0, Math.min(cards.length - 1, this.state.selectedCardIndex));
    return cards[idx];
  }

  async selectCardById(cardId: string): Promise<void> {
    const all = this.state.bundle?.cards ?? [];
    if (!all.some(c => c.id === cardId)) return;

    let visible = this.getFilteredCards();
    let idx = visible.findIndex(c => c.id === cardId);
    if (idx < 0) {
      this.state.filter = 'ALL';
      visible = this.getFilteredCards();
      idx = visible.findIndex(c => c.id === cardId);
    }
    if (idx < 0) return;

    this.state.selectedCardIndex = idx;
    if (this.state.screen !== 'PULSE_DECK') {
      await this.navigateToPulseDeck();
    } else {
      await this.refreshPulseDeckInPlace();
      this.emitState();
    }
  }

  async focusSymbolOrMarket(target: {
    messageId?: string;
    symbol?: string;
    marketId?: string;
    slug?: string;
    wallet?: boolean;
  }): Promise<void> {
    const all = this.state.bundle?.cards ?? [];
    if (all.length === 0) return;

    const match =
      (target.wallet && all.find(c => c.category === 'wallet')) ||
      (target.messageId && all.find(c => c.telegramMessageId === target.messageId)) ||
      (target.marketId && all.find(c => c.id === `card-mkt-${target.marketId}`)) ||
      (target.slug && all.find(c => c.pmSummary?.slug === target.slug && c.category === 'market')) ||
      (target.slug && all.find(c => c.pmSummary?.slug === target.slug)) ||
      (target.symbol && all.find(c => c.hlSummary?.symbol === target.symbol?.toUpperCase())) ||
      all[0];

    await this.selectCardById(match.id);
  }

  async initialize(): Promise<void> {
    const bundle = await this.transport.fetchSignals(false);
    this.state.bundle = bundle;
    this.state.selectedCardIndex = 0;

    const firstCard = this.getActiveCard();
    if (firstCard) {
      const startup = buildRootPulseDeckStartup({
        card: firstCard,
        filter: this.state.filter,
        cardIndex: 0,
        totalCards: this.getFilteredCards().length,
        tgLive: bundle.feedsStatus.telegram === 'live-bot',
        privacyMaskPublic: this.isPrivacyMasked(),
        batteryPct: this.bridge.getSnapshot().batteryPct,
      });
      await this.bridge.createStartUpPageContainer(startup);
      await this.pushCardSparkline(firstCard);
    }

    this.unsubscribeBridge = this.bridge.onEvenHubEvent(ev => {
      void this.handleEvenHubEvent(ev);
    });
    this.emitState();
  }

  dispose(): void {
    this.clearSafetyTimers();
    if (this.transitionUnlockTimer) {
      clearTimeout(this.transitionUnlockTimer);
      this.transitionUnlockTimer = null;
    }
    if (this.upgradeTimer) {
      clearTimeout(this.upgradeTimer);
      this.upgradeTimer = null;
    }
    void this.bridge.audioControl(false);
    this.unsubscribeBridge?.();
    this.unsubscribeBridge = null;
  }

  private scheduleTextUpgrade(
    containerID: number,
    containerName: string,
    content: string,
    textColor?: number,
  ): void {
    const clean = stripTrailingNewlines(content);
    this.pendingUpgrades.set(
      containerID,
      new TextContainerUpgrade({
        containerID,
        containerName,
        content: clean,
        ...(typeof textColor === 'number' ? { textColor } : {}),
      }),
    );

    if (this.upgradeTimer !== null) return;
    this.upgradeTimer = setTimeout(async () => {
      this.upgradeTimer = null;
      const items = Array.from(this.pendingUpgrades.values());
      this.pendingUpgrades.clear();
      for (const item of items) {
        await this.bridge.textContainerUpgrade(item);
      }
    }, this.debounceMs);
  }

  private async flushPendingUpgradesNow(): Promise<void> {
    if (this.upgradeTimer !== null) {
      clearTimeout(this.upgradeTimer);
      this.upgradeTimer = null;
    }
    this.pendingUpgrades.clear();
  }

  private async pushCardSparkline(card: PulseCard): Promise<void> {
    const mask = this.isPrivacyMasked();
    const rendered = renderSparklineGauge({
      series: card.sparklineSeries,
      topLabel: applyLensPrivacyMask(card.sparklineLabel, mask),
      deltaLabel: applyLensPrivacyMask(card.sparklineDeltaLabel, mask),
      lowLabel: card.sparklineLowLabel
        ? applyLensPrivacyMask(card.sparklineLowLabel, mask)
        : undefined,
      highLabel: card.sparklineHighLabel
        ? applyLensPrivacyMask(card.sparklineHighLabel, mask)
        : undefined,
      gaugeRatio: card.gaugeRatio,
    });
    this.state.lastSparkPixels = rendered.pixels;
    await this.bridge.updateImageRawData(
      new ImageRawDataUpdate({
        containerID: 3,
        containerName: 'spark',
        imageData: rendered.pngBytes,
      }),
    );
  }

  async applyUpdatedBundle(bundle: SignalsBundleResponse, jumpToTop = false): Promise<void> {
    this.state.bundle = bundle;
    if (jumpToTop) {
      this.state.selectedCardIndex = 0;
    } else {
      const maxIdx = Math.max(0, this.getFilteredCards().length - 1);
      this.state.selectedCardIndex = Math.min(this.state.selectedCardIndex, maxIdx);
    }

    if (this.state.screen === 'PULSE_DECK') {
      await this.refreshPulseDeckInPlace();
    } else if (this.state.screen === 'QUICK_ACT') {
      const card = this.getActiveCard();
      if (card) {
        this.scheduleTextUpgrade(
          2,
          'qaMenu',
          formatQuickActMenuText(card.quickActions, this.state.quickActCursor, this.isPrivacyMasked()),
          4,
        );
      }
    }
    this.emitState();
  }

  private async refreshPulseDeckInPlace(): Promise<void> {
    const card = this.getActiveCard();
    if (!card || !this.state.bundle) return;

    this.scheduleTextUpgrade(
      1,
      'header',
      formatDeckHeaderText({
        filter: this.state.filter,
        cardIndex: this.state.selectedCardIndex,
        totalCards: this.getFilteredCards().length,
        tgLive: this.state.bundle.feedsStatus.telegram === 'live-bot',
        privacyMaskPublic: this.isPrivacyMasked(),
        batteryPct: this.bridge.getSnapshot().batteryPct,
      }),
      2,
    );
    this.scheduleTextUpgrade(2, 'card', formatPulseDeckCardText(card, this.isPrivacyMasked()), 4);
    await this.pushCardSparkline(card);
  }

  async navigateToPulseDeck(): Promise<void> {
    this.clearSafetyTimers();
    await this.flushPendingUpgradesNow();
    if (this.bridge.getSnapshot().micOpen) {
      await this.bridge.audioControl(false);
    }
    this.state.screen = 'PULSE_DECK';
    this.state.activeProposal = null;
    this.state.quoteExpiredReason = null;
    this.state.voiceRetryReason = null;
    this.state.undoCancelled = false;
    this.state.undoRemainingSec = 0;
    this.state.latestReceipt = null;
    this.transitionLockUntilMs = 0;
    this.state.tapLocked = false;

    const card = this.getActiveCard();
    if (card && this.state.bundle) {
      const page = buildRootPulseDeckRebuild({
        card,
        filter: this.state.filter,
        cardIndex: this.state.selectedCardIndex,
        totalCards: this.getFilteredCards().length,
        tgLive: this.state.bundle.feedsStatus.telegram === 'live-bot',
        privacyMaskPublic: this.isPrivacyMasked(),
        batteryPct: this.bridge.getSnapshot().batteryPct,
      });
      await this.bridge.rebuildPageContainer(page);
      await this.pushCardSparkline(card);
    }
    this.emitState();
  }

  async navigateToQuickAct(): Promise<void> {
    this.clearSafetyTimers();
    await this.flushPendingUpgradesNow();
    const card = this.getActiveCard();
    if (!card) return;

    this.state.screen = 'QUICK_ACT';
    this.state.quickActCursor = 0;
    this.armTransitionLock();
    await this.bridge.rebuildPageContainer(buildQuickActPage(card, 0, this.isPrivacyMasked()));
    this.emitState();
  }

  async openSafetyConfirmForProposal(proposal: QuickActionProposal): Promise<void> {
    this.clearSafetyTimers();
    await this.flushPendingUpgradesNow();
    if (this.bridge.getSnapshot().micOpen) {
      await this.bridge.audioControl(false);
    }

    const stampedProposal: QuickActionProposal = {
      ...proposal,
      quotedAtMs: proposal.quotedAtMs ?? Date.now(),
    };

    this.state.activeProposal = stampedProposal;
    this.state.quoteExpiredReason = null;
    this.state.latestReceipt = null;
    this.state.screen = 'SAFETY_CONFIRM';
    this.confirmOpenedAtMs = Date.now();
    this.armTransitionLock();

    await this.bridge.rebuildPageContainer(
      buildSafetyConfirmPage(stampedProposal, null, {
        privacyMaskPublic: this.isPrivacyMasked(),
      }),
    );

    if (this.confirmTtlMs > 0) {
      this.confirmExpiryTimer = setTimeout(async () => {
        this.confirmExpiryTimer = null;
        if (
          this.state.screen === 'SAFETY_CONFIRM' &&
          !this.state.latestReceipt &&
          this.state.activeProposal
        ) {
          this.state.quoteExpiredReason = 'Quote older than 10s — refresh before sending.';
          await this.bridge.rebuildPageContainer(
            buildSafetyConfirmPage(this.state.activeProposal, null, {
              staleReason: this.state.quoteExpiredReason,
              privacyMaskPublic: this.isPrivacyMasked(),
            }),
          );
          this.emitState();
        }
      }, this.confirmTtlMs);
    }

    this.emitState();
  }

  private async refreshStaleProposalQuote(): Promise<void> {
    const prev = this.state.activeProposal;
    if (!prev) return;
    const freshBundle = await this.transport.fetchSignals(true);
    this.state.bundle = freshBundle;

    let refreshed: QuickActionProposal = { ...prev, quotedAtMs: Date.now() };
    if (prev.payload?.kind === 'HL_TESTNET_ORDER') {
      const sym = prev.payload.symbol;
      const perp = freshBundle.hyperliquid.find(p => p.symbol === sym);
      if (perp) {
        const entry = prev.payload.side === 'LONG' ? perp.vwapBuy250 : perp.vwapSell250;
        const slPx =
          prev.payload.side === 'SHORT'
            ? entry * (1 + prev.payload.stopLossPct / 100)
            : entry * (1 - prev.payload.stopLossPct / 100);
        refreshed = {
          ...prev,
          quotedAtMs: Date.now(),
          quotedMidPx: perp.midPx,
          actionSummary: `${prev.payload.side === 'SHORT' ? 'Short' : 'Long'} $${prev.payload.notionalUsd} ${sym}-PERP @ ${formatUsdCompact(entry)}`,
          vwapLine: `VWAP ${formatUsdCompact(entry)}  ·  ${perp.spreadBps.toFixed(1)} bps  ·  Fresh Quote`,
          safetyLine: `Max risk $${((prev.payload.notionalUsd * prev.payload.stopLossPct) / 100).toFixed(2)}  ·  SL ${formatUsdCompact(slPx)}  ·  Paper Only`,
          payload: {
            ...prev.payload,
            quotedMidPx: perp.midPx,
            quotedAtMs: Date.now(),
          },
        };
      }
    }
    await this.openSafetyConfirmForProposal(refreshed);
  }

  async startVoiceCapture(
    source: EventSourceType = EventSourceType.TOUCH_EVENT_FROM_GLASSES_R,
  ): Promise<void> {
    this.clearSafetyTimers();
    await this.flushPendingUpgradesNow();
    const sourceLabel =
      source === EventSourceType.TOUCH_EVENT_FROM_RING
        ? 'R1_RING'
        : source === EventSourceType.TOUCH_EVENT_FROM_GLASSES_L
          ? 'GLASSES_L'
          : 'GLASSES_R';

    this.pcmChunks = [];
    this.state.screen = 'VOICE_CAPTURE';
    this.state.voiceSourceLabel = sourceLabel;
    this.state.voiceTranscript = '';
    this.state.voicePcmBytes = 0;
    this.state.voiceLevel = 3;
    this.state.voiceRetryReason = null;

    await this.bridge.rebuildPageContainer(
      buildVoiceCapturePage({
        sourceLabel,
        transcript: '',
        pcmBytesCount: 0,
        level0to10: 3,
      }),
    );
    await this.bridge.audioControl(true, AudioInputSource.Glasses);
    this.emitState();
  }

  async setVoiceInterimTranscript(text: string): Promise<void> {
    this.state.voiceTranscript = text;
    this.state.voiceRetryReason = null;
    if (this.state.screen === 'VOICE_CAPTURE') {
      this.scheduleTextUpgrade(
        1,
        'vcBody',
        formatVoiceCaptureBodyText({
          sourceLabel: this.state.voiceSourceLabel,
          transcript: text,
          pcmBytesCount: this.state.voicePcmBytes,
          level0to10: 7,
        }),
        4,
      );
    }
    this.emitState();
  }

  /**
   * Honest Voice Finalization:
   * Never defaults silent/unrecognized audio to a synthetic trade! Transitions safely
   * to a clear retry prompt on the G2 lens with `activeProposal = null`.
   */
  async finalizeVoiceToSafetyConfirm(explicitTranscript?: string): Promise<void> {
    await this.flushPendingUpgradesNow();
    if (this.bridge.getSnapshot().micOpen) {
      await this.bridge.audioControl(false);
    }

    const hint = (explicitTranscript ?? this.state.voiceTranscript).trim();
    const mergedPcm = concatUint8Arrays(this.pcmChunks);
    this.pcmChunks = [];

    const activeCard = this.getActiveCard();
    this.state.busy = true;
    this.emitState();

    try {
      const b64 = mergedPcm.byteLength > 0 ? uint8ToBase64(mergedPcm) : undefined;
      const sttRes = await this.transport.submitVoiceStt({
        pcmBase64: b64,
        audioBase64: b64,
        transcriptHint: hint || undefined,
        activeCardId: activeCard?.id,
      });

      if (sttRes.unrecognized || !sttRes.proposal) {
        this.state.activeProposal = null;
        this.state.voiceTranscript = '';
        this.state.voiceRetryReason = sttRes.reason || 'No speech detected or STT key unset.';
        this.state.screen = 'VOICE_CAPTURE';
        await this.bridge.rebuildPageContainer(
          buildVoiceCapturePage({
            sourceLabel: this.state.voiceSourceLabel,
            transcript: '',
            pcmBytesCount: 0,
            level0to10: 1,
            retryReason: this.state.voiceRetryReason,
          }),
        );
        return;
      }

      this.state.voiceTranscript = sttRes.transcript;
      this.state.voiceRetryReason = null;
      await this.openSafetyConfirmForProposal(sttRes.proposal);
    } catch {
      this.state.activeProposal = null;
      this.state.voiceRetryReason = 'Voice service unavailable — tap to retry or pick preset.';
      this.state.screen = 'VOICE_CAPTURE';
      await this.bridge.rebuildPageContainer(
        buildVoiceCapturePage({
          sourceLabel: this.state.voiceSourceLabel,
          transcript: '',
          pcmBytesCount: 0,
          level0to10: 1,
          retryReason: this.state.voiceRetryReason,
        }),
      );
    } finally {
      this.state.busy = false;
      this.emitState();
    }
  }

  async setFilterMode(filter: FeedFilterMode): Promise<void> {
    this.state.filter = filter;
    this.state.selectedCardIndex = 0;
    await this.navigateToPulseDeck();
  }

  private async stageOrExecuteConfirmedProposal(): Promise<void> {
    const proposal = this.state.activeProposal;
    if (!proposal?.payload || this.state.busy) return;

    // 1. Check 10s stale-quote TTL
    if (this.confirmTtlMs > 0 && Date.now() - this.confirmOpenedAtMs > this.confirmTtlMs) {
      this.state.quoteExpiredReason = 'Quote older than 10s — refresh before sending.';
      await this.bridge.rebuildPageContainer(
        buildSafetyConfirmPage(proposal, null, {
          staleReason: this.state.quoteExpiredReason,
          privacyMaskPublic: this.isPrivacyMasked(),
        }),
      );
      this.emitState();
      return;
    }

    // 2. Check 1% (>100 bps) adverse price-drift guard against latest known Hyperliquid mid
    if (proposal.payload.kind === 'HL_TESTNET_ORDER' && proposal.quotedMidPx) {
      const livePerp = this.state.bundle?.hyperliquid.find(
        p => p.symbol === proposal.payload!.kind && false,
      );
      void livePerp;
      const orderSym = proposal.payload.symbol;
      const currentMid = this.state.bundle?.hyperliquid.find(p => p.symbol === orderSym)?.midPx;
      const drift = checkAdversePriceDrift(proposal.quotedMidPx, currentMid, 100);
      if (drift.drifted) {
        this.state.quoteExpiredReason = `Price moved ${(drift.driftBps / 100).toFixed(2)}% (>1% guard) — refresh quote.`;
        await this.bridge.rebuildPageContainer(
          buildSafetyConfirmPage(proposal, null, {
            staleReason: this.state.quoteExpiredReason,
            privacyMaskPublic: this.isPrivacyMasked(),
          }),
        );
        this.emitState();
        return;
      }
    }

    // 3. Check 5-Second Tactile Undo Window (`PENDING_UNDO`)
    const undoMs =
      this.explicitUndoWindowMs !== undefined
        ? this.explicitUndoWindowMs
        : (this.state.bundle?.guardrails.undoWindowSec ?? 5) * 1000;

    if (undoMs <= 0) {
      await this.executeProposalNow();
      return;
    }

    this.clearSafetyTimers();
    const totalSec = Math.max(1, Math.ceil(undoMs / 1000));
    this.state.screen = 'PENDING_UNDO';
    this.state.undoRemainingSec = totalSec;
    this.state.undoCancelled = false;

    await this.bridge.rebuildPageContainer(
      buildPendingUndoPage({
        proposal,
        remainingSec: totalSec,
        totalSec,
        privacyMaskPublic: this.isPrivacyMasked(),
      }),
    );
    this.emitState();

    const startedAt = Date.now();
    const tickIntervalMs = Math.min(1000, Math.max(80, Math.floor(undoMs / totalSec)));

    this.undoTickTimer = setInterval(() => {
      if (this.state.screen !== 'PENDING_UNDO' || this.state.undoCancelled) return;
      const elapsed = Date.now() - startedAt;
      const remMs = Math.max(0, undoMs - elapsed);
      const nextSec = Math.max(1, Math.ceil(remMs / 1000));
      if (nextSec !== this.state.undoRemainingSec && remMs > 0) {
        this.state.undoRemainingSec = nextSec;
        void this.bridge.textContainerUpgrade(
          new TextContainerUpgrade({
            containerID: 1,
            containerName: 'undoBody',
            content: formatPendingUndoBodyText({
              proposal,
              remainingSec: nextSec,
              totalSec,
              privacyMaskPublic: this.isPrivacyMasked(),
            }),
            textColor: 4,
          }),
        );
        this.emitState();
      }
    }, tickIntervalMs);

    this.undoFinalizeTimer = setTimeout(() => {
      this.clearSafetyTimers();
      if (this.state.screen === 'PENDING_UNDO' && !this.state.undoCancelled) {
        void this.executeProposalNow();
      }
    }, undoMs);
  }

  private async cancelPendingUndo(): Promise<void> {
    this.clearSafetyTimers();
    const proposal = this.state.activeProposal;
    this.state.undoCancelled = true;
    this.state.undoRemainingSec = 0;

    if (proposal) {
      await this.bridge.rebuildPageContainer(
        buildPendingUndoPage({
          proposal,
          remainingSec: 0,
          totalSec: 5,
          cancelled: true,
          privacyMaskPublic: this.isPrivacyMasked(),
        }),
      );
    }
    this.emitState();
  }

  private async executeProposalNow(): Promise<void> {
    this.clearSafetyTimers();
    const proposal = this.state.activeProposal;
    if (!proposal?.payload || this.state.busy) return;

    this.state.busy = true;
    this.emitState();

    try {
      const receipt = await this.transport.executeAction(proposal.payload);
      this.state.latestReceipt = receipt;
      this.state.screen = 'SAFETY_CONFIRM';
      await this.bridge.rebuildPageContainer(
        buildSafetyConfirmPage(proposal, receipt, {
          privacyMaskPublic: this.isPrivacyMasked(),
        }),
      );
      const refreshed = await this.transport.fetchSignals(false);
      this.state.bundle = refreshed;
    } catch (err) {
      this.state.screen = 'SAFETY_CONFIRM';
      this.state.quoteExpiredReason =
        err instanceof Error ? err.message : 'Order drifted — tap to refresh quote.';
      await this.bridge.rebuildPageContainer(
        buildSafetyConfirmPage(proposal, null, {
          staleReason: this.state.quoteExpiredReason,
          privacyMaskPublic: this.isPrivacyMasked(),
        }),
      );
    } finally {
      this.state.busy = false;
      this.emitState();
    }
  }

  async handleEvenHubEvent(rawEvent: Parameters<typeof classifyEvenHubEvent>[0]): Promise<void> {
    if (this.sysDedup.shouldDrop(rawEvent)) {
      return;
    }

    const classified = classifyEvenHubEvent(rawEvent);

    for (const item of classified) {
      if (item.kind === 'IGNORED') continue;

      if (item.kind === 'SYSTEM_EXIT') {
        this.dispose();
        return;
      }

      if (item.kind === 'FOREGROUND_EXIT') {
        this.state.inForeground = false;
        this.clearSafetyTimers();
        if (this.bridge.getSnapshot().micOpen) {
          await this.bridge.audioControl(false);
        }
        this.emitState();
        return;
      }

      if (item.kind === 'FOREGROUND_ENTER') {
        this.state.inForeground = true;
        if (this.state.screen === 'PULSE_DECK') {
          await this.refreshPulseDeckInPlace();
        }
        this.emitState();
        return;
      }

      if (item.kind === 'AUDIO_PCM') {
        if (this.state.screen === 'VOICE_CAPTURE' && !this.state.voiceRetryReason) {
          this.pcmChunks.push(item.pcm);
          this.state.voicePcmBytes += item.pcm.byteLength;
          let peak = 0;
          const view = new DataView(
            item.pcm.buffer,
            item.pcm.byteOffset,
            item.pcm.byteLength - (item.pcm.byteLength % 2),
          );
          for (let i = 0; i < view.byteLength; i += 2) {
            const amp = Math.abs(view.getInt16(i, true)) / 32768;
            if (amp > peak) peak = amp;
          }
          this.state.voiceLevel = Math.min(10, Math.max(1, Math.round(peak * 14)));
          this.scheduleTextUpgrade(
            1,
            'vcBody',
            formatVoiceCaptureBodyText({
              sourceLabel: this.state.voiceSourceLabel,
              transcript: this.state.voiceTranscript,
              pcmBytesCount: this.state.voicePcmBytes,
              level0to10: this.state.voiceLevel,
            }),
            4,
          );
          this.emitState();
        }
        continue;
      }

      if (item.kind === 'MENU_ITEM') {
        if (item.itemID === 1) await this.setFilterMode('ALL');
        else if (item.itemID === 2) await this.setFilterMode('TELEGRAM');
        else if (item.itemID === 3) await this.setFilterMode('MARKETS');
        else if (item.itemID === 4) await this.startVoiceCapture();
        else if (item.itemID === 5) {
          const fresh = await this.transport.fetchSignals(true);
          await this.applyUpdatedBundle(fresh, false);
        }
        return;
      }

      // Enforce 1,000ms Transition Tap Lock on CLICK & DOUBLE_CLICK (except during PENDING_UNDO where instant Undo must always respond!)
      if (
        (item.kind === 'CLICK' || item.kind === 'DOUBLE_CLICK') &&
        this.state.screen !== 'PENDING_UNDO' &&
        Date.now() < this.transitionLockUntilMs
      ) {
        return;
      }

      if (item.kind === 'DOUBLE_CLICK') {
        if (this.state.screen === 'PULSE_DECK') {
          await this.bridge.shutDownPageContainer(1);
        } else if (this.state.screen === 'PENDING_UNDO' && !this.state.undoCancelled) {
          // 2xTap during Tactile Undo = "Send Now"
          await this.executeProposalNow();
        } else {
          await this.navigateToPulseDeck();
        }
        return;
      }

      if (item.kind === 'LONG_PRESS_START') {
        if (this.state.screen !== 'VOICE_CAPTURE') {
          await this.startVoiceCapture(item.source);
        }
        return;
      }

      if (item.kind === 'LONG_PRESS_RELEASE') {
        if (
          this.state.screen === 'VOICE_CAPTURE' &&
          !this.state.voiceRetryReason &&
          (this.state.voicePcmBytes >= 800 || this.state.voiceTranscript.trim().length > 0)
        ) {
          await this.finalizeVoiceToSafetyConfirm();
        }
        return;
      }

      if (item.kind === 'SCROLL_NEXT' || item.kind === 'SCROLL_PREV') {
        const now = Date.now();
        if (now - this.lastScrollAtMs < this.scrollCooldownMs) return;
        this.lastScrollAtMs = now;
        const delta = item.kind === 'SCROLL_NEXT' ? 1 : -1;

        if (this.state.screen === 'PULSE_DECK') {
          const cards = this.getFilteredCards();
          if (cards.length <= 1) return;
          this.state.selectedCardIndex =
            (this.state.selectedCardIndex + delta + cards.length) % cards.length;
          await this.refreshPulseDeckInPlace();
          this.emitState();
        } else if (this.state.screen === 'QUICK_ACT') {
          const card = this.getActiveCard();
          const count = card?.quickActions.length ?? 4;
          this.state.quickActCursor = (this.state.quickActCursor + delta + count) % count;
          if (card) {
            this.scheduleTextUpgrade(
              2,
              'qaMenu',
              formatQuickActMenuText(
                card.quickActions,
                this.state.quickActCursor,
                this.isPrivacyMasked(),
              ),
              4,
            );
          }
          this.emitState();
        }
        return;
      }

      if (item.kind === 'CLICK') {
        if (this.state.screen === 'PULSE_DECK') {
          await this.navigateToQuickAct();
        } else if (this.state.screen === 'QUICK_ACT') {
          const card = this.getActiveCard();
          const chosen = card?.quickActions[this.state.quickActCursor];
          if (!chosen) return;
          if (chosen.kind === 'VOICE_TRIGGER') {
            await this.startVoiceCapture();
          } else {
            await this.openSafetyConfirmForProposal(chosen);
          }
        } else if (this.state.screen === 'VOICE_CAPTURE') {
          if (this.state.voiceRetryReason) {
            await this.startVoiceCapture();
          } else {
            await this.finalizeVoiceToSafetyConfirm();
          }
        } else if (this.state.screen === 'SAFETY_CONFIRM') {
          if (this.state.latestReceipt) {
            await this.navigateToPulseDeck();
          } else if (this.state.quoteExpiredReason) {
            await this.refreshStaleProposalQuote();
          } else {
            await this.stageOrExecuteConfirmedProposal();
          }
        } else if (this.state.screen === 'PENDING_UNDO') {
          if (this.state.undoCancelled) {
            await this.navigateToPulseDeck();
          } else {
            await this.cancelPendingUndo();
          }
        }
        return;
      }
    }
  }
}
