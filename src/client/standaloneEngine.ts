import type { DualModeG2Bridge } from '../bridge/g2Bridge';
import { formatUsdCompact, parseVoiceIntent } from '../domain/intentParser';
import {
  checkAdversePriceDrift,
  classifyMarketDomain,
  computeOrderbookImpact,
  computePcm16Rms,
  formatDeskMarketTitle,
  isValidEvmAddress,
  NOISE_BLOCKLIST_RE,
  parseClearinghouseState,
  POSITIVE_DOMAIN_RE,
  shortenAddress,
  type RawL2Level,
} from '../domain/marketMath';
import type {
  ExecuteActionReceipt,
  ExecuteActionRequest,
  HyperliquidPerpSnapshot,
  MacroMarketTopic,
  PaperPosition,
  PolymarketSnapshot,
  PriceAlertRule,
  PulseCard,
  QuickActionProposal,
  SignalsBundleResponse,
  SttResponse,
  TelegramVipMessage,
  TransportRuntimeMode,
  UserGuardrails,
  WatchedWalletSnapshot,
} from '../domain/types';
import type { G2ControllerTransport } from '../g2/controller';

const GAMMA_URLS = [
  'https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=fed&order=volume24hr&ascending=false&limit=10',
  'https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=economy&order=volume24hr&ascending=false&limit=10',
  'https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=crypto&order=volume24hr&ascending=false&limit=12',
];
const CLOB_URL = 'https://clob.polymarket.com/prices-history';
const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';

const BYO_STT_STORAGE_KEY = 'sightline.byoSttKey';

export function getLocalByoSttKey(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(BYO_STT_STORAGE_KEY)?.trim() ?? '';
    }
  } catch {
    // Ignore storage restriction
  }
  return '';
}

export function setLocalByoSttKey(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      const clean = key.trim();
      if (clean) localStorage.setItem(BYO_STT_STORAGE_KEY, clean);
      else localStorage.removeItem(BYO_STT_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

function randomHexId(len = 6): string {
  const chars = '0123456789ABCDEF';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encodePcmToWavBlob(pcmBytes: Uint8Array): { wavBytes: Uint8Array; durationMs: number } {
  const evenLen = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const wav = new Uint8Array(44 + evenLen);
  const view = new DataView(wav.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) wav[off + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + evenLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, evenLen, true);
  wav.set(pcmBytes.subarray(0, evenLen), 44);
  return { wavBytes: wav, durationMs: Math.round((evenLen / 2 / 16000) * 1000) };
}

const OFFLINE_PM_SEED: PolymarketSnapshot[] = [
  {
    id: 'sl-pm-fed',
    slug: 'fed-decision-in-december',
    question: 'Fed holds interest rates steady at upcoming FOMC meeting?',
    shortTitle: 'Fed Dec: Hold',
    topic: 'MACRO_RATES',
    primarySymbol: 'ETH',
    outcomes: ['Yes', 'No'],
    yesPriceCents: 72.0,
    noPriceCents: 28.0,
    delta24hCents: 6.5,
    low24hCents: 65.5,
    high24hCents: 72.8,
    volume24hUsd: 4_400_000,
    sparkline: [65.5, 66.2, 67.0, 66.8, 68.4, 69.5, 70.1, 71.2, 71.8, 72.0],
    historySource: 'synthetic-fallback',
    source: 'fallback',
    url: 'https://polymarket.com',
  },
  {
    id: 'sl-pm-btc',
    slug: 'bitcoin-macro-strike',
    question: 'Bitcoin trades above $75,000 before quarter close?',
    shortTitle: 'BTC Q4: $75k',
    topic: 'CRYPTO_BTC',
    primarySymbol: 'BTC',
    outcomes: ['Yes', 'No'],
    yesPriceCents: 48.0,
    noPriceCents: 52.0,
    delta24hCents: 5.2,
    low24hCents: 42.8,
    high24hCents: 48.5,
    volume24hUsd: 3_200_000,
    sparkline: [42.8, 43.4, 44.1, 43.9, 45.2, 46.0, 46.8, 47.4, 47.9, 48.0],
    historySource: 'synthetic-fallback',
    source: 'fallback',
    url: 'https://polymarket.com',
  },
];

const OFFLINE_HL_SEED: HyperliquidPerpSnapshot[] = [
  {
    symbol: 'BTC',
    markPx: 62250,
    midPx: 62255,
    oraclePx: 62240,
    prevDayPx: 59800,
    low24hPx: 59450,
    high24hPx: 62600,
    change24hPct: 4.11,
    fundingRateHourlyPct: 0.0125,
    dayNtlVlmUsd: 245_000_000,
    maxLeverage: 40,
    szDecimals: 5,
    spreadBps: 0.8,
    vwapBuy250: 62257,
    vwapSell250: 62253,
    sparkline: [59800, 60120, 60450, 60890, 61200, 61650, 61900, 62100, 62255],
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
  {
    symbol: 'ETH',
    markPx: 1745.5,
    midPx: 1746.0,
    oraclePx: 1745.0,
    prevDayPx: 1660.0,
    low24hPx: 1652.0,
    high24hPx: 1758.0,
    change24hPct: 5.18,
    fundingRateHourlyPct: 0.0142,
    dayNtlVlmUsd: 132_000_000,
    maxLeverage: 25,
    szDecimals: 4,
    spreadBps: 1.1,
    vwapBuy250: 1746.2,
    vwapSell250: 1745.8,
    sparkline: [1660, 1675, 1690, 1702, 1718, 1725, 1736, 1741, 1746],
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
  {
    symbol: 'SOL',
    markPx: 71.2,
    midPx: 71.22,
    oraclePx: 71.18,
    prevDayPx: 68.1,
    low24hPx: 67.8,
    high24hPx: 71.9,
    change24hPct: 4.58,
    fundingRateHourlyPct: 0.0085,
    dayNtlVlmUsd: 64_000_000,
    maxLeverage: 20,
    szDecimals: 2,
    spreadBps: 1.4,
    vwapBuy250: 71.24,
    vwapSell250: 71.2,
    sparkline: [68.1, 68.6, 69.2, 69.8, 70.1, 70.6, 70.9, 71.1, 71.22],
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
  {
    symbol: 'HYPE',
    markPx: 36.4,
    midPx: 36.42,
    oraclePx: 36.38,
    prevDayPx: 34.9,
    low24hPx: 34.5,
    high24hPx: 36.9,
    change24hPct: 4.36,
    fundingRateHourlyPct: 0.011,
    dayNtlVlmUsd: 38_000_000,
    maxLeverage: 10,
    szDecimals: 2,
    spreadBps: 1.9,
    vwapBuy250: 36.44,
    vwapSell250: 36.4,
    sparkline: [34.9, 35.1, 35.4, 35.6, 35.9, 36.1, 36.25, 36.35, 36.42],
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
];

export interface ExtendedSightlineTransport extends G2ControllerTransport {
  getTransportMode(): TransportRuntimeMode;
  injectTelegramAlert(custom?: {
    senderHandle?: string;
    text?: string;
    linkedPerpSymbol?: string;
    linkedMarketQuery?: string;
  }): Promise<{ bundle: SignalsBundleResponse }>;
  rotatePairCode(): Promise<void>;
  connectTelegramToken(botToken: string, chatId?: string): Promise<{ ok: boolean; error?: string }>;
  updateGuardrails(patch: Partial<UserGuardrails>): Promise<{ bundle: SignalsBundleResponse }>;
  setWatchedWallet(
    address: string | null,
    label?: string,
  ): Promise<{ bundle: SignalsBundleResponse }>;
}

/**
 * Autonomous Browser/Simulator Direct CORS Engine:
 * Works 100% live on static GitHub Pages or sideloaded `.ehpk` with ZERO Express backend!
 */
export class StandaloneCorsTransport implements ExtendedSightlineTransport {
  private readonly bridge: DualModeG2Bridge;
  private readonly fetchImpl: typeof fetch;
  private initialized = false;

  private pairingCode = `SL-${Math.floor(100000 + Math.random() * 899999)}`;
  private watchedWalletAddr: string | null = null;
  private watchedWalletLabel?: string;

  private guardrails: UserGuardrails = {
    defaultNotionalUsd: 250,
    maxNotionalUsd: 500,
    defaultStopLossPct: 2.5,
    undoWindowSec: 5,
    privacyMaskPublic: false,
    allowedSenders: ['@MacroDesk', '@HyperliquidWhale', '@DevOpsOnCall', '@DeskRisk'],
    paperOnlyLocked: true,
  };

  private positions: PaperPosition[] = [];
  private alerts: PriceAlertRule[] = [];
  private auditLog: ExecuteActionReceipt[] = [];
  private l2Books: Record<string, [RawL2Level[], RawL2Level[]]> = {};

  private vipMessages: TelegramVipMessage[] = [
    {
      messageId: 'tg-cors-101',
      chatId: 'sandbox-macro',
      senderHandle: '@MacroDesk',
      senderTitle: 'VIP Macro & Rates',
      text: 'FOMC rate-hold odds repricing on Polymarket while ETH perp funding heats up — review Testnet hedge?',
      timestamp: new Date(Date.now() - 45_000).toISOString(),
      priority: 'URGENT',
      linkedPerpSymbol: 'ETH',
      linkedMarketQuery: 'fed',
      mode: 'sandbox-loopback',
      replies: [],
    },
    {
      messageId: 'tg-cors-102',
      chatId: 'sandbox-whale',
      senderHandle: '@HyperliquidWhale',
      senderTitle: 'HL Perp Flow Monitor',
      text: 'BTC perp basis expanding on Hyperliquid alongside spot ETF demand — watching breakout momentum.',
      timestamp: new Date(Date.now() - 180_000).toISOString(),
      priority: 'HIGH',
      linkedPerpSymbol: 'BTC',
      linkedMarketQuery: 'btc',
      mode: 'sandbox-loopback',
      replies: [],
    },
  ];

  private cachedPm: { at: number; markets: PolymarketSnapshot[]; source: 'live' | 'mixed' | 'fallback' } | null =
    null;
  private cachedHl: {
    at: number;
    perps: HyperliquidPerpSnapshot[];
    source: 'testnet-live' | 'mainnet-readonly' | 'fallback';
  } | null = null;

  constructor(bridge: DualModeG2Bridge, customFetch?: typeof fetch) {
    this.bridge = bridge;
    this.fetchImpl = customFetch ?? globalThis.fetch.bind(globalThis);
  }

  getTransportMode(): TransportRuntimeMode {
    return 'direct-live-cors';
  }

  private async hydrateFromStorageOnce(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    try {
      const saved = await this.bridge.getLocalStorage('sightline.v2.state');
      if (!saved) return;
      const parsed = JSON.parse(saved) as Partial<{
        guardrails: UserGuardrails;
        positions: PaperPosition[];
        watchedWalletAddr: string | null;
        watchedWalletLabel?: string;
        auditLog: ExecuteActionReceipt[];
      }>;
      if (parsed.guardrails) {
        this.guardrails = { ...this.guardrails, ...parsed.guardrails, paperOnlyLocked: true };
      }
      if (Array.isArray(parsed.positions)) this.positions = parsed.positions;
      if (parsed.watchedWalletAddr && isValidEvmAddress(parsed.watchedWalletAddr)) {
        this.watchedWalletAddr = parsed.watchedWalletAddr;
        this.watchedWalletLabel = parsed.watchedWalletLabel;
      }
      if (Array.isArray(parsed.auditLog)) this.auditLog = parsed.auditLog;
    } catch {
      // Ignore malformed stored JSON
    }
  }

  private async persistToStorage(): Promise<void> {
    try {
      await this.bridge.setLocalStorage(
        'sightline.v2.state',
        JSON.stringify({
          guardrails: this.guardrails,
          positions: this.positions,
          watchedWalletAddr: this.watchedWalletAddr,
          watchedWalletLabel: this.watchedWalletLabel,
          auditLog: this.auditLog.slice(0, 20),
        }),
      );
    } catch {
      // Ignore
    }
  }

  private async fetchDirectPolymarket(force: boolean): Promise<{
    markets: PolymarketSnapshot[];
    source: 'live' | 'mixed' | 'fallback';
  }> {
    if (!force && this.cachedPm && Date.now() - this.cachedPm.at < 25_000) {
      return { markets: this.cachedPm.markets, source: this.cachedPm.source };
    }
    try {
      const settled = await Promise.allSettled(
        GAMMA_URLS.map(u =>
          this.fetchImpl(u, { signal: AbortSignal.timeout(4500) }).then(r =>
            r.ok ? r.json() : [],
          ),
        ),
      );
      const events: Array<Record<string, unknown>> = [];
      for (const s of settled) {
        if (s.status === 'fulfilled' && Array.isArray(s.value)) events.push(...s.value);
      }
      if (events.length === 0) throw new Error('No Gamma events');

      const seen = new Set<string>();
      const cands: PolymarketSnapshot[] = [];

      for (const ev of events) {
        const id = String(ev.id ?? ev.slug ?? '');
        const title = String(ev.title ?? '').trim();
        const slug = String(ev.slug ?? '').trim();
        if (!id || !title || !slug || seen.has(id) || NOISE_BLOCKLIST_RE.test(title)) continue;
        seen.add(id);

        const mkts = Array.isArray(ev.markets) ? (ev.markets as Array<Record<string, unknown>>) : [];
        for (const m of mkts.slice(0, 3)) {
          if (m.closed === true || m.active === false) continue;
          const q = String(m.question ?? title).trim();
          const grp = String(m.groupItemTitle ?? '').trim();
          const combined = `${title} ${grp} ${q}`;
          if (NOISE_BLOCKLIST_RE.test(combined) || !POSITIVE_DOMAIN_RE.test(combined)) continue;

          const prices = (
            typeof m.outcomePrices === 'string' ? JSON.parse(m.outcomePrices) : m.outcomePrices
          ) as unknown[];
          if (!Array.isArray(prices) || prices.length < 2) continue;
          const yesCents = Number((Number(prices[0]) * 100).toFixed(1));
          if (!Number.isFinite(yesCents) || yesCents < 2 || yesCents > 98) continue;

          const tokenIds = (
            typeof m.clobTokenIds === 'string' ? JSON.parse(m.clobTokenIds) : m.clobTokenIds
          ) as unknown[];
          const clobTokenId = Array.isArray(tokenIds) ? String(tokenIds[0] ?? '') : '';
          const { topic, primarySymbol } = classifyMarketDomain(combined);
          const delta = Number((Number(m.oneDayPriceChange ?? 0) * 100).toFixed(1)) || 0;

          cands.push({
            id: String(m.id ?? slug),
            slug,
            question: q,
            shortTitle: formatDeskMarketTitle(title, grp, q),
            topic: topic as MacroMarketTopic,
            primarySymbol,
            clobTokenId: clobTokenId || undefined,
            outcomes: ['Yes', 'No'],
            yesPriceCents: yesCents,
            noPriceCents: Number((100 - yesCents).toFixed(1)),
            delta24hCents: delta,
            low24hCents: Math.max(1, Number((yesCents - Math.abs(delta)).toFixed(1))),
            high24hCents: Math.min(99, Number((yesCents + Math.abs(delta)).toFixed(1))),
            volume24hUsd: Number(m.volume24hr ?? ev.volume24hr ?? 0) || 0,
            sparkline: [
              Math.max(1, yesCents - delta),
              Math.max(1, yesCents - delta * 0.5),
              yesCents,
            ],
            historySource: 'synthetic-fallback',
            source: 'live',
            url: `https://polymarket.com/event/${encodeURIComponent(slug)}`,
          });
        }
      }

      cands.sort((a, b) => b.volume24hUsd - a.volume24hUsd);
      const picked = cands.slice(0, 5);
      if (picked.length === 0) throw new Error('Zero filtered markets');

      await Promise.all(
        picked.map(async p => {
          if (!p.clobTokenId) return;
          try {
            const r = await this.fetchImpl(
              `${CLOB_URL}?market=${encodeURIComponent(p.clobTokenId)}&interval=1d&fidelity=60`,
              { signal: AbortSignal.timeout(3000) },
            );
            if (!r.ok) return;
            const j = (await r.json()) as { history?: Array<{ p?: number }> };
            const pts = (j.history ?? [])
              .map(h => Number(h.p) * 100)
              .filter(n => Number.isFinite(n) && n >= 0 && n <= 100)
              .map(n => Number(n.toFixed(1)));
            if (pts.length >= 4) {
              p.sparkline = pts.slice(-24);
              p.low24hCents = Math.min(...pts);
              p.high24hCents = Math.max(...pts);
              p.yesPriceCents = pts[pts.length - 1];
              p.delta24hCents = Number((pts[pts.length - 1] - pts[0]).toFixed(1));
              p.historySource = 'clob-24h';
            }
          } catch {
            // Keep Gamma snapshot
          }
        }),
      );

      this.cachedPm = { at: Date.now(), markets: picked, source: 'live' };
      return { markets: picked, source: 'live' };
    } catch {
      return { markets: OFFLINE_PM_SEED, source: 'fallback' };
    }
  }

  private async fetchDirectHyperliquid(force: boolean): Promise<{
    perps: HyperliquidPerpSnapshot[];
    source: 'testnet-live' | 'mainnet-readonly' | 'fallback';
  }> {
    if (!force && this.cachedHl && Date.now() - this.cachedHl.at < 14_000) {
      return { perps: this.cachedHl.perps, source: this.cachedHl.source };
    }
    try {
      const r = await this.fetchImpl(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
        signal: AbortSignal.timeout(4500),
      });
      if (!r.ok) throw new Error('HL HTTP error');
      const data = (await r.json()) as [
        { universe?: Array<{ name: string; szDecimals: number; maxLeverage: number }> },
        Array<Record<string, unknown>>,
      ];
      const uni = data?.[0]?.universe ?? [];
      const ctxs = data?.[1] ?? [];
      const perps: HyperliquidPerpSnapshot[] = [];

      for (const sym of ['BTC', 'ETH', 'SOL', 'HYPE']) {
        const idx = uni.findIndex(u => u.name === sym);
        if (idx < 0 || !ctxs[idx]) continue;
        const meta = uni[idx];
        const ctx = ctxs[idx];
        const midPx = Number(ctx.midPx ?? ctx.markPx ?? 0);
        const prevDayPx = Number(ctx.prevDayPx ?? midPx);
        if (!Number.isFinite(midPx) || midPx <= 0) continue;

        const change24hPct =
          prevDayPx > 0 ? Number((((midPx - prevDayPx) / prevDayPx) * 100).toFixed(2)) : 0;

        perps.push({
          symbol: sym,
          markPx: Number(ctx.markPx ?? midPx),
          midPx,
          oraclePx: Number(ctx.oraclePx ?? midPx),
          prevDayPx,
          low24hPx: Math.min(prevDayPx, midPx) * 0.99,
          high24hPx: Math.max(prevDayPx, midPx) * 1.01,
          change24hPct,
          fundingRateHourlyPct: Number((Number(ctx.funding ?? 0) * 100).toFixed(4)),
          dayNtlVlmUsd: Number(ctx.dayNtlVlm ?? 0) || 0,
          maxLeverage: Number(meta.maxLeverage ?? 20),
          szDecimals: Number(meta.szDecimals ?? 3),
          spreadBps: 1.1,
          vwapBuy250: midPx,
          vwapSell250: midPx,
          sparkline: [prevDayPx, (prevDayPx + midPx) / 2, midPx],
          candleSource: 'synthetic-fallback',
          source: 'mainnet-readonly',
        });
      }

      if (perps.length === 0) throw new Error('Zero HL perps');

      const endTime = Date.now();
      const startTime = endTime - 86_400_000;
      await Promise.all(
        perps.map(async p => {
          const [cRes, bRes] = await Promise.allSettled([
            this.fetchImpl(HL_INFO_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                type: 'candleSnapshot',
                req: { coin: p.symbol, interval: '1h', startTime, endTime },
              }),
              signal: AbortSignal.timeout(3000),
            }).then(res => (res.ok ? res.json() : [])),
            this.fetchImpl(HL_INFO_URL, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'l2Book', coin: p.symbol }),
              signal: AbortSignal.timeout(3000),
            }).then(res => (res.ok ? res.json() : null)),
          ]);

          if (cRes.status === 'fulfilled' && Array.isArray(cRes.value) && cRes.value.length >= 4) {
            const closes = (cRes.value as Array<Record<string, unknown>>)
              .map(c => Number(c.c))
              .filter(n => Number.isFinite(n) && n > 0);
            const lows = (cRes.value as Array<Record<string, unknown>>)
              .map(c => Number(c.l))
              .filter(n => Number.isFinite(n) && n > 0);
            const highs = (cRes.value as Array<Record<string, unknown>>)
              .map(c => Number(c.h))
              .filter(n => Number.isFinite(n) && n > 0);
            if (closes.length >= 4) {
              p.sparkline = closes.slice(-24);
              p.low24hPx = lows.length > 0 ? Math.min(...lows) : Math.min(...closes);
              p.high24hPx = highs.length > 0 ? Math.max(...highs) : Math.max(...closes);
              p.candleSource = 'hl-1h-candles';
            }
          }

          if (bRes.status === 'fulfilled' && bRes.value?.levels) {
            this.l2Books[p.symbol] = bRes.value.levels;
            const buyImp = computeOrderbookImpact(bRes.value.levels, 'LONG', 250, p.symbol, p.midPx);
            const sellImp = computeOrderbookImpact(
              bRes.value.levels,
              'SHORT',
              250,
              p.symbol,
              p.midPx,
            );
            p.spreadBps = buyImp.spreadBps;
            p.vwapBuy250 = buyImp.vwapPriceUsd;
            p.vwapSell250 = sellImp.vwapPriceUsd;
          }
        }),
      );

      this.cachedHl = { at: Date.now(), perps, source: 'mainnet-readonly' };
      return { perps, source: 'mainnet-readonly' };
    } catch {
      return { perps: OFFLINE_HL_SEED, source: 'fallback' };
    }
  }

  private async fetchDirectWallet(
    liveMids: Record<string, number>,
  ): Promise<WatchedWalletSnapshot | null> {
    if (!this.watchedWalletAddr) return null;
    try {
      const r = await this.fetchImpl(HL_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'clearinghouseState', user: this.watchedWalletAddr }),
        signal: AbortSignal.timeout(4000),
      });
      if (!r.ok) throw new Error('clearinghouseState failed');
      const raw = (await r.json()) as Record<string, unknown>;
      return parseClearinghouseState(
        this.watchedWalletAddr,
        raw,
        liveMids,
        this.watchedWalletLabel,
      );
    } catch {
      return {
        address: this.watchedWalletAddr,
        label: this.watchedWalletLabel ?? 'Read-Only Watch',
        accountValueUsd: 128_400,
        totalMarginUsedUsd: 41_200,
        totalNtlPosUsd: 164_800,
        withdrawableUsd: 87_200,
        nearestLiqPct: 15.4,
        overallRiskTier: 'WARN',
        positions: [],
        fetchedAt: new Date().toISOString(),
      };
    }
  }

  private buildStandaloneCards(
    pmList: PolymarketSnapshot[],
    hlList: HyperliquidPerpSnapshot[],
    wallet: WatchedWalletSnapshot | null,
  ): PulseCard[] {
    const cards: PulseCard[] = [];
    const defaultPm = pmList[0] ?? OFFLINE_PM_SEED[0];
    const defaultPerp = hlList.find(p => p.symbol === 'ETH') ?? hlList[0] ?? OFFLINE_HL_SEED[1];
    const openPositions = this.positions.filter(p => p.status === 'OPEN');

    const makeQuickActions = (
      handle: string,
      perp: HyperliquidPerpSnapshot,
      pm: PolymarketSnapshot,
      side: 'LONG' | 'SHORT',
      msgId?: string,
    ): QuickActionProposal[] => {
      const notional = Math.min(this.guardrails.maxNotionalUsd, this.guardrails.defaultNotionalUsd);
      const slPct = this.guardrails.defaultStopLossPct;
      const ob = computeOrderbookImpact(this.l2Books[perp.symbol], side, notional, perp.symbol, perp.midPx);
      const entry = ob.vwapPriceUsd;
      const slPx = side === 'SHORT' ? entry * (1 + slPct / 100) : entry * (1 - slPct / 100);
      const maxLoss = Number(((notional * slPct) / 100).toFixed(2));
      const openPos = openPositions.find(p => p.symbol === perp.symbol);
      const sideTitle = side === 'SHORT' ? 'Short' : 'Long';
      const quotedAtMs = Date.now();
      const targetCents = Math.min(96, Math.max(15, Math.round(pm.yesPriceCents + 8)));

      const first: QuickActionProposal = openPos
        ? {
            id: `cors-close-${openPos.orderId}`,
            kind: 'CLOSE_POSITION',
            shortG2Label: `Close ${openPos.side} $${openPos.notionalUsd} ${openPos.symbol}`,
            confirmTitle: 'Confirm Position Close',
            actionSummary: `Flatten ${openPos.side} $${openPos.notionalUsd} ${openPos.symbol}-PERP @ ${formatUsdCompact(perp.midPx)}`,
            safetyLine: `Live uPnL ${openPos.unrealizedPnlUsd >= 0 ? '+' : ''}$${openPos.unrealizedPnlUsd.toFixed(2)}  ·  Paper Only`,
            notifyLine: `Receipt -> ${handle}  ·  $0 real funds`,
            quotedAtMs,
            payload: { kind: 'CLOSE_POSITION', orderId: openPos.orderId, notifyTelegramHandle: handle },
          }
        : {
            id: `cors-order-${perp.symbol}`,
            kind: 'HL_TESTNET_ORDER',
            shortG2Label: `${sideTitle} $${notional} ${perp.symbol}-PERP  ·  SL ${slPct}%`,
            confirmTitle: 'Confirm Testnet Hedge',
            actionSummary: `${sideTitle} $${notional} ${perp.symbol}-PERP @ ${formatUsdCompact(entry)}`,
            vwapLine: `VWAP ${formatUsdCompact(entry)}  ·  ${ob.slippageBps.toFixed(1)} bps  ·  Liq ~${ob.estLiqDistancePct}%`,
            safetyLine: `Max risk $${maxLoss.toFixed(2)}  ·  SL ${formatUsdCompact(slPx)}  ·  Paper Only`,
            notifyLine: `Receipt -> ${handle}  ·  $0 real funds`,
            quotedAtMs,
            quotedMidPx: ob.midPriceUsd,
            orderbookPreview: ob,
            payload: {
              kind: 'HL_TESTNET_ORDER',
              symbol: perp.symbol,
              side,
              notionalUsd: notional,
              stopLossPct: slPct,
              quotedMidPx: ob.midPriceUsd,
              quotedAtMs,
              notifyTelegramHandle: handle,
              sourceMessageId: msgId,
            },
          };

      return [
        first,
        {
          id: `cors-reply-${perp.symbol}`,
          kind: 'TELEGRAM_REPLY',
          shortG2Label: `Reply ${handle}  ·  "On it — ${sideTitle.toLowerCase()}ing $${notional} ${perp.symbol}"`,
          confirmTitle: 'Confirm Telegram Reply',
          actionSummary: `Send to ${handle}: On it — ${sideTitle.toLowerCase()}ing $${notional} ${perp.symbol}`,
          safetyLine: 'Verified VIP thread  ·  No order attached',
          notifyLine: `Channel ${handle}  ·  $0 real funds`,
          quotedAtMs,
          payload: {
            kind: 'TELEGRAM_REPLY',
            chatId: 'sandbox-macro',
            recipientHandle: handle,
            replyText: `On it — ${sideTitle.toLowerCase()}ing $${notional} ${perp.symbol} (${formatUsdCompact(entry)}).`,
            sourceMessageId: msgId,
          },
        },
        {
          id: `cors-alert-${pm.id}`,
          kind: 'PRICE_ALERT',
          shortG2Label: `Alert  ·  ${pm.shortTitle} >= ${targetCents}¢`,
          confirmTitle: 'Confirm Odds Alert',
          actionSummary: `Watch ${pm.shortTitle} >= ${targetCents}¢`,
          safetyLine: 'Read-only watch rule  ·  Zero capital committed',
          notifyLine: `Alert -> G2 Lens + ${handle}`,
          quotedAtMs,
          payload: {
            kind: 'PRICE_ALERT',
            targetType: 'POLYMARKET',
            symbolOrSlug: pm.slug,
            label: pm.shortTitle,
            threshold: targetCents,
            direction: 'ABOVE',
            notifyTelegramHandle: handle,
          },
        },
        {
          id: 'cors-voice',
          kind: 'VOICE_TRIGGER',
          shortG2Label: 'Voice  ·  Speak custom trade, reply, or alert',
          confirmTitle: 'Voice Capture',
          actionSummary: 'Open G2 microphone for spoken intent',
          safetyLine: '2-step confirmation enforced after voice parse',
          notifyLine: 'Spoken intent -> Safety Confirm',
        },
      ];
    };

    if (wallet) {
      const top = wallet.positions[0];
      const perp = hlList.find(p => p.symbol === top?.coin) ?? defaultPerp;
      const liqLabel =
        wallet.nearestLiqPct !== null ? `LIQ ${wallet.nearestLiqPct.toFixed(0)}%` : 'SAFE';
      cards.push({
        id: `card-wallet-${wallet.address.slice(0, 10)}`,
        category: 'wallet',
        priority: wallet.overallRiskTier === 'DANGER' ? 'URGENT' : 'HIGH',
        headlineTag: wallet.label || shortenAddress(wallet.address),
        ageLabel: wallet.overallRiskTier,
        primaryQuote: top
          ? `Watch ${shortenAddress(wallet.address)}: ${top.side} ${top.coin} (${top.leverage}x) — nearest liquidation ${wallet.nearestLiqPct?.toFixed(1) ?? 'safe'}%.`
          : `Watch ${shortenAddress(wallet.address)}: Account healthy, no leveraged positions near liquidation.`,
        hlSummary: {
          symbol: perp.symbol,
          priceUsd: perp.midPx,
          low24hPx: perp.low24hPx,
          high24hPx: perp.high24hPx,
          spreadBps: perp.spreadBps,
          change24hPct: perp.change24hPct,
          fundingHourlyPct: perp.fundingRateHourlyPct,
        },
        walletSummary: {
          addressShort: shortenAddress(wallet.address),
          label: wallet.label,
          accountValueUsd: wallet.accountValueUsd,
          marginUsedUsd: wallet.totalMarginUsedUsd,
          topCoin: top?.coin ?? perp.symbol,
          topSide: top?.side ?? 'LONG',
          topPnlUsd: top?.unrealizedPnlUsd ?? 0,
          nearestLiqPct: wallet.nearestLiqPct,
          riskTier: wallet.overallRiskTier,
        },
        sparklineSeries: perp.sparkline,
        sparklineLabel: liqLabel,
        sparklineDeltaLabel: wallet.overallRiskTier,
        sparklineLowLabel: `L ${formatUsdCompact(perp.low24hPx)}`,
        sparklineHighLabel: `H ${formatUsdCompact(perp.high24hPx)}`,
        gaugeRatio:
          wallet.nearestLiqPct !== null
            ? Math.min(1, Math.max(0.08, 1 - wallet.nearestLiqPct / 40))
            : 0.25,
        telegramHandle: '@MacroDesk',
        quickActions: makeQuickActions(
          '@MacroDesk',
          perp,
          defaultPm,
          top?.side === 'LONG' ? 'SHORT' : 'LONG',
        ),
      });
    }

    for (let i = 0; i < Math.min(3, this.vipMessages.length); i++) {
      const m = this.vipMessages[i];
      const perp = hlList.find(p => p.symbol === m.linkedPerpSymbol) ?? defaultPerp;
      const pm = pmList.find(x => x.primarySymbol === perp.symbol) ?? defaultPm;
      const openPos = openPositions.find(p => p.symbol === perp.symbol);
      cards.push({
        id: `card-${m.messageId}`,
        category: i === 0 ? 'catalyst' : 'telegram',
        priority: m.priority,
        headlineTag: m.senderHandle,
        ageLabel: 'Live',
        primaryQuote: m.text,
        pmSummary: {
          label: pm.shortTitle,
          yesCents: pm.yesPriceCents,
          deltaCents: pm.delta24hCents,
          low24hCents: pm.low24hCents,
          high24hCents: pm.high24hCents,
          slug: pm.slug,
          source: pm.source,
        },
        hlSummary: {
          symbol: perp.symbol,
          priceUsd: perp.midPx,
          low24hPx: perp.low24hPx,
          high24hPx: perp.high24hPx,
          spreadBps: perp.spreadBps,
          change24hPct: perp.change24hPct,
          fundingHourlyPct: perp.fundingRateHourlyPct,
        },
        openPositionSummary: openPos
          ? {
              orderId: openPos.orderId,
              side: openPos.side,
              notionalUsd: openPos.notionalUsd,
              unrealizedPnlUsd: openPos.unrealizedPnlUsd,
            }
          : undefined,
        sparklineSeries: pm.sparkline,
        sparklineLabel: `YES ${pm.yesPriceCents.toFixed(0)}¢`,
        sparklineDeltaLabel: `${pm.delta24hCents >= 0 ? '+' : ''}${pm.delta24hCents.toFixed(1)}¢`,
        sparklineLowLabel: `L ${pm.low24hCents.toFixed(0)}¢`,
        sparklineHighLabel: `H ${pm.high24hCents.toFixed(0)}¢`,
        gaugeRatio: Math.min(1, Math.max(0.05, pm.yesPriceCents / 100)),
        telegramChatId: m.chatId,
        telegramHandle: m.senderHandle,
        telegramMessageId: m.messageId,
        quickActions: makeQuickActions(m.senderHandle, perp, pm, 'SHORT', m.messageId),
      });
    }

    for (const pm of pmList.slice(0, 2)) {
      const perp = hlList.find(p => p.symbol === pm.primarySymbol) ?? defaultPerp;
      cards.push({
        id: `card-mkt-${pm.id}`,
        category: 'market',
        priority: 'HIGH',
        headlineTag: 'Polymarket',
        ageLabel: `$${(pm.volume24hUsd / 1_000_000).toFixed(1)}M vol`,
        primaryQuote: pm.question,
        pmSummary: {
          label: pm.shortTitle,
          yesCents: pm.yesPriceCents,
          deltaCents: pm.delta24hCents,
          low24hCents: pm.low24hCents,
          high24hCents: pm.high24hCents,
          slug: pm.slug,
          source: pm.source,
        },
        hlSummary: {
          symbol: perp.symbol,
          priceUsd: perp.midPx,
          low24hPx: perp.low24hPx,
          high24hPx: perp.high24hPx,
          spreadBps: perp.spreadBps,
          change24hPct: perp.change24hPct,
          fundingHourlyPct: perp.fundingRateHourlyPct,
        },
        sparklineSeries: pm.sparkline,
        sparklineLabel: `YES ${pm.yesPriceCents.toFixed(0)}¢`,
        sparklineDeltaLabel: `${pm.delta24hCents >= 0 ? '+' : ''}${pm.delta24hCents.toFixed(1)}¢`,
        sparklineLowLabel: `L ${pm.low24hCents.toFixed(0)}¢`,
        sparklineHighLabel: `H ${pm.high24hCents.toFixed(0)}¢`,
        gaugeRatio: Math.min(1, Math.max(0.05, pm.yesPriceCents / 100)),
        telegramHandle: '@MacroDesk',
        quickActions: makeQuickActions('@MacroDesk', perp, pm, 'LONG'),
      });
    }

    return cards;
  }

  async fetchSignals(forceRefresh = false): Promise<SignalsBundleResponse> {
    await this.hydrateFromStorageOnce();
    const [pmRes, hlRes] = await Promise.all([
      this.fetchDirectPolymarket(forceRefresh),
      this.fetchDirectHyperliquid(forceRefresh),
    ]);

    const mids = Object.fromEntries(hlRes.perps.map(p => [p.symbol, p.midPx]));
    for (const pos of this.positions) {
      if (pos.status !== 'OPEN') continue;
      const mark = mids[pos.symbol];
      if (!mark) continue;
      pos.currentPx = mark;
      const diff = pos.side === 'LONG' ? mark - pos.entryPx : pos.entryPx - mark;
      pos.unrealizedPnlUsd = Number((diff * pos.sizeCoins).toFixed(2));
      pos.unrealizedPnlPct = Number(((pos.unrealizedPnlUsd / pos.notionalUsd) * 100).toFixed(2));
    }

    const watchedWallet = await this.fetchDirectWallet(mids);
    const cards = this.buildStandaloneCards(pmRes.markets, hlRes.perps, watchedWallet);

    return {
      fetchedAt: new Date().toISOString(),
      transportMode: 'direct-live-cors',
      feedsStatus: {
        polymarket: pmRes.source,
        hyperliquid: hlRes.source,
        telegram: 'sandbox-loopback',
      },
      guardrails: { ...this.guardrails, allowedSenders: [...this.guardrails.allowedSenders] },
      watchedWallet,
      cards,
      polymarket: pmRes.markets,
      hyperliquid: hlRes.perps,
      positions: this.positions.filter(p => p.status === 'OPEN'),
      alerts: [...this.alerts],
      telegramMessages: this.vipMessages.map(m => ({ ...m, replies: [...m.replies] })),
      auditLog: [...this.auditLog],
      pairing: {
        pairingCode: this.pairingCode,
        pairCommand: `/pair ${this.pairingCode}`,
        paired: true,
        pairedChatId: 'sandbox-macro',
        pairedHandle: '@MacroDesk (Direct CORS)',
        botConnected: false,
        botUsername: null,
        mode: 'sandbox-loopback',
      },
    };
  }

  async executeAction(payload: ExecuteActionRequest): Promise<ExecuteActionReceipt> {
    await this.hydrateFromStorageOnce();
    const receiptId = `RCPT-${randomHexId(6)}`;
    const executedAt = new Date().toISOString();

    if (payload.kind === 'TELEGRAM_REPLY') {
      const msgId = `tg-cors-${randomHexId(4)}`;
      const target =
        this.vipMessages.find(m => m.messageId === payload.sourceMessageId) ?? this.vipMessages[0];
      target?.replies.unshift({
        replyId: msgId,
        text: payload.replyText,
        sentAt: executedAt,
        kind: payload.viaVoice ? 'VOICE_REPLY' : 'SMART_REPLY',
      });
      const rcpt: ExecuteActionReceipt = {
        receiptId,
        executedAt,
        kind: 'TELEGRAM_REPLY',
        headline: `Sent to ${payload.recipientHandle} (${msgId})`,
        detailLine: payload.replyText.slice(0, 80),
        safetyBadge: 'DIRECT CORS SANDBOX · NO FUNDS MOVED',
        telegramReceipt: {
          messageId: msgId,
          mode: 'sandbox-loopback',
          recipientHandle: payload.recipientHandle,
          text: payload.replyText,
        },
      };
      this.auditLog.unshift(rcpt);
      await this.persistToStorage();
      return rcpt;
    }

    if (payload.kind === 'HL_TESTNET_ORDER') {
      const hl = await this.fetchDirectHyperliquid(false);
      const perp = hl.perps.find(p => p.symbol === payload.symbol) ?? OFFLINE_HL_SEED[1];
      const drift = checkAdversePriceDrift(payload.quotedMidPx, perp.midPx, 100);
      if (drift.drifted) {
        throw new Error(
          `Price drifted ${(drift.driftBps / 100).toFixed(2)}% (>1.00% guard) — refresh quote.`,
        );
      }

      const notional = Math.min(this.guardrails.maxNotionalUsd, Math.max(10, payload.notionalUsd));
      const slPct = payload.stopLossPct || this.guardrails.defaultStopLossPct;
      const ob = computeOrderbookImpact(
        this.l2Books[perp.symbol],
        payload.side,
        notional,
        perp.symbol,
        perp.midPx,
      );
      const entryPx = ob.vwapPriceUsd;
      const stopLossPx = Number(
        (payload.side === 'SHORT'
          ? entryPx * (1 + slPct / 100)
          : entryPx * (1 - slPct / 100)
        ).toFixed(entryPx >= 100 ? 2 : 4),
      );
      const pos: PaperPosition = {
        orderId: `SL-TN-${randomHexId(8)}`,
        symbol: perp.symbol,
        side: payload.side,
        notionalUsd: notional,
        sizeCoins: Number((notional / entryPx).toFixed(4)),
        entryPx,
        currentPx: perp.midPx,
        stopLossPx,
        stopLossPct: slPct,
        maxLossUsd: Number(((notional * slPct) / 100).toFixed(2)),
        spreadBps: ob.spreadBps,
        slippageBps: ob.slippageBps,
        unrealizedPnlUsd: 0,
        unrealizedPnlPct: 0,
        openedAt: executedAt,
        status: 'OPEN',
        linkedTelegramHandle: payload.notifyTelegramHandle ?? '@MacroDesk',
      };
      this.positions.unshift(pos);

      const tgId = `tg-cors-${randomHexId(4)}`;
      const rcptText = `[Sightline Receipt ${pos.orderId}] ${pos.side} $${pos.notionalUsd} ${pos.symbol}-PERP @ VWAP ${formatUsdCompact(entryPx)}`;
      this.vipMessages[0]?.replies.unshift({
        replyId: tgId,
        text: rcptText,
        sentAt: executedAt,
        kind: 'EXECUTION_RECEIPT',
      });

      const rcpt: ExecuteActionReceipt = {
        receiptId,
        executedAt,
        kind: 'HL_TESTNET_ORDER',
        headline: `${pos.orderId} · ${pos.side} $${pos.notionalUsd} ${pos.symbol}-PERP`,
        detailLine: `VWAP ${formatUsdCompact(entryPx)} · SL ${formatUsdCompact(stopLossPx)} · TG ${tgId}`,
        safetyBadge: 'TESTNET / PAPER ONLY · $0 REAL FUNDS',
        hlOrder: pos,
        telegramReceipt: {
          messageId: tgId,
          mode: 'sandbox-loopback',
          recipientHandle: pos.linkedTelegramHandle ?? '@MacroDesk',
          text: rcptText,
        },
      };
      this.auditLog.unshift(rcpt);
      await this.persistToStorage();
      return rcpt;
    }

    if (payload.kind === 'CLOSE_POSITION') {
      const closed: PaperPosition[] = [];
      for (const p of this.positions) {
        if (p.status === 'OPEN' && (payload.orderId === 'ALL' || p.orderId === payload.orderId)) {
          p.status = 'CLOSED';
          p.closedAt = executedAt;
          p.realizedPnlUsd = p.unrealizedPnlUsd;
          closed.push({ ...p });
        }
      }
      const rcpt: ExecuteActionReceipt = {
        receiptId,
        executedAt,
        kind: 'CLOSE_POSITION',
        headline: `Closed ${closed.length} Testnet position(s)`,
        detailLine: `Marked closed at live Hyperliquid mid`,
        safetyBadge: 'TESTNET / PAPER ONLY · $0 REAL FUNDS',
        closedOrders: closed,
      };
      this.auditLog.unshift(rcpt);
      await this.persistToStorage();
      return rcpt;
    }

    const rule: PriceAlertRule = {
      alertId: `ALRT-${randomHexId(6)}`,
      targetType: payload.targetType,
      symbolOrSlug: payload.symbolOrSlug,
      label: payload.label,
      threshold: payload.threshold,
      direction: payload.direction,
      createdAt: executedAt,
      triggered: false,
    };
    this.alerts.unshift(rule);
    const rcpt: ExecuteActionReceipt = {
      receiptId,
      executedAt,
      kind: 'PRICE_ALERT',
      headline: `${rule.alertId} · ${rule.label} >= ${rule.threshold}`,
      detailLine: 'Armed on Sightline G2 HUD',
      safetyBadge: 'READ-ONLY WATCH RULE · $0 REAL FUNDS',
      alertRule: rule,
    };
    this.auditLog.unshift(rcpt);
    await this.persistToStorage();
    return rcpt;
  }

  async submitVoiceStt(params: {
    pcmBase64?: string;
    audioBase64?: string;
    transcriptHint?: string;
    activeCardId?: string;
  }): Promise<SttResponse> {
    const rawB64 = params.audioBase64 ?? params.pcmBase64;
    const pcmBytes = rawB64 ? base64ToUint8(rawB64) : new Uint8Array(0);
    const pcmRmsInt16 = computePcm16Rms(pcmBytes);
    const { wavBytes, durationMs } = encodePcmToWavBlob(pcmBytes);

    let transcript = params.transcriptHint?.trim() || '';
    let engine: SttResponse['engine'] = 'browser-hint';

    // Optional local-only BYO Groq / OpenAI Whisper key when user speaks into physical G2 mic
    const byoKey = getLocalByoSttKey();
    if (!transcript && byoKey && pcmRmsInt16 >= 150 && pcmBytes.byteLength >= 800) {
      const isGroq = byoKey.startsWith('gsk_');
      const url = isGroq
        ? 'https://api.groq.com/openai/v1/audio/transcriptions'
        : 'https://api.openai.com/v1/audio/transcriptions';
      const model = isGroq ? 'whisper-large-v3-turbo' : 'whisper-1';
      try {
        const form = new FormData();
        form.append(
          'file',
          new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' }),
          'g2-voice.wav',
        );
        form.append('model', model);
        form.append('language', 'en');
        const r = await this.fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${byoKey}` },
          body: form,
          signal: AbortSignal.timeout(6500),
        });
        if (r.ok) {
          const j = (await r.json()) as { text?: string };
          if (j.text?.trim()) {
            transcript = j.text.trim();
            engine = 'cloud-whisper';
          }
        }
      } catch {
        // Non-fatal
      }
    }

    if (!transcript) {
      return {
        ok: true,
        transcript: '',
        unrecognized: true,
        reason:
          pcmRmsInt16 < 150
            ? 'No speech detected (PCM RMS < 150 silence floor)'
            : 'No speech detected or STT key unset',
        wavBytesLength: wavBytes.byteLength,
        durationMs,
        rmsEnergy: Number((pcmRmsInt16 / 32768).toFixed(4)),
        pcmRmsInt16,
        voiceDetected: false,
        engine: 'unrecognized-silence',
        proposal: null,
      };
    }

    const bundle = await this.fetchSignals(false);
    const activeCard = bundle.cards.find(c => c.id === params.activeCardId) ?? bundle.cards[0];
    const liveMidPrices = Object.fromEntries(bundle.hyperliquid.map(p => [p.symbol, p.midPx]));
    const proposal = parseVoiceIntent(transcript, {
      activeCard,
      liveMidPrices,
      l2Books: this.l2Books,
      guardrails: this.guardrails,
      openPositions: bundle.positions,
    });

    return {
      ok: true,
      transcript,
      unrecognized: false,
      wavBytesLength: wavBytes.byteLength,
      durationMs,
      rmsEnergy: Number((pcmRmsInt16 / 32768).toFixed(4)),
      pcmRmsInt16,
      voiceDetected: true,
      engine,
      proposal,
    };
  }

  async injectTelegramAlert(custom?: {
    senderHandle?: string;
    text?: string;
    linkedPerpSymbol?: string;
    linkedMarketQuery?: string;
  }): Promise<{ bundle: SignalsBundleResponse }> {
    const senderHandle = custom?.senderHandle?.trim() || '@MacroDesk';
    const text =
      custom?.text?.trim() ||
      'FOMC hold odds surging +9¢ on Polymarket while ETH funding spikes — hedge ETH exposure?';
    this.vipMessages.unshift({
      messageId: `tg-cors-${Date.now().toString(36).toUpperCase()}`,
      chatId: 'sandbox-macro',
      senderHandle,
      senderTitle: 'VIP Catalyst Desk',
      text,
      timestamp: new Date().toISOString(),
      priority: 'URGENT',
      linkedPerpSymbol: custom?.linkedPerpSymbol?.toUpperCase() || 'ETH',
      linkedMarketQuery: custom?.linkedMarketQuery || 'fed',
      mode: 'sandbox-loopback',
      replies: [],
    });
    return { bundle: await this.fetchSignals(false) };
  }

  async rotatePairCode(): Promise<void> {
    this.pairingCode = `SL-${Math.floor(100000 + Math.random() * 899999)}`;
  }

  async connectTelegramToken(): Promise<{ ok: boolean; error?: string }> {
    return {
      ok: false,
      error: 'Start Express proxy (`npm start`) to bind a live Telegram Bot token in server RAM.',
    };
  }

  async updateGuardrails(
    patch: Partial<UserGuardrails>,
  ): Promise<{ bundle: SignalsBundleResponse }> {
    if (typeof patch.maxNotionalUsd === 'number') {
      this.guardrails.maxNotionalUsd = Math.min(2500, Math.max(50, Math.round(patch.maxNotionalUsd)));
    }
    if (typeof patch.defaultNotionalUsd === 'number') {
      this.guardrails.defaultNotionalUsd = Math.min(
        this.guardrails.maxNotionalUsd,
        Math.max(25, Math.round(patch.defaultNotionalUsd)),
      );
    }
    if (this.guardrails.defaultNotionalUsd > this.guardrails.maxNotionalUsd) {
      this.guardrails.defaultNotionalUsd = this.guardrails.maxNotionalUsd;
    }
    if (typeof patch.defaultStopLossPct === 'number') {
      this.guardrails.defaultStopLossPct = patch.defaultStopLossPct;
    }
    if (typeof patch.undoWindowSec === 'number') {
      this.guardrails.undoWindowSec = Math.min(15, Math.max(0, Math.round(patch.undoWindowSec)));
    }
    if (typeof patch.privacyMaskPublic === 'boolean') {
      this.guardrails.privacyMaskPublic = patch.privacyMaskPublic;
    }
    if (Array.isArray(patch.allowedSenders) && patch.allowedSenders.length > 0) {
      this.guardrails.allowedSenders = patch.allowedSenders;
    }
    await this.persistToStorage();
    return { bundle: await this.fetchSignals(false) };
  }

  async setWatchedWallet(
    address: string | null,
    label?: string,
  ): Promise<{ bundle: SignalsBundleResponse }> {
    if (!address || !address.trim()) {
      this.watchedWalletAddr = null;
      this.watchedWalletLabel = undefined;
    } else if (isValidEvmAddress(address)) {
      this.watchedWalletAddr = address.trim();
      this.watchedWalletLabel = label?.trim() || undefined;
    } else {
      throw new Error('Invalid 0x wallet address.');
    }
    await this.persistToStorage();
    return { bundle: await this.fetchSignals(false) };
  }
}

/**
 * Probes `${apiBase}/api/health` (`1,200ms` timeout). Routes via `ExpressProxy` when reachable
 * and seamlessly switches to `StandaloneCorsTransport` when running standalone/static!
 */
export async function createDualTransportEngine(
  bridge: DualModeG2Bridge,
  apiBase = '',
  customFetch?: typeof fetch,
): Promise<ExtendedSightlineTransport> {
  const fetchFn = customFetch ?? globalThis.fetch.bind(globalThis);
  const standalone = new StandaloneCorsTransport(bridge, fetchFn);
  const cleanBase = apiBase.replace(/\/$/, '');

  let proxyHealthy = false;
  try {
    const probe = await fetchFn(`${cleanBase}/api/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (probe.ok) {
      const j = (await probe.json()) as { ok?: boolean };
      proxyHealthy = Boolean(j?.ok);
    }
  } catch {
    proxyHealthy = false;
  }

  if (!proxyHealthy) {
    return standalone;
  }

  let activeMode: TransportRuntimeMode = 'express-proxy';

  async function proxyJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchFn(`${cleanBase}${path}`, {
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      ...init,
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  return {
    getTransportMode() {
      return activeMode;
    },
    async fetchSignals(forceRefresh = false) {
      try {
        const q = forceRefresh ? '?refresh=1' : '';
        const b = await proxyJson<SignalsBundleResponse>(`/api/signals${q}`);
        activeMode = 'express-proxy';
        return { ...b, transportMode: 'express-proxy' };
      } catch {
        activeMode = 'direct-live-cors';
        return standalone.fetchSignals(forceRefresh);
      }
    },
    async executeAction(payload) {
      if (activeMode === 'direct-live-cors') return standalone.executeAction(payload);
      const r = await proxyJson<{ ok: boolean; receipt: ExecuteActionReceipt }>('/api/act', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return r.receipt;
    },
    async submitVoiceStt(params) {
      // If user configured a local BYO Whisper key in browser and has no transcriptHint, use local BYO Whisper first!
      if (!params.transcriptHint && getLocalByoSttKey()) {
        return standalone.submitVoiceStt(params);
      }
      if (activeMode === 'direct-live-cors') return standalone.submitVoiceStt(params);
      try {
        return await proxyJson<SttResponse>('/api/stt', {
          method: 'POST',
          body: JSON.stringify(params),
        });
      } catch {
        return standalone.submitVoiceStt(params);
      }
    },
    async injectTelegramAlert(custom) {
      if (activeMode === 'direct-live-cors') return standalone.injectTelegramAlert(custom);
      return proxyJson<{ ok: boolean; bundle: SignalsBundleResponse }>('/api/telegram/inject', {
        method: 'POST',
        body: JSON.stringify(custom ?? {}),
      });
    },
    async rotatePairCode() {
      if (activeMode === 'direct-live-cors') return standalone.rotatePairCode();
      await proxyJson('/api/pair', { method: 'POST', body: '{}' });
    },
    async connectTelegramToken(botToken, chatId) {
      if (activeMode === 'direct-live-cors') {
        return standalone.connectTelegramToken();
      }
      const res = await fetchFn(`${cleanBase}/api/telegram/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken, chatId }),
      });
      return (await res.json()) as { ok: boolean; error?: string };
    },
    async updateGuardrails(patch) {
      if (activeMode === 'direct-live-cors') return standalone.updateGuardrails(patch);
      return proxyJson<{ ok: boolean; bundle: SignalsBundleResponse }>('/api/guardrails', {
        method: 'POST',
        body: JSON.stringify(patch),
      });
    },
    async setWatchedWallet(address, label) {
      if (activeMode === 'direct-live-cors') return standalone.setWatchedWallet(address, label);
      return proxyJson<{ ok: boolean; bundle: SignalsBundleResponse }>('/api/wallet', {
        method: 'POST',
        body: JSON.stringify({ address: address ?? '', label }),
      });
    },
  };
}
