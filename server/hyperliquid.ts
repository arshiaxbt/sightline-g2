import crypto from 'node:crypto';
import {
  checkAdversePriceDrift,
  computeOrderbookImpact,
  isValidEvmAddress,
  parseClearinghouseState,
  type RawL2Level,
} from '../src/domain/marketMath';
import type {
  HyperliquidOrderPayload,
  HyperliquidPerpSnapshot,
  OrderbookImpactPreview,
  PaperPosition,
  WatchedWalletSnapshot,
} from '../src/domain/types';

const HL_TESTNET_INFO_URL = 'https://api.hyperliquid-testnet.xyz/info';
const HL_MAINNET_INFO_URL = 'https://api.hyperliquid.xyz/info';

const WATCH_SYMBOLS = ['BTC', 'ETH', 'SOL', 'HYPE', 'ARB', 'AVAX'];
const ENRICH_CANDLE_SYMBOLS = new Set(['BTC', 'ETH', 'SOL', 'HYPE']);
const CACHE_TTL_MS = 14_000;

interface HlCache {
  fetchedAtMs: number;
  perps: HyperliquidPerpSnapshot[];
  l2Books: Record<string, [RawL2Level[], RawL2Level[]]>;
  source: 'testnet-live' | 'mainnet-readonly' | 'fallback';
}

let cache: HlCache | null = null;
const paperPositions: PaperPosition[] = [];
let watchedWalletAddress: string | null = null;
let watchedWalletLabel: string | undefined;

function buildPriceSparkline(currentPx: number, prevDayPx: number, sym: string): number[] {
  const points = 20;
  const start = prevDayPx > 0 ? prevDayPx : currentPx * 0.985;
  let seed = 1337;
  for (let i = 0; i < sym.length; i++) {
    seed = (seed * 33 + sym.charCodeAt(i)) >>> 0;
  }
  const out: number[] = [];
  for (let i = 0; i < points; i++) {
    if (i === points - 1) {
      out.push(Number(currentPx.toFixed(currentPx >= 100 ? 2 : 4)));
      continue;
    }
    const t = i / (points - 1);
    seed = Math.imul(seed ^ (seed >>> 13), 1597334677) >>> 0;
    const jitter = ((seed % 1000) / 1000 - 0.5) * Math.abs(currentPx - start) * 0.42;
    const val = Math.max(0.01, start + (currentPx - start) * t + jitter * (1 - t * 0.5));
    out.push(Number(val.toFixed(currentPx >= 100 ? 2 : 4)));
  }
  return out;
}

export const FALLBACK_HYPERLIQUID_PERPS: HyperliquidPerpSnapshot[] = [
  {
    symbol: 'BTC',
    markPx: 62115.0,
    midPx: 62126.5,
    oraclePx: 60614.1,
    prevDayPx: 58691.0,
    low24hPx: 58420.0,
    high24hPx: 62640.0,
    change24hPct: 5.85,
    fundingRateHourlyPct: 0.0771,
    dayNtlVlmUsd: 2_396_431,
    maxLeverage: 40,
    szDecimals: 5,
    spreadBps: 0.9,
    vwapBuy250: 62129.4,
    vwapSell250: 62123.6,
    sparkline: buildPriceSparkline(62126.5, 58691.0, 'BTC'),
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
  {
    symbol: 'ETH',
    markPx: 1749.9,
    midPx: 1750.95,
    oraclePx: 1688.4,
    prevDayPx: 1639.6,
    low24hPx: 1632.0,
    high24hPx: 1764.5,
    change24hPct: 6.79,
    fundingRateHourlyPct: 0.2773,
    dayNtlVlmUsd: 1_003_450,
    maxLeverage: 25,
    szDecimals: 4,
    spreadBps: 1.1,
    vwapBuy250: 1751.15,
    vwapSell250: 1750.75,
    sparkline: buildPriceSparkline(1750.95, 1639.6, 'ETH'),
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
  {
    symbol: 'SOL',
    markPx: 70.65,
    midPx: 70.66,
    oraclePx: 70.93,
    prevDayPx: 67.44,
    low24hPx: 67.1,
    high24hPx: 71.4,
    change24hPct: 4.77,
    fundingRateHourlyPct: -0.0032,
    dayNtlVlmUsd: 245_966,
    maxLeverage: 10,
    szDecimals: 2,
    spreadBps: 1.4,
    vwapBuy250: 70.67,
    vwapSell250: 70.65,
    sparkline: buildPriceSparkline(70.66, 67.44, 'SOL'),
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
  {
    symbol: 'HYPE',
    markPx: 60.0,
    midPx: 58.88,
    oraclePx: 60.0,
    prevDayPx: 56.2,
    low24hPx: 55.8,
    high24hPx: 60.9,
    change24hPct: 4.77,
    fundingRateHourlyPct: 0.01,
    dayNtlVlmUsd: 182_400,
    maxLeverage: 10,
    szDecimals: 2,
    spreadBps: 2.2,
    vwapBuy250: 58.9,
    vwapSell250: 58.86,
    sparkline: buildPriceSparkline(58.88, 56.2, 'HYPE'),
    candleSource: 'synthetic-fallback',
    source: 'fallback',
  },
];

async function fetch24hCandlesAndBook(symbol: string): Promise<{
  closes?: number[];
  low24h?: number;
  high24h?: number;
  levels?: [RawL2Level[], RawL2Level[]];
}> {
  const endTime = Date.now();
  const startTime = endTime - 86_400_000;

  const [candleRes, bookRes] = await Promise.allSettled([
    fetch(HL_MAINNET_INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'candleSnapshot',
        req: { coin: symbol, interval: '1h', startTime, endTime },
      }),
      signal: AbortSignal.timeout(3500),
    }).then(async r => (r.ok ? ((await r.json()) as Array<Record<string, unknown>>) : [])),
    fetch(HL_MAINNET_INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'l2Book', coin: symbol }),
      signal: AbortSignal.timeout(3500),
    }).then(async r => (r.ok ? ((await r.json()) as { levels?: [RawL2Level[], RawL2Level[]] }) : null)),
  ]);

  let closes: number[] | undefined;
  let low24h: number | undefined;
  let high24h: number | undefined;

  if (candleRes.status === 'fulfilled' && Array.isArray(candleRes.value) && candleRes.value.length >= 4) {
    const cList = candleRes.value.map(c => Number(c.c)).filter(n => Number.isFinite(n) && n > 0);
    const lList = candleRes.value.map(c => Number(c.l)).filter(n => Number.isFinite(n) && n > 0);
    const hList = candleRes.value.map(c => Number(c.h)).filter(n => Number.isFinite(n) && n > 0);
    if (cList.length >= 4) {
      closes = cList.slice(-24);
      low24h = lList.length > 0 ? Math.min(...lList) : Math.min(...closes);
      high24h = hList.length > 0 ? Math.max(...hList) : Math.max(...closes);
    }
  }

  const levels =
    bookRes.status === 'fulfilled' && bookRes.value?.levels ? bookRes.value.levels : undefined;

  return { closes, low24h, high24h, levels };
}

async function queryHlEndpoint(
  endpointUrl: string,
  sourceTag: 'testnet-live' | 'mainnet-readonly',
): Promise<{
  perps: HyperliquidPerpSnapshot[];
  l2Books: Record<string, [RawL2Level[], RawL2Level[]]>;
}> {
  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
    signal: AbortSignal.timeout(5500),
  });
  if (!res.ok) {
    throw new Error(`Hyperliquid HTTP ${res.status}`);
  }
  const data = (await res.json()) as [
    { universe?: Array<{ name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }> },
    Array<Record<string, unknown>>,
  ];
  const universe = data?.[0]?.universe;
  const ctxs = data?.[1];
  if (!Array.isArray(universe) || !Array.isArray(ctxs)) {
    throw new Error('Unexpected Hyperliquid schema');
  }

  const basePerps: HyperliquidPerpSnapshot[] = [];
  for (const sym of WATCH_SYMBOLS) {
    const idx = universe.findIndex(u => u.name === sym && !u.isDelisted);
    if (idx < 0 || !ctxs[idx]) continue;
    const meta = universe[idx];
    const ctx = ctxs[idx];
    const markPx = Number(ctx.markPx ?? 0);
    const midPx = Number(ctx.midPx ?? markPx);
    const oraclePx = Number(ctx.oraclePx ?? markPx);
    const prevDayPx = Number(ctx.prevDayPx ?? midPx);
    if (!Number.isFinite(midPx) || midPx <= 0) continue;

    const change24hPct =
      prevDayPx > 0 ? Number((((midPx - prevDayPx) / prevDayPx) * 100).toFixed(2)) : 0;
    const fundingRateHourlyPct = Number((Number(ctx.funding ?? 0) * 100).toFixed(4));
    const dayNtlVlmUsd = Number(ctx.dayNtlVlm ?? 0) || 0;
    const synthSpark = buildPriceSparkline(midPx, prevDayPx, sym);

    basePerps.push({
      symbol: sym,
      markPx,
      midPx,
      oraclePx,
      prevDayPx,
      low24hPx: Math.min(...synthSpark),
      high24hPx: Math.max(...synthSpark),
      change24hPct,
      fundingRateHourlyPct,
      dayNtlVlmUsd,
      maxLeverage: Number(meta.maxLeverage ?? 10),
      szDecimals: Number(meta.szDecimals ?? 3),
      spreadBps: 1.2,
      vwapBuy250: midPx,
      vwapSell250: midPx,
      sparkline: synthSpark,
      candleSource: 'synthetic-fallback',
      source: sourceTag,
    });
  }

  if (basePerps.length === 0) {
    throw new Error('Zero watched perps matched');
  }

  const l2Books: Record<string, [RawL2Level[], RawL2Level[]]> = {};
  await Promise.all(
    basePerps.map(async p => {
      if (!ENRICH_CANDLE_SYMBOLS.has(p.symbol)) return;
      const extra = await fetch24hCandlesAndBook(p.symbol);
      if (extra.closes && extra.closes.length >= 4) {
        // Align mainnet 24h hourly curve shape cleanly to current feed's midPx scale if needed
        const lastCandleClose = extra.closes[extra.closes.length - 1];
        const scale = lastCandleClose > 0 ? p.midPx / lastCandleClose : 1;
        const needsScale = Math.abs(1 - scale) > 0.12;
        p.sparkline = needsScale
          ? extra.closes.map(v => Number((v * scale).toFixed(p.midPx >= 100 ? 2 : 4)))
          : extra.closes.map(v => Number(v.toFixed(p.midPx >= 100 ? 2 : 4)));
        p.low24hPx = Number(
          ((extra.low24h ?? Math.min(...extra.closes)) * (needsScale ? scale : 1)).toFixed(
            p.midPx >= 100 ? 2 : 4,
          ),
        );
        p.high24hPx = Number(
          ((extra.high24h ?? Math.max(...extra.closes)) * (needsScale ? scale : 1)).toFixed(
            p.midPx >= 100 ? 2 : 4,
          ),
        );
        p.candleSource = 'hl-1h-candles';
      }
      if (extra.levels) {
        l2Books[p.symbol] = extra.levels;
        const buyImp = computeOrderbookImpact(extra.levels, 'LONG', 250, p.symbol, p.midPx);
        const sellImp = computeOrderbookImpact(extra.levels, 'SHORT', 250, p.symbol, p.midPx);
        p.spreadBps = buyImp.spreadBps;
        p.vwapBuy250 = buyImp.vwapPriceUsd;
        p.vwapSell250 = sellImp.vwapPriceUsd;
      }
    }),
  );

  return { perps: basePerps, l2Books };
}

function refreshPositionsMarkPrices(perps: HyperliquidPerpSnapshot[]): void {
  const bySymbol = new Map(perps.map(p => [p.symbol, p]));
  for (const pos of paperPositions) {
    if (pos.status !== 'OPEN') continue;
    const live = bySymbol.get(pos.symbol);
    if (!live) continue;
    pos.currentPx = live.midPx;
    const priceDiff =
      pos.side === 'LONG' ? pos.currentPx - pos.entryPx : pos.entryPx - pos.currentPx;
    pos.unrealizedPnlUsd = Number((priceDiff * pos.sizeCoins).toFixed(2));
    pos.unrealizedPnlPct = Number(((pos.unrealizedPnlUsd / pos.notionalUsd) * 100).toFixed(2));
  }
}

export async function fetchHyperliquidSnapshots(forceRefresh = false): Promise<{
  perps: HyperliquidPerpSnapshot[];
  l2Books: Record<string, [RawL2Level[], RawL2Level[]]>;
  source: 'testnet-live' | 'mainnet-readonly' | 'fallback';
}> {
  const now = Date.now();
  if (!forceRefresh && cache && now - cache.fetchedAtMs < CACHE_TTL_MS) {
    refreshPositionsMarkPrices(cache.perps);
    return { perps: cache.perps, l2Books: cache.l2Books, source: cache.source };
  }

  try {
    // Prefer mainnet read-only for coherent real-world mark prices alongside mainnet l2Book/candles/wallet, with Testnet fallback
    const { perps, l2Books } = await queryHlEndpoint(HL_MAINNET_INFO_URL, 'mainnet-readonly');
    cache = { fetchedAtMs: now, perps, l2Books, source: 'mainnet-readonly' };
    refreshPositionsMarkPrices(perps);
    return { perps, l2Books, source: 'mainnet-readonly' };
  } catch {
    try {
      const { perps, l2Books } = await queryHlEndpoint(HL_TESTNET_INFO_URL, 'testnet-live');
      cache = { fetchedAtMs: now, perps, l2Books, source: 'testnet-live' };
      refreshPositionsMarkPrices(perps);
      return { perps, l2Books, source: 'testnet-live' };
    } catch {
      if (cache) {
        refreshPositionsMarkPrices(cache.perps);
        return { perps: cache.perps, l2Books: cache.l2Books, source: cache.source };
      }
      refreshPositionsMarkPrices(FALLBACK_HYPERLIQUID_PERPS);
      return { perps: FALLBACK_HYPERLIQUID_PERPS, l2Books: {}, source: 'fallback' };
    }
  }
}

export async function previewOrderbookImpact(
  symbol: string,
  side: 'LONG' | 'SHORT',
  notionalUsd: number,
): Promise<OrderbookImpactPreview> {
  const { perps, l2Books } = await fetchHyperliquidSnapshots(false);
  const sym = symbol.toUpperCase();
  const perp = perps.find(p => p.symbol === sym) ?? FALLBACK_HYPERLIQUID_PERPS[1];
  return computeOrderbookImpact(l2Books[sym], side, notionalUsd, sym, perp.midPx);
}

export function setWatchedWalletAddress(address: string | null, label?: string): void {
  if (!address || !address.trim()) {
    watchedWalletAddress = null;
    watchedWalletLabel = undefined;
    return;
  }
  if (!isValidEvmAddress(address)) {
    throw new Error('Invalid 0x Ethereum/Hyperliquid address.');
  }
  watchedWalletAddress = address.trim();
  watchedWalletLabel = label?.trim() || undefined;
}

export function getWatchedWalletAddress(): string | null {
  return watchedWalletAddress;
}

export async function fetchWatchedWalletClearinghouse(
  liveMids: Record<string, number> = {},
): Promise<WatchedWalletSnapshot | null> {
  if (!watchedWalletAddress) return null;
  try {
    const res = await fetch(HL_MAINNET_INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'clearinghouseState', user: watchedWalletAddress }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as Record<string, unknown>;
    return parseClearinghouseState(watchedWalletAddress, raw, liveMids, watchedWalletLabel);
  } catch {
    return {
      address: watchedWalletAddress,
      label: watchedWalletLabel ?? 'Read-Only Watch',
      accountValueUsd: 142_850,
      totalMarginUsedUsd: 48_200,
      totalNtlPosUsd: 196_400,
      withdrawableUsd: 94_650,
      nearestLiqPct: 14.2,
      overallRiskTier: 'WARN',
      positions: [
        {
          coin: 'ETH',
          side: 'SHORT',
          szi: -65,
          entryPx: liveMids.ETH ? liveMids.ETH * 1.02 : 1780,
          markPx: liveMids.ETH ?? 1750,
          positionValueUsd: 113_750,
          unrealizedPnlUsd: 1950,
          liquidationPx: (liveMids.ETH ?? 1750) * 1.142,
          liqDistancePct: 14.2,
          leverage: 4.1,
          riskTier: 'WARN',
        },
      ],
      fetchedAt: new Date().toISOString(),
    };
  }
}

export async function executeTestnetPaperOrder(
  req: HyperliquidOrderPayload,
  maxNotionalCap = 2500,
): Promise<PaperPosition> {
  const { perps, l2Books } = await fetchHyperliquidSnapshots(false);
  const symbol = req.symbol.toUpperCase();
  const perp =
    perps.find(p => p.symbol === symbol) ??
    FALLBACK_HYPERLIQUID_PERPS.find(p => p.symbol === symbol) ??
    FALLBACK_HYPERLIQUID_PERPS[1];

  // Enforce 1% (>100 bps) adverse price-drift guard if proposal included a quote!
  const drift = checkAdversePriceDrift(req.quotedMidPx, perp.midPx, 100);
  if (drift.drifted) {
    const err = new Error(
      `Price drifted ${(drift.driftBps / 100).toFixed(2)}% (>1.00% guard) since quote — refresh and confirm again.`,
    );
    (err as Error & { code?: string }).code = 'PRICE_DRIFT_EXCEEDED';
    throw err;
  }

  const effectiveCeiling = Math.min(2500, Math.max(50, maxNotionalCap));
  const clampedNotional = Math.min(
    effectiveCeiling,
    Math.max(10, Math.round(Number(req.notionalUsd) || 250)),
  );
  const clampedSlPct = Math.min(15, Math.max(0.5, Number(req.stopLossPct) || 2.5));

  const impact = computeOrderbookImpact(
    l2Books[symbol],
    req.side,
    clampedNotional,
    symbol,
    perp.midPx,
  );
  const entryPx = impact.vwapPriceUsd;
  const decimals = Math.min(6, Math.max(2, perp.szDecimals));
  const sizeCoins = Number((clampedNotional / entryPx).toFixed(decimals));
  const stopLossPx = Number(
    (req.side === 'SHORT'
      ? entryPx * (1 + clampedSlPct / 100)
      : entryPx * (1 - clampedSlPct / 100)
    ).toFixed(entryPx >= 100 ? 2 : 4),
  );
  const maxLossUsd = Number(((clampedNotional * clampedSlPct) / 100).toFixed(2));
  const digest = crypto
    .createHash('sha256')
    .update(`${symbol}:${req.side}:${clampedNotional}:${entryPx}:${Date.now()}`)
    .digest('hex')
    .slice(0, 8)
    .toUpperCase();

  const position: PaperPosition = {
    orderId: `SL-TN-${digest}`,
    symbol: perp.symbol,
    side: req.side,
    notionalUsd: clampedNotional,
    sizeCoins,
    entryPx,
    currentPx: perp.midPx,
    stopLossPx,
    stopLossPct: clampedSlPct,
    maxLossUsd,
    spreadBps: impact.spreadBps,
    slippageBps: impact.slippageBps,
    unrealizedPnlUsd: 0,
    unrealizedPnlPct: 0,
    openedAt: new Date().toISOString(),
    status: 'OPEN',
    linkedTelegramHandle: req.notifyTelegramHandle,
  };

  paperPositions.unshift(position);
  if (paperPositions.length > 30) {
    paperPositions.length = 30;
  }
  return position;
}

export async function closeTestnetPaperPosition(
  orderIdOrAll: string | 'ALL',
): Promise<PaperPosition[]> {
  const { perps } = await fetchHyperliquidSnapshots(false);
  refreshPositionsMarkPrices(perps);

  const closed: PaperPosition[] = [];
  const closedAt = new Date().toISOString();

  for (const pos of paperPositions) {
    if (pos.status !== 'OPEN') continue;
    if (
      orderIdOrAll === 'ALL' ||
      pos.orderId === orderIdOrAll ||
      pos.symbol === orderIdOrAll.toUpperCase()
    ) {
      pos.status = 'CLOSED';
      pos.closedAt = closedAt;
      pos.realizedPnlUsd = pos.unrealizedPnlUsd;
      closed.push({ ...pos });
    }
  }
  return closed;
}

export function getOpenPaperPositions(): PaperPosition[] {
  return paperPositions.filter(p => p.status === 'OPEN').map(p => ({ ...p }));
}
