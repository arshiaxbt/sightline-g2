import {
  classifyMarketDomain,
  formatDeskMarketTitle,
  NOISE_BLOCKLIST_RE,
  POSITIVE_DOMAIN_RE,
} from '../src/domain/marketMath';
import type { MacroMarketTopic, PolymarketSnapshot } from '../src/domain/types';

export { classifyMarketDomain, formatDeskMarketTitle, NOISE_BLOCKLIST_RE, POSITIVE_DOMAIN_RE };

const GAMMA_TAG_FEEDS = [
  'https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=fed&order=volume24hr&ascending=false&limit=12',
  'https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=economy&order=volume24hr&ascending=false&limit=12',
  'https://gamma-api.polymarket.com/events?closed=false&active=true&tag_slug=crypto&order=volume24hr&ascending=false&limit=15',
];

const CLOB_HISTORY_BASE = 'https://clob.polymarket.com/prices-history';
const CACHE_TTL_MS = 25_000;

interface CacheState {
  fetchedAtMs: number;
  markets: PolymarketSnapshot[];
  source: 'live' | 'mixed' | 'fallback';
}

let cache: CacheState | null = null;

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      return [];
    }
  }
  return [];
}

function buildDeterministicSparkline(
  currentCents: number,
  delta24hCents: number,
  seedStr: string,
): number[] {
  const points = 20;
  const startCents = Math.min(99, Math.max(1, currentCents - delta24hCents));
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const series: number[] = [];
  for (let i = 0; i < points; i++) {
    if (i === points - 1) {
      series.push(Number(currentCents.toFixed(1)));
      continue;
    }
    const progress = i / (points - 1);
    hash = Math.imul(hash ^ (hash >>> 15), 2246822519);
    const wave =
      (((hash >>> 0) % 1000) / 1000 - 0.5) * Math.max(2.0, Math.abs(delta24hCents) * 0.35);
    const val = startCents + (currentCents - startCents) * progress + wave * (1 - progress * 0.6);
    series.push(Number(Math.min(99, Math.max(1, val)).toFixed(1)));
  }
  return series;
}

export const FALLBACK_POLYMARKET_MARKETS: PolymarketSnapshot[] = [
  {
    id: 'pm-fallback-fed',
    slug: 'fed-interest-rate-decision-next-fomc',
    question: 'Fed holds interest rates steady at upcoming FOMC meeting?',
    shortTitle: 'Fed Dec: Hold',
    topic: 'MACRO_RATES',
    primarySymbol: 'ETH',
    outcomes: ['Yes', 'No'],
    yesPriceCents: 74.0,
    noPriceCents: 26.0,
    delta24hCents: 8.5,
    low24hCents: 65.5,
    high24hCents: 74.2,
    volume24hUsd: 4_820_000,
    sparkline: [65.5, 66.0, 65.8, 67.2, 68.1, 67.9, 69.4, 70.2, 71.0, 70.6, 72.1, 72.8, 73.2, 73.6, 73.9, 74.0],
    historySource: 'synthetic-fallback',
    source: 'fallback',
    url: 'https://polymarket.com',
  },
  {
    id: 'pm-fallback-btc-strike',
    slug: 'bitcoin-reclaims-macro-range-high',
    question: 'Bitcoin trades above $75,000 before quarter close?',
    shortTitle: 'BTC Q4: $75k',
    topic: 'CRYPTO_BTC',
    primarySymbol: 'BTC',
    outcomes: ['Yes', 'No'],
    yesPriceCents: 46.5,
    noPriceCents: 53.5,
    delta24hCents: 6.2,
    low24hCents: 40.3,
    high24hCents: 46.8,
    volume24hUsd: 3_640_000,
    sparkline: [40.3, 40.8, 41.2, 41.0, 42.1, 42.8, 42.4, 43.5, 44.1, 44.6, 44.2, 45.0, 45.7, 46.1, 46.3, 46.5],
    historySource: 'synthetic-fallback',
    source: 'fallback',
    url: 'https://polymarket.com',
  },
  {
    id: 'pm-fallback-eth-etf',
    slug: 'eth-staking-etf-approval-window',
    question: 'US ETH staking ETF net inflow exceeds $1B this month?',
    shortTitle: 'ETH ETF Inflow >$1B',
    topic: 'CRYPTO_ETH',
    primarySymbol: 'ETH',
    outcomes: ['Yes', 'No'],
    yesPriceCents: 58.0,
    noPriceCents: 42.0,
    delta24hCents: -4.5,
    low24hCents: 57.8,
    high24hCents: 62.6,
    volume24hUsd: 2_190_000,
    sparkline: [62.5, 62.1, 61.8, 62.0, 61.2, 60.4, 60.9, 59.8, 59.2, 58.9, 59.4, 58.6, 58.3, 58.1, 57.9, 58.0],
    historySource: 'synthetic-fallback',
    source: 'fallback',
    url: 'https://polymarket.com',
  },
  {
    id: 'pm-fallback-sol-etf',
    slug: 'solana-spot-etf-approval-window',
    question: 'Solana spot ETF approved by SEC before year end?',
    shortTitle: 'SOL Spot ETF Approval',
    topic: 'CRYPTO_SOL',
    primarySymbol: 'SOL',
    outcomes: ['Yes', 'No'],
    yesPriceCents: 63.0,
    noPriceCents: 37.0,
    delta24hCents: 5.4,
    low24hCents: 57.6,
    high24hCents: 63.2,
    volume24hUsd: 1_940_000,
    sparkline: [57.6, 58.0, 58.4, 58.1, 59.0, 59.8, 60.1, 60.5, 61.2, 60.9, 61.7, 62.1, 62.4, 62.7, 62.9, 63.0],
    historySource: 'synthetic-fallback',
    source: 'fallback',
    url: 'https://polymarket.com',
  },
];

interface RawGammaSubMarket {
  id?: string | number;
  question?: string;
  groupItemTitle?: string;
  slug?: string;
  active?: boolean;
  closed?: boolean;
  outcomes?: unknown;
  outcomePrices?: unknown;
  clobTokenIds?: unknown;
  volume24hr?: unknown;
  volume?: unknown;
  oneDayPriceChange?: unknown;
  oneHourPriceChange?: unknown;
}

interface RawGammaEvent {
  id?: string | number;
  slug?: string;
  title?: string;
  volume24hr?: unknown;
  markets?: RawGammaSubMarket[];
}

async function enrichWithRealClob24hHistory(snap: PolymarketSnapshot): Promise<PolymarketSnapshot> {
  if (!snap.clobTokenId) return snap;
  try {
    const url = `${CLOB_HISTORY_BASE}?market=${encodeURIComponent(snap.clobTokenId)}&interval=1d&fidelity=60`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return snap;
    const data = (await res.json()) as { history?: Array<{ t?: number; p?: number }> };
    const pts = (data?.history ?? [])
      .map(h => Number(h.p))
      .filter(p => Number.isFinite(p) && p >= 0 && p <= 1)
      .map(p => Number((p * 100).toFixed(1)));

    if (pts.length < 4) return snap;

    const first = pts[0];
    const last = pts[pts.length - 1];
    const low24hCents = Number(Math.min(...pts).toFixed(1));
    const high24hCents = Number(Math.max(...pts).toFixed(1));
    const delta24hCents = Number((last - first).toFixed(1));

    return {
      ...snap,
      yesPriceCents: last,
      noPriceCents: Number(Math.max(0, 100 - last).toFixed(1)),
      delta24hCents,
      low24hCents,
      high24hCents,
      sparkline: pts.slice(-24),
      historySource: 'clob-24h',
    };
  } catch {
    return snap;
  }
}

export async function fetchPolymarketSnapshots(forceRefresh = false): Promise<{
  markets: PolymarketSnapshot[];
  source: 'live' | 'mixed' | 'fallback';
}> {
  const now = Date.now();
  if (!forceRefresh && cache && now - cache.fetchedAtMs < CACHE_TTL_MS) {
    return { markets: cache.markets, source: cache.source };
  }

  try {
    const settled = await Promise.allSettled(
      GAMMA_TAG_FEEDS.map(url =>
        fetch(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5500),
        }).then(async r => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return (await r.json()) as RawGammaEvent[];
        }),
      ),
    );

    const rawEvents: RawGammaEvent[] = [];
    for (const res of settled) {
      if (res.status === 'fulfilled' && Array.isArray(res.value)) {
        rawEvents.push(...res.value);
      }
    }

    if (rawEvents.length === 0) {
      throw new Error('All Gamma tag feeds unavailable');
    }

    const seenEventIds = new Set<string>();
    const liveCandidates: PolymarketSnapshot[] = [];

    for (const ev of rawEvents) {
      const eventId = String(ev.id ?? ev.slug ?? '');
      const eventTitle = String(ev.title ?? '').trim();
      const eventSlug = String(ev.slug ?? '').trim();
      if (!eventId || !eventTitle || !eventSlug || seenEventIds.has(eventId)) continue;
      if (NOISE_BLOCKLIST_RE.test(eventTitle)) continue;

      seenEventIds.add(eventId);
      const subMarkets = Array.isArray(ev.markets) ? ev.markets : [];

      const validSubs: Array<{ snap: PolymarketSnapshot; contestedPrime: boolean }> = [];
      for (const m of subMarkets) {
        if (m.closed === true || m.active === false) continue;
        const question = String(m.question ?? eventTitle).trim();
        const groupTitle = String(m.groupItemTitle ?? '').trim();
        const combinedText = `${eventTitle} ${groupTitle} ${question}`;

        if (NOISE_BLOCKLIST_RE.test(combinedText)) continue;
        if (!POSITIVE_DOMAIN_RE.test(combinedText)) continue;

        const outcomesRaw = parseJsonStringArray(m.outcomes);
        const pricesRaw = parseJsonStringArray(m.outcomePrices).map(Number);
        if (pricesRaw.length < 2 || !Number.isFinite(pricesRaw[0])) continue;

        const yesProb = pricesRaw[0];
        const noProb = Number.isFinite(pricesRaw[1]) ? pricesRaw[1] : Math.max(0, 1 - yesProb);
        const yesPriceCents = Number((yesProb * 100).toFixed(1));
        const noPriceCents = Number((noProb * 100).toFixed(1));
        if (yesPriceCents < 2 || yesPriceCents > 98) continue;

        const tokenIds = parseJsonStringArray(m.clobTokenIds);
        const clobTokenId = tokenIds[0]?.trim() || undefined;
        const volume24hUsd = Number(m.volume24hr ?? ev.volume24hr ?? m.volume ?? 0) || 0;
        const rawDelta = Number(m.oneDayPriceChange ?? m.oneHourPriceChange ?? 0);
        const delta24hCents = Number.isFinite(rawDelta) ? Number((rawDelta * 100).toFixed(1)) : 0;
        const { topic, primarySymbol } = classifyMarketDomain(combinedText);
        const shortTitle = formatDeskMarketTitle(eventTitle, groupTitle, question);
        const mktId = String(m.id ?? `${eventSlug}-${groupTitle || 'main'}`);
        const fallbackSpark = buildDeterministicSparkline(yesPriceCents, delta24hCents, mktId);

        validSubs.push({
          contestedPrime: yesPriceCents >= 5 && yesPriceCents <= 95,
          snap: {
            id: mktId,
            slug: eventSlug,
            question,
            shortTitle,
            topic,
            primarySymbol,
            clobTokenId,
            outcomes: [outcomesRaw[0] || 'Yes', outcomesRaw[1] || 'No'],
            yesPriceCents,
            noPriceCents,
            delta24hCents,
            low24hCents: Math.min(...fallbackSpark),
            high24hCents: Math.max(...fallbackSpark),
            volume24hUsd,
            sparkline: fallbackSpark,
            historySource: 'synthetic-fallback',
            source: 'live',
            url: `https://polymarket.com/event/${encodeURIComponent(eventSlug)}`,
          },
        });
      }

      validSubs.sort((a, b) => {
        if (a.contestedPrime !== b.contestedPrime) return a.contestedPrime ? -1 : 1;
        return b.snap.volume24hUsd - a.snap.volume24hUsd;
      });

      for (const picked of validSubs.slice(0, 2)) {
        liveCandidates.push(picked.snap);
      }
    }

    liveCandidates.sort((a, b) => b.volume24hUsd - a.volume24hUsd);

    const diverse: PolymarketSnapshot[] = [];
    const topicCounts = new Map<MacroMarketTopic, number>();
    for (const cand of liveCandidates) {
      if (diverse.length >= 6) break;
      const count = topicCounts.get(cand.topic) ?? 0;
      if (count >= 2 && liveCandidates.length > 6) continue;
      diverse.push(cand);
      topicCounts.set(cand.topic, count + 1);
    }
    for (const cand of liveCandidates) {
      if (diverse.length >= 6) break;
      if (!diverse.some(d => d.id === cand.id)) {
        diverse.push(cand);
      }
    }

    if (diverse.length === 0) {
      throw new Error('Zero qualifying macro/crypto markets after domain filter');
    }

    // Enrich top selected markets in parallel with real 24h hourly CLOB prices-history!
    const enriched = await Promise.all(diverse.map(s => enrichWithRealClob24hHistory(s)));

    let source: 'live' | 'mixed' | 'fallback' = 'live';
    if (enriched.length < 4) {
      for (const fb of FALLBACK_POLYMARKET_MARKETS) {
        if (enriched.length >= 4) break;
        if (!enriched.some(d => d.topic === fb.topic)) {
          enriched.push(fb);
          source = 'mixed';
        }
      }
    }

    cache = { fetchedAtMs: now, markets: enriched, source };
    return { markets: enriched, source };
  } catch {
    if (cache && cache.markets.length > 0) {
      return { markets: cache.markets, source: cache.source };
    }
    return { markets: FALLBACK_POLYMARKET_MARKETS, source: 'fallback' };
  }
}
