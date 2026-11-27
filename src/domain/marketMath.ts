import type {
  LiquidationRiskTier,
  MacroMarketTopic,
  OrderbookImpactPreview,
  WatchedWalletPosition,
  WatchedWalletSnapshot,
} from './types';

export const WALLET_PRESETS: Array<{ label: string; address: string }> = [
  { label: 'HYPE Whale Short', address: '0xdf9ea6ec3b7109935ccb4fb267e15ac1fb077ab1' },
  { label: 'Macro Perp Desk', address: '0xc926ddba8b7617dbc65712f20cf8e1b58b8598d3' },
  { label: '30-Pair Quant', address: '0xf5d81a135f756ca16544e53c20fc20643ec3ad53' },
];

export const NOISE_BLOCKLIST_RE =
  /\b(vs\.?|versus|nba|nfl|nhl|mlb|ufc|mma|boxing|atp|wta|tennis|challenger|yokohama|premier league|champions league|ucl|la liga|serie a|bundesliga|fifa|world cup|dota|counter-strike|cs2|valorant|league of legends|bo3|bo5|map \d|playoffs|esports|affair|divorce|marry|pregnant|oscars|grammys|emmys|box office|gta|celebrity|tweet count|elon musk tweet)\b/i;

export const POSITIVE_DOMAIN_RE =
  /\b(fed|fomc|rate cut|rate hike|interest rate|bps|inflation|cpi|gdp|recession|tariff|treasury|powell|bitcoin|btc|ethereum|eth|solana|sol|hyperliquid|hype|etf|sec|cftc|stablecoin|crypto|defi|token)\b/i;

export function isValidEvmAddress(addr: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(addr.trim());
}

export function shortenAddress(addr: string): string {
  const clean = addr.trim();
  if (clean.length < 12) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

export function classifyMarketDomain(text: string): {
  topic: MacroMarketTopic;
  primarySymbol: 'BTC' | 'ETH' | 'SOL' | 'HYPE';
} {
  if (/\b(eth|ethereum)\b/i.test(text)) {
    return { topic: 'CRYPTO_ETH', primarySymbol: 'ETH' };
  }
  if (/\b(sol|solana)\b/i.test(text)) {
    return { topic: 'CRYPTO_SOL', primarySymbol: 'SOL' };
  }
  if (/\b(btc|bitcoin)\b/i.test(text)) {
    return { topic: 'CRYPTO_BTC', primarySymbol: 'BTC' };
  }
  if (/\b(hype|hyperliquid)\b/i.test(text)) {
    return { topic: 'CRYPTO_BROAD', primarySymbol: 'HYPE' };
  }
  if (/\b(fed|fomc|rate|bps|cpi|inflation|recession|tariff|treasury|powell|gdp)\b/i.test(text)) {
    return { topic: 'MACRO_RATES', primarySymbol: 'ETH' };
  }
  return { topic: 'CRYPTO_BROAD', primarySymbol: 'BTC' };
}

export function formatDeskMarketTitle(
  eventTitle: string,
  groupItemTitle?: string,
  question?: string,
): string {
  const cleanEvent = eventTitle.replace(/\?+$/, '').trim();
  const cleanGroup = (groupItemTitle ?? '').replace(/\?+$/, '').trim();

  const fedMonth = cleanEvent
    .match(/Fed\s+(?:Interest\s+Rate\s+)?Decision\s+in\s+([A-Za-z]+)/i)?.[1]
    ?.slice(0, 3);
  if (fedMonth && cleanGroup) {
    const outcome = cleanGroup
      .replace(/decrease/i, 'Cut')
      .replace(/increase/i, 'Hike')
      .replace(/no change/i, 'Hold');
    return `Fed ${fedMonth}: ${outcome}`.slice(0, 28);
  }

  const assetMatch = cleanEvent.match(
    /\b(Bitcoin|BTC|Ethereum|ETH|Solana|SOL|Hyperliquid|HYPE)\b/i,
  )?.[1];
  const monthMatch = cleanEvent.match(
    /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b/i,
  )?.[1];
  if (assetMatch && cleanGroup) {
    const sym = /bitcoin|btc/i.test(assetMatch)
      ? 'BTC'
      : /ethereum|eth/i.test(assetMatch)
        ? 'ETH'
        : /solana|sol/i.test(assetMatch)
          ? 'SOL'
          : 'HYPE';
    const strike = cleanGroup.replace(/,000\b/g, 'k').replace(/\s+/g, ' ').trim();
    const prefix = monthMatch ? `${sym} ${monthMatch.slice(0, 3)}` : sym;
    return `${prefix}: ${strike}`.slice(0, 28);
  }

  const base =
    cleanGroup && cleanEvent.length <= 18
      ? `${cleanEvent}: ${cleanGroup}`
      : cleanEvent || question || 'Macro Catalyst';

  const compact = base
    .replace(/\?+$/, '')
    .replace(/^Will\s+the\s+/i, '')
    .replace(/^Will\s+there\s+be\s+/i, '')
    .replace(/^What\s+will\s+/i, '')
    .replace(/\binterest rates\b/gi, 'Rates')
    .replace(/\bFederal Reserve\b/gi, 'Fed')
    .replace(/\bBitcoin\b/gi, 'BTC')
    .replace(/\bEthereum\b/gi, 'ETH')
    .replace(/\bSolana\b/gi, 'SOL')
    .replace(/\s+/g, ' ')
    .trim();

  const capitalized = compact.charAt(0).toUpperCase() + compact.slice(1);
  if (capitalized.length <= 28) return capitalized;

  const cut = capitalized.slice(0, 26);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace >= 12 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export interface RawL2Level {
  px: string | number;
  sz: string | number;
  n?: number;
}

/**
 * Walks Hyperliquid `l2Book` levels (`[bids[], asks[]]`) up to `notionalUsd`
 * to compute exact VWAP execution price, bid-ask spread in bps, and slippage in bps.
 */
export function computeOrderbookImpact(
  levels: [RawL2Level[], RawL2Level[]] | undefined | null,
  side: 'LONG' | 'SHORT',
  notionalUsd: number,
  symbol: string,
  fallbackMidPx = 1800,
  estLeverage = 4,
): OrderbookImpactPreview {
  const quotedAtMs = Date.now();
  const bids = Array.isArray(levels?.[0]) ? levels![0] : [];
  const asks = Array.isArray(levels?.[1]) ? levels![1] : [];

  const bestBid = Number(bids[0]?.px ?? 0);
  const bestAsk = Number(asks[0]?.px ?? 0);
  const midPriceUsd =
    bestBid > 0 && bestAsk > 0
      ? (bestBid + bestAsk) / 2
      : bestAsk > 0
        ? bestAsk
        : bestBid > 0
          ? bestBid
          : fallbackMidPx;

  const spreadBps =
    bestBid > 0 && bestAsk > 0 && midPriceUsd > 0
      ? Number((((bestAsk - bestBid) / midPriceUsd) * 10_000).toFixed(2))
      : 1.2;

  const ladder = side === 'LONG' ? asks : bids;
  if (ladder.length === 0 || midPriceUsd <= 0) {
    return {
      symbol,
      side,
      notionalUsd,
      midPriceUsd,
      vwapPriceUsd: midPriceUsd,
      spreadBps,
      slippageBps: 0.8,
      estLiqDistancePct: Number((92 / Math.max(1, estLeverage)).toFixed(1)),
      depthSufficient: true,
      quotedAtMs,
    };
  }

  let remainingUsd = Math.max(1, notionalUsd);
  let filledUsd = 0;
  let filledCoins = 0;

  for (const lvl of ladder) {
    if (remainingUsd <= 0) break;
    const px = Number(lvl.px);
    const sz = Number(lvl.sz);
    if (!Number.isFinite(px) || px <= 0 || !Number.isFinite(sz) || sz <= 0) continue;

    const levelMaxUsd = px * sz;
    const takeUsd = Math.min(remainingUsd, levelMaxUsd);
    filledUsd += takeUsd;
    filledCoins += takeUsd / px;
    remainingUsd -= takeUsd;
  }

  const vwapPriceUsd =
    filledCoins > 0
      ? Number((filledUsd / filledCoins).toFixed(midPriceUsd >= 100 ? 2 : 4))
      : midPriceUsd;
  const slippageBps =
    midPriceUsd > 0
      ? Number(((Math.abs(vwapPriceUsd - midPriceUsd) / midPriceUsd) * 10_000).toFixed(2))
      : 0;

  return {
    symbol,
    side,
    notionalUsd,
    midPriceUsd: Number(midPriceUsd.toFixed(midPriceUsd >= 100 ? 2 : 4)),
    vwapPriceUsd,
    spreadBps,
    slippageBps,
    estLiqDistancePct: Number((92 / Math.max(1, estLeverage)).toFixed(1)),
    depthSufficient: filledUsd >= notionalUsd * 0.999,
    quotedAtMs,
  };
}

/**
 * Enforces 1% (>100 bps) price-drift guard between proposal quote and confirm tap.
 */
export function checkAdversePriceDrift(
  quotedMidPx: number | undefined,
  currentMidPx: number | undefined,
  maxDriftBps = 100,
): { drifted: boolean; driftBps: number } {
  if (!quotedMidPx || quotedMidPx <= 0 || !currentMidPx || currentMidPx <= 0) {
    return { drifted: false, driftBps: 0 };
  }
  const driftBps = Number(((Math.abs(currentMidPx - quotedMidPx) / quotedMidPx) * 10_000).toFixed(2));
  return {
    drifted: driftBps > maxDriftBps,
    driftBps,
  };
}

export function classifyLiquidationRisk(liqDistancePct: number | null): LiquidationRiskTier {
  if (liqDistancePct === null || !Number.isFinite(liqDistancePct)) return 'SAFE';
  if (liqDistancePct < 8) return 'DANGER';
  if (liqDistancePct < 18) return 'WARN';
  return 'SAFE';
}

/**
 * Parses Hyperliquid `clearinghouseState` into a normalized read-only liquidation HUD snapshot.
 */
export function parseClearinghouseState(
  address: string,
  raw: Record<string, unknown>,
  liveMids: Record<string, number> = {},
  label?: string,
): WatchedWalletSnapshot {
  const marginSummary = (raw?.marginSummary ?? raw?.crossMarginSummary ?? {}) as Record<
    string,
    unknown
  >;
  const accountValueUsd = Number(marginSummary.accountValue ?? 0) || 0;
  const totalMarginUsedUsd = Number(marginSummary.totalMarginUsed ?? 0) || 0;
  const totalNtlPosUsd = Number(marginSummary.totalNtlPos ?? 0) || 0;
  const withdrawableUsd = Number(raw?.withdrawable ?? 0) || 0;

  const rawPositions = Array.isArray(raw?.assetPositions) ? raw.assetPositions : [];
  const positions: WatchedWalletPosition[] = [];

  for (const item of rawPositions) {
    const pos = ((item as Record<string, unknown>)?.position ?? item) as Record<string, unknown>;
    const coin = String(pos?.coin ?? '').trim();
    const szi = Number(pos?.szi ?? 0);
    if (!coin || !Number.isFinite(szi) || szi === 0) continue;

    const side: 'LONG' | 'SHORT' = szi > 0 ? 'LONG' : 'SHORT';
    const entryPx = Number(pos?.entryPx ?? 0) || 0;
    const positionValueUsd = Math.abs(Number(pos?.positionValue ?? 0)) || Math.abs(szi * entryPx);
    const markPx =
      liveMids[coin] ??
      (Math.abs(szi) > 0 && positionValueUsd > 0 ? positionValueUsd / Math.abs(szi) : entryPx);
    const unrealizedPnlUsd = Number(pos?.unrealizedPnl ?? 0) || 0;

    const rawLiq = pos?.liquidationPx;
    const parsedLiq = rawLiq === null || rawLiq === undefined ? null : Number(rawLiq);
    const liquidationPx = parsedLiq && Number.isFinite(parsedLiq) && parsedLiq > 0 ? parsedLiq : null;

    const liqDistancePct =
      liquidationPx !== null && markPx > 0
        ? Number(((Math.abs(markPx - liquidationPx) / markPx) * 100).toFixed(2))
        : null;

    const levObj = pos?.leverage as Record<string, unknown> | number | undefined;
    const leverage =
      typeof levObj === 'number'
        ? levObj
        : Number(levObj?.value ?? (accountValueUsd > 0 ? positionValueUsd / accountValueUsd : 1)) || 1;

    positions.push({
      coin,
      side,
      szi,
      entryPx: Number(entryPx.toFixed(entryPx >= 100 ? 2 : 4)),
      markPx: Number(markPx.toFixed(markPx >= 100 ? 2 : 4)),
      positionValueUsd: Number(positionValueUsd.toFixed(2)),
      unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(2)),
      liquidationPx:
        liquidationPx !== null ? Number(liquidationPx.toFixed(liquidationPx >= 100 ? 2 : 4)) : null,
      liqDistancePct,
      leverage: Number(leverage.toFixed(1)),
      riskTier: classifyLiquidationRisk(liqDistancePct),
    });
  }

  positions.sort((a, b) => {
    const aLiq = a.liqDistancePct ?? 9999;
    const bLiq = b.liqDistancePct ?? 9999;
    if (aLiq !== bLiq) return aLiq - bLiq;
    return b.positionValueUsd - a.positionValueUsd;
  });

  const nonNullLiqs = positions
    .map(p => p.liqDistancePct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const nearestLiqPct = nonNullLiqs.length > 0 ? Math.min(...nonNullLiqs) : null;
  const presetMatch = WALLET_PRESETS.find(
    p => p.address.toLowerCase() === address.trim().toLowerCase(),
  );

  return {
    address: address.trim(),
    label: label || presetMatch?.label,
    accountValueUsd: Number(accountValueUsd.toFixed(2)),
    totalMarginUsedUsd: Number(totalMarginUsedUsd.toFixed(2)),
    totalNtlPosUsd: Number(totalNtlPosUsd.toFixed(2)),
    withdrawableUsd: Number(withdrawableUsd.toFixed(2)),
    nearestLiqPct,
    overallRiskTier: classifyLiquidationRisk(nearestLiqPct),
    positions: positions.slice(0, 8),
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Computes 16-bit signed little-endian PCM RMS amplitude on integer scale `0..32768`.
 * Silence / ambient floor is `< 150`.
 */
export function computePcm16Rms(pcmBytes: Uint8Array): number {
  const evenByteLen = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const sampleCount = evenByteLen / 2;
  if (sampleCount <= 0) return 0;

  let sumSq = 0;
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, evenByteLen);
  for (let i = 0; i < evenByteLen; i += 2) {
    const s = view.getInt16(i, true);
    sumSq += s * s;
  }
  return Math.round(Math.sqrt(sumSq / sampleCount));
}
