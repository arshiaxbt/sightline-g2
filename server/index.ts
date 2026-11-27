import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { formatUsdCompact } from '../src/domain/intentParser';
import {
  computeOrderbookImpact,
  shortenAddress,
  type RawL2Level,
} from '../src/domain/marketMath';
import type {
  ExecuteActionReceipt,
  ExecuteActionRequest,
  HyperliquidPerpSnapshot,
  PaperPosition,
  PolymarketSnapshot,
  PriceAlertRule,
  PulseCard,
  QuickActionProposal,
  SignalsBundleResponse,
  TelegramVipMessage,
  UserGuardrails,
  WatchedWalletSnapshot,
} from '../src/domain/types';
import {
  closeTestnetPaperPosition,
  executeTestnetPaperOrder,
  fetchHyperliquidSnapshots,
  fetchWatchedWalletClearinghouse,
  getOpenPaperPositions,
  previewOrderbookImpact,
  setWatchedWalletAddress,
} from './hyperliquid';
import { fetchPolymarketSnapshots } from './polymarket';
import { processVoiceInput } from './stt';
import {
  connectTelegramBotToken,
  getPairingStatus,
  getTelegramVipMessages,
  injectSandboxVipAlert,
  rotatePairingCode,
  sendTelegramOutboxMessage,
} from './telegram';

const DEFAULT_VIP_SENDERS = ['@MacroDesk', '@HyperliquidWhale', '@DevOpsOnCall', '@DeskRisk'];

const userGuardrails: UserGuardrails = {
  defaultNotionalUsd: 250,
  maxNotionalUsd: 500,
  defaultStopLossPct: 2.5,
  undoWindowSec: 5,
  privacyMaskPublic: false,
  allowedSenders: [...DEFAULT_VIP_SENDERS],
  paperOnlyLocked: true,
};

const alertsStore: PriceAlertRule[] = [];
const auditReceipts: ExecuteActionReceipt[] = [];

function formatRelativeAge(isoTime: string): string {
  const diffSec = Math.max(1, Math.floor((Date.now() - Date.parse(isoTime)) / 1000));
  if (!Number.isFinite(diffSec) || diffSec < 60) return `${Math.max(1, diffSec || 5)}s`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  return `${Math.floor(diffSec / 3600)}h`;
}

function selectMatchingPolymarket(
  msg: TelegramVipMessage,
  polymarket: PolymarketSnapshot[],
  usedIds: Set<string>,
): PolymarketSnapshot | undefined {
  if (polymarket.length === 0) return undefined;

  const query = (msg.linkedMarketQuery ?? '').toLowerCase();
  const sym = (msg.linkedPerpSymbol ?? '').toUpperCase();
  const textLower = msg.text.toLowerCase();

  let best: PolymarketSnapshot | undefined;
  let bestScore = -1;

  for (const pm of polymarket) {
    let score = 0;
    const hay = `${pm.shortTitle} ${pm.question} ${pm.slug}`.toLowerCase();

    if (query && hay.includes(query)) score += 6;
    if (sym && pm.primarySymbol === sym) score += 4;
    if (
      (msg.senderHandle === '@MacroDesk' || /\b(fed|fomc|rate|cpi|macro)\b/.test(textLower)) &&
      pm.topic === 'MACRO_RATES'
    ) {
      score += 5;
    }
    if (!usedIds.has(pm.id)) score += 2;

    if (score > bestScore) {
      bestScore = score;
      best = pm;
    }
  }

  if (best) usedIds.add(best.id);
  return best ?? polymarket[0];
}

export function buildQuickActionsForCard(params: {
  chatId: string;
  handle: string;
  messageId?: string;
  perp: HyperliquidPerpSnapshot;
  pm: PolymarketSnapshot;
  guardrails: UserGuardrails;
  l2Book?: [RawL2Level[], RawL2Level[]];
  openPosition?: PaperPosition;
  preferredSide?: 'LONG' | 'SHORT';
}): QuickActionProposal[] {
  const { chatId, handle, messageId, perp, pm, guardrails, l2Book, openPosition } = params;
  const hedgeUsd = Math.min(guardrails.maxNotionalUsd, guardrails.defaultNotionalUsd);
  const slPct = guardrails.defaultStopLossPct;
  const maxLoss = Number(((hedgeUsd * slPct) / 100).toFixed(2));
  const side: 'LONG' | 'SHORT' = params.preferredSide ?? 'SHORT';
  const sideTitle = side === 'SHORT' ? 'Short' : 'Long';
  const quotedAtMs = Date.now();

  const ob = computeOrderbookImpact(l2Book, side, hedgeUsd, perp.symbol, perp.midPx);
  const entryPx = ob.vwapPriceUsd;
  const slPrice = side === 'SHORT' ? entryPx * (1 + slPct / 100) : entryPx * (1 - slPct / 100);
  const alertTargetCents = Math.min(96, Math.max(15, Math.round(pm.yesPriceCents + 8)));

  const orderOrCloseAction: QuickActionProposal = openPosition
    ? {
        id: `qa-close-${openPosition.orderId}`,
        kind: 'CLOSE_POSITION',
        shortG2Label: `Close ${openPosition.side === 'SHORT' ? 'Short' : 'Long'} $${openPosition.notionalUsd} ${openPosition.symbol} (${openPosition.unrealizedPnlUsd >= 0 ? '+' : ''}$${openPosition.unrealizedPnlUsd.toFixed(2)})`,
        confirmTitle: 'Confirm Position Close',
        actionSummary: `Flatten ${openPosition.side} $${openPosition.notionalUsd} ${openPosition.symbol}-PERP @ ${formatUsdCompact(perp.midPx)}`,
        safetyLine: `Live uPnL ${openPosition.unrealizedPnlUsd >= 0 ? '+' : ''}$${openPosition.unrealizedPnlUsd.toFixed(2)}  ·  Paper Only`,
        notifyLine: `Receipt -> ${handle}  ·  $0 real funds`,
        quotedAtMs,
        payload: {
          kind: 'CLOSE_POSITION',
          orderId: openPosition.orderId,
          notifyTelegramChatId: chatId,
          notifyTelegramHandle: handle,
        },
      }
    : {
        id: `qa-hedge-${perp.symbol}`,
        kind: 'HL_TESTNET_ORDER',
        shortG2Label: `${sideTitle} $${hedgeUsd} ${perp.symbol}-PERP  ·  SL ${slPct}%`,
        confirmTitle: 'Confirm Testnet Hedge',
        actionSummary: `${sideTitle} $${hedgeUsd} ${perp.symbol}-PERP @ ${formatUsdCompact(entryPx)}`,
        vwapLine: `VWAP ${formatUsdCompact(ob.vwapPriceUsd)}  ·  ${ob.slippageBps.toFixed(1)} bps  ·  Liq ~${ob.estLiqDistancePct}%`,
        safetyLine: `Max risk $${maxLoss.toFixed(2)}  ·  SL ${formatUsdCompact(slPrice)}  ·  Paper Only`,
        notifyLine: `Receipt -> ${handle}  ·  $0 real funds`,
        quotedAtMs,
        quotedMidPx: ob.midPriceUsd,
        orderbookPreview: ob,
        payload: {
          kind: 'HL_TESTNET_ORDER',
          symbol: perp.symbol,
          side,
          notionalUsd: hedgeUsd,
          stopLossPct: slPct,
          quotedMidPx: ob.midPriceUsd,
          quotedAtMs,
          notifyTelegramChatId: chatId,
          notifyTelegramHandle: handle,
          sourceMessageId: messageId,
        },
      };

  return [
    orderOrCloseAction,
    {
      id: `qa-reply-${perp.symbol}`,
      kind: 'TELEGRAM_REPLY',
      shortG2Label: `Reply ${handle}  ·  "On it — ${sideTitle.toLowerCase()}ing $${hedgeUsd} ${perp.symbol}"`,
      confirmTitle: 'Confirm Telegram Reply',
      actionSummary: `Send to ${handle}: On it — ${sideTitle.toLowerCase()}ing $${hedgeUsd} ${perp.symbol} on Testnet`,
      safetyLine: 'Verified VIP thread  ·  No order attached',
      notifyLine: `Channel ${handle}  ·  $0 real funds`,
      quotedAtMs,
      payload: {
        kind: 'TELEGRAM_REPLY',
        chatId,
        recipientHandle: handle,
        replyText: `On it — ${sideTitle.toLowerCase()}ing $${hedgeUsd} ${perp.symbol} on Sightline Testnet (${formatUsdCompact(entryPx)}).`,
        sourceMessageId: messageId,
      },
    },
    {
      id: `qa-alert-${pm.slug.slice(0, 14)}`,
      kind: 'PRICE_ALERT',
      shortG2Label: `Alert  ·  ${pm.shortTitle} >= ${alertTargetCents}¢`,
      confirmTitle: 'Confirm Odds Alert',
      actionSummary: `Watch ${pm.shortTitle} >= ${alertTargetCents}¢`,
      safetyLine: 'Read-only watch rule  ·  Zero capital committed',
      notifyLine: `Alert -> G2 Lens + ${handle}`,
      quotedAtMs,
      payload: {
        kind: 'PRICE_ALERT',
        targetType: 'POLYMARKET',
        symbolOrSlug: pm.slug,
        label: pm.shortTitle,
        threshold: alertTargetCents,
        direction: 'ABOVE',
        notifyTelegramChatId: chatId,
        notifyTelegramHandle: handle,
      },
    },
    {
      id: 'qa-voice-open',
      kind: 'VOICE_TRIGGER',
      shortG2Label: 'Voice  ·  Speak custom trade, reply, or alert',
      confirmTitle: 'Voice Capture',
      actionSummary: 'Open G2 microphone for spoken intent',
      safetyLine: '2-step confirmation enforced after voice parse',
      notifyLine: 'Spoken intent -> Safety Confirm',
    },
  ];
}

export function composePulseCards(
  telegramMessages: TelegramVipMessage[],
  polymarket: PolymarketSnapshot[],
  hyperliquid: HyperliquidPerpSnapshot[],
  openPositions: PaperPosition[] = [],
  guardrails: UserGuardrails = userGuardrails,
  l2Books: Record<string, [RawL2Level[], RawL2Level[]]> = {},
  watchedWallet: WatchedWalletSnapshot | null = null,
): PulseCard[] {
  const cards: PulseCard[] = [];
  const defaultPm = polymarket[0];
  const defaultPerp = hyperliquid.find(p => p.symbol === 'ETH') ?? hyperliquid[0];
  const usedPmIds = new Set<string>();

  // 0. Prepend Live Read-Only Hyperliquid Wallet Liquidation HUD Card when watching a 0x... wallet!
  if (watchedWallet) {
    const topPos = watchedWallet.positions[0];
    const focusSym = topPos?.coin ?? 'ETH';
    const perp = hyperliquid.find(p => p.symbol === focusSym) ?? defaultPerp;
    const pm =
      polymarket.find(m => m.primarySymbol === focusSym) ?? defaultPm;
    const hedgeSide: 'LONG' | 'SHORT' = topPos?.side === 'LONG' ? 'SHORT' : 'LONG';
    const liqStr =
      watchedWallet.nearestLiqPct !== null
        ? `LIQ ${watchedWallet.nearestLiqPct.toFixed(0)}%`
        : 'SAFE';
    const tierBadge = watchedWallet.overallRiskTier;

    cards.push({
      id: `card-wallet-${watchedWallet.address.slice(0, 10)}`,
      category: 'wallet',
      priority: tierBadge === 'DANGER' ? 'URGENT' : 'HIGH',
      headlineTag: watchedWallet.label || shortenAddress(watchedWallet.address),
      ageLabel: tierBadge,
      primaryQuote: topPos
        ? `Watch ${shortenAddress(watchedWallet.address)}: ${topPos.side} ${topPos.coin} (${topPos.leverage}x) — nearest liquidation ${watchedWallet.nearestLiqPct !== null ? `${watchedWallet.nearestLiqPct.toFixed(1)}%` : 'unleveraged'}.`
        : `Watch ${shortenAddress(watchedWallet.address)}: No open leveraged perp positions at risk.`,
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
        addressShort: shortenAddress(watchedWallet.address),
        label: watchedWallet.label,
        accountValueUsd: watchedWallet.accountValueUsd,
        marginUsedUsd: watchedWallet.totalMarginUsedUsd,
        topCoin: topPos?.coin ?? perp.symbol,
        topSide: topPos?.side ?? 'LONG',
        topPnlUsd: topPos?.unrealizedPnlUsd ?? 0,
        nearestLiqPct: watchedWallet.nearestLiqPct,
        riskTier: tierBadge,
      },
      sparklineSeries: perp.sparkline,
      sparklineLabel: liqStr,
      sparklineDeltaLabel: tierBadge,
      sparklineLowLabel: `L ${formatUsdCompact(perp.low24hPx)}`,
      sparklineHighLabel: `H ${formatUsdCompact(perp.high24hPx)}`,
      gaugeRatio:
        watchedWallet.nearestLiqPct !== null
          ? Math.min(1, Math.max(0.08, 1 - watchedWallet.nearestLiqPct / 40))
          : 0.25,
      telegramChatId: 'sandbox-macro',
      telegramHandle: '@MacroDesk',
      quickActions: buildQuickActionsForCard({
        chatId: 'sandbox-macro',
        handle: '@MacroDesk',
        perp,
        pm,
        guardrails,
        l2Book: l2Books[perp.symbol],
        preferredSide: hedgeSide,
      }),
    });
  }

  const allowedSet = new Set(guardrails.allowedSenders.map(s => s.toLowerCase()));
  const filteredMessages = telegramMessages.filter(m => {
    const knownDefault = DEFAULT_VIP_SENDERS.some(
      d => d.toLowerCase() === m.senderHandle.toLowerCase(),
    );
    if (!knownDefault) return true;
    return allowedSet.has(m.senderHandle.toLowerCase());
  });
  const activeMessages = filteredMessages.length > 0 ? filteredMessages : telegramMessages;

  for (let i = 0; i < Math.min(3, activeMessages.length); i++) {
    const msg = activeMessages[i];
    const perp =
      hyperliquid.find(p => p.symbol === msg.linkedPerpSymbol) ??
      hyperliquid[i % hyperliquid.length] ??
      defaultPerp;
    const pm = selectMatchingPolymarket(msg, polymarket, usedPmIds) ?? defaultPm;
    const openPos = openPositions.find(p => p.symbol === perp.symbol && p.status === 'OPEN');

    const category: PulseCard['category'] = i === 0 ? 'catalyst' : 'telegram';
    const deltaSign = perp.change24hPct >= 0 ? '+' : '';
    const preferredSide: 'LONG' | 'SHORT' = /\b(long|buy|sweep|inflow)\b/i.test(msg.text)
      ? 'LONG'
      : 'SHORT';
    const usePmSpark = i % 2 === 0 && Boolean(pm);

    cards.push({
      id: `card-${msg.messageId}`,
      category,
      priority: msg.priority,
      headlineTag: msg.senderHandle,
      ageLabel: formatRelativeAge(msg.timestamp),
      primaryQuote: msg.text,
      pmSummary: pm
        ? {
            label: pm.shortTitle,
            yesCents: pm.yesPriceCents,
            deltaCents: pm.delta24hCents,
            low24hCents: pm.low24hCents,
            high24hCents: pm.high24hCents,
            slug: pm.slug,
            source: pm.source,
          }
        : undefined,
      hlSummary: perp
        ? {
            symbol: perp.symbol,
            priceUsd: perp.midPx,
            low24hPx: perp.low24hPx,
            high24hPx: perp.high24hPx,
            spreadBps: perp.spreadBps,
            change24hPct: perp.change24hPct,
            fundingHourlyPct: perp.fundingRateHourlyPct,
          }
        : undefined,
      openPositionSummary: openPos
        ? {
            orderId: openPos.orderId,
            side: openPos.side,
            notionalUsd: openPos.notionalUsd,
            unrealizedPnlUsd: openPos.unrealizedPnlUsd,
          }
        : undefined,
      sparklineSeries: usePmSpark ? pm.sparkline : perp.sparkline,
      sparklineLabel: usePmSpark
        ? `YES ${pm.yesPriceCents.toFixed(0)}¢`
        : formatUsdCompact(perp.midPx),
      sparklineDeltaLabel: usePmSpark
        ? `${pm.delta24hCents >= 0 ? '+' : ''}${pm.delta24hCents.toFixed(1)}¢`
        : `${deltaSign}${perp.change24hPct.toFixed(1)}%`,
      sparklineLowLabel: usePmSpark
        ? `L ${pm.low24hCents.toFixed(0)}¢`
        : `L ${formatUsdCompact(perp.low24hPx)}`,
      sparklineHighLabel: usePmSpark
        ? `H ${pm.high24hCents.toFixed(0)}¢`
        : `H ${formatUsdCompact(perp.high24hPx)}`,
      gaugeRatio: usePmSpark
        ? Math.min(1, Math.max(0.05, pm.yesPriceCents / 100))
        : Math.min(1, Math.max(0.1, 0.5 + perp.change24hPct / 20)),
      telegramChatId: msg.chatId,
      telegramHandle: msg.senderHandle,
      telegramMessageId: msg.messageId,
      quickActions: buildQuickActionsForCard({
        chatId: msg.chatId,
        handle: msg.senderHandle,
        messageId: msg.messageId,
        perp,
        pm,
        guardrails,
        l2Book: l2Books[perp.symbol],
        openPosition: openPos,
        preferredSide,
      }),
    });
  }

  for (let i = 0; i < Math.min(3, polymarket.length); i++) {
    const pm = polymarket[i];
    const perp =
      hyperliquid.find(p => p.symbol === pm.primarySymbol) ??
      hyperliquid[i % hyperliquid.length] ??
      defaultPerp;
    const openPos = openPositions.find(p => p.symbol === perp.symbol && p.status === 'OPEN');
    const volMillions = (pm.volume24hUsd / 1_000_000).toFixed(1);

    cards.push({
      id: `card-mkt-${pm.id}`,
      category: 'market',
      priority: 'HIGH',
      headlineTag: 'Polymarket',
      ageLabel: `$${volMillions}M vol`,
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
      telegramChatId: 'sandbox-macro',
      telegramHandle: '@MacroDesk',
      quickActions: buildQuickActionsForCard({
        chatId: 'sandbox-macro',
        handle: '@MacroDesk',
        perp,
        pm,
        guardrails,
        l2Book: l2Books[perp.symbol],
        openPosition: openPos,
        preferredSide: 'LONG',
      }),
    });
  }

  return cards;
}

export async function buildSignalsBundle(forceRefresh = false): Promise<SignalsBundleResponse> {
  const [pmRes, hlRes, tgMessages] = await Promise.all([
    fetchPolymarketSnapshots(forceRefresh),
    fetchHyperliquidSnapshots(forceRefresh),
    getTelegramVipMessages(),
  ]);

  const liveMids = Object.fromEntries(hlRes.perps.map(p => [p.symbol, p.midPx]));
  const watchedWallet = await fetchWatchedWalletClearinghouse(liveMids);
  const openPositions = getOpenPaperPositions();
  const pairing = getPairingStatus();
  const cards = composePulseCards(
    tgMessages,
    pmRes.markets,
    hlRes.perps,
    openPositions,
    userGuardrails,
    hlRes.l2Books,
    watchedWallet,
  );

  return {
    fetchedAt: new Date().toISOString(),
    transportMode: 'express-proxy',
    feedsStatus: {
      polymarket: pmRes.source,
      hyperliquid: hlRes.source,
      telegram: pairing.mode,
    },
    guardrails: {
      ...userGuardrails,
      allowedSenders: [...userGuardrails.allowedSenders],
    },
    watchedWallet,
    cards,
    polymarket: pmRes.markets,
    hyperliquid: hlRes.perps,
    positions: openPositions,
    alerts: [...alertsStore],
    telegramMessages: tgMessages,
    auditLog: [...auditReceipts],
    pairing,
  };
}

const rateBuckets = new Map<string, { count: number; windowStart: number }>();
function enforceRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || '127.0.0.1';
  const now = Date.now();
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets) {
      if (now - v.windowStart > 60_000) rateBuckets.delete(k);
    }
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.windowStart > 60_000) {
    rateBuckets.set(ip, { count: 1, windowStart: now });
    next();
    return;
  }
  bucket.count += 1;
  if (bucket.count > 120) {
    res.status(429).json({ ok: false, error: 'Rate limit exceeded. Try again in a minute.' });
    return;
  }
  next();
}

export function createPulseServer() {
  const app = express();

  app.disable('x-powered-by');
  app.use(
    cors({
      origin: [
        'http://127.0.0.1:4101',
        'http://localhost:4101',
        'http://127.0.0.1:4102',
        'http://localhost:4102',
        'http://127.0.0.1:5173',
        'http://localhost:5173',
      ],
      methods: ['GET', 'POST'],
    }),
  );
  app.use(express.json({ limit: '768kb' }));

  app.use((_, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'sightline-g2-api',
      version: '2.0.0',
      safetyMode: 'HYPERLIQUID_TESTNET_PAPER_ONLY',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/signals', async (req, res) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
      const bundle = await buildSignalsBundle(refresh);
      res.json(bundle);
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to assemble signals bundle.' });
    }
  });

  app.get('/api/orderbook', async (req, res) => {
    try {
      const symbol = String(req.query.symbol ?? 'ETH').toUpperCase();
      const side = req.query.side === 'LONG' ? 'LONG' : 'SHORT';
      const notional = Math.min(2500, Math.max(10, Number(req.query.notionalUsd) || 250));
      const preview = await previewOrderbookImpact(symbol, side, notional);
      res.json({ ok: true, preview });
    } catch {
      res.status(400).json({ ok: false, error: 'Failed to compute orderbook impact.' });
    }
  });

  app.post('/api/wallet', enforceRateLimit, async (req, res) => {
    try {
      const rawAddress = typeof req.body?.address === 'string' ? req.body.address.trim() : '';
      const label = typeof req.body?.label === 'string' ? req.body.label.trim() : undefined;
      setWatchedWalletAddress(rawAddress || null, label);
      const bundle = await buildSignalsBundle(false);
      res.json({ ok: true, watchedWallet: bundle.watchedWallet, bundle });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Invalid wallet address.',
      });
    }
  });

  app.get('/api/guardrails', (_req, res) => {
    res.json({
      ok: true,
      guardrails: { ...userGuardrails, allowedSenders: [...userGuardrails.allowedSenders] },
    });
  });

  app.post('/api/guardrails', enforceRateLimit, async (req, res) => {
    const rawMax = req.body?.maxNotionalUsd;
    const rawDef = req.body?.defaultNotionalUsd;
    const rawSl = req.body?.defaultStopLossPct;
    const rawUndo = req.body?.undoWindowSec;
    const rawPriv = req.body?.privacyMaskPublic;
    const rawSenders = req.body?.allowedSenders;

    if (rawMax !== undefined) {
      const val = Number(rawMax);
      if (!Number.isFinite(val) || val < 50 || val > 2500) {
        res.status(400).json({ ok: false, error: 'maxNotionalUsd must be between 50 and 2500.' });
        return;
      }
      userGuardrails.maxNotionalUsd = Math.round(val);
    }

    if (rawDef !== undefined) {
      const val = Number(rawDef);
      if (!Number.isFinite(val) || val < 25 || val > 2500) {
        res
          .status(400)
          .json({ ok: false, error: 'defaultNotionalUsd must be between 25 and 2500.' });
        return;
      }
      userGuardrails.defaultNotionalUsd = Math.round(val);
    }

    if (userGuardrails.defaultNotionalUsd > userGuardrails.maxNotionalUsd) {
      userGuardrails.defaultNotionalUsd = userGuardrails.maxNotionalUsd;
    }

    if (rawSl !== undefined) {
      const val = Number(rawSl);
      if (!Number.isFinite(val) || val < 0.5 || val > 15) {
        res
          .status(400)
          .json({ ok: false, error: 'defaultStopLossPct must be between 0.5 and 15.' });
        return;
      }
      userGuardrails.defaultStopLossPct = Number(val.toFixed(2));
    }

    if (rawUndo !== undefined) {
      const val = Number(rawUndo);
      if (!Number.isFinite(val) || val < 0 || val > 15) {
        res.status(400).json({ ok: false, error: 'undoWindowSec must be between 0 and 15.' });
        return;
      }
      userGuardrails.undoWindowSec = Math.round(val);
    }

    if (typeof rawPriv === 'boolean') {
      userGuardrails.privacyMaskPublic = rawPriv;
    }

    if (Array.isArray(rawSenders)) {
      const cleanSenders = rawSenders
        .filter(
          (s): s is string => typeof s === 'string' && /^@[A-Za-z0-9_]{2,28}$/.test(s.trim()),
        )
        .map(s => s.trim());
      if (cleanSenders.length > 0) {
        userGuardrails.allowedSenders = cleanSenders;
      }
    }

    const bundle = await buildSignalsBundle(false);
    res.json({ ok: true, guardrails: bundle.guardrails, bundle });
  });

  app.get('/api/pair', (_req, res) => {
    res.json({ ok: true, pairing: getPairingStatus() });
  });

  app.post('/api/pair', enforceRateLimit, (_req, res) => {
    res.json({ ok: true, pairing: rotatePairingCode() });
  });

  app.post('/api/telegram/connect', enforceRateLimit, async (req, res) => {
    const botToken = typeof req.body?.botToken === 'string' ? req.body.botToken : '';
    const chatId = typeof req.body?.chatId === 'string' ? req.body.chatId : undefined;
    if (!botToken.trim()) {
      res.status(400).json({ ok: false, error: 'botToken is required.' });
      return;
    }
    const result = await connectTelegramBotToken(botToken, chatId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/telegram/inject', enforceRateLimit, async (req, res) => {
    const senderHandle =
      typeof req.body?.senderHandle === 'string' ? req.body.senderHandle : undefined;
    const senderTitle =
      typeof req.body?.senderTitle === 'string' ? req.body.senderTitle : undefined;
    const text = typeof req.body?.text === 'string' ? req.body.text : undefined;
    const linkedPerpSymbol =
      typeof req.body?.linkedPerpSymbol === 'string' ? req.body.linkedPerpSymbol : undefined;
    const linkedMarketQuery =
      typeof req.body?.linkedMarketQuery === 'string' ? req.body.linkedMarketQuery : undefined;

    const message = injectSandboxVipAlert({
      senderHandle,
      senderTitle,
      text,
      linkedPerpSymbol,
      linkedMarketQuery,
    });
    const bundle = await buildSignalsBundle(false);
    res.json({ ok: true, injected: message, bundle });
  });

  app.post('/api/stt', enforceRateLimit, async (req, res) => {
    try {
      const pcmBase64 =
        typeof req.body?.pcmBase64 === 'string' ? req.body.pcmBase64 : undefined;
      const audioBase64 =
        typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : undefined;
      const transcriptHint =
        typeof req.body?.transcriptHint === 'string' ? req.body.transcriptHint : undefined;
      const cardId =
        typeof req.body?.activeCardId === 'string' ? req.body.activeCardId : undefined;

      const [bundle, hlRes] = await Promise.all([
        buildSignalsBundle(false),
        fetchHyperliquidSnapshots(false),
      ]);
      const activeCard = bundle.cards.find(c => c.id === cardId) ?? bundle.cards[0];
      const liveMidPrices = Object.fromEntries(bundle.hyperliquid.map(p => [p.symbol, p.midPx]));

      const sttResult = await processVoiceInput({
        pcmBase64,
        audioBase64,
        transcriptHint,
        context: {
          activeCard,
          liveMidPrices,
          l2Books: hlRes.l2Books,
          guardrails: bundle.guardrails,
          openPositions: bundle.positions,
        },
      });
      res.json(sttResult);
    } catch {
      res.status(400).json({ ok: false, error: 'Invalid voice payload.' });
    }
  });

  app.post('/api/act', enforceRateLimit, async (req, res) => {
    try {
      const body = req.body as Partial<ExecuteActionRequest> | undefined;
      if (!body || typeof body.kind !== 'string') {
        res.status(400).json({ ok: false, error: 'Missing valid action kind.' });
        return;
      }

      const receiptId = `RCPT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const executedAt = new Date().toISOString();

      if (body.kind === 'TELEGRAM_REPLY') {
        const replyText =
          typeof body.replyText === 'string' ? body.replyText.trim().slice(0, 400) : '';
        const recipientHandle =
          typeof body.recipientHandle === 'string' && body.recipientHandle.trim()
            ? body.recipientHandle.trim().slice(0, 40)
            : '@MacroDesk';
        if (!replyText) {
          res.status(400).json({ ok: false, error: 'replyText cannot be empty.' });
          return;
        }

        const tg = await sendTelegramOutboxMessage({
          chatId: typeof body.chatId === 'string' ? body.chatId : 'sandbox-macro',
          recipientHandle,
          text: replyText,
          kind: body.viaVoice ? 'VOICE_REPLY' : 'SMART_REPLY',
          sourceMessageId:
            typeof body.sourceMessageId === 'string' ? body.sourceMessageId : undefined,
        });

        const receipt: ExecuteActionReceipt = {
          receiptId,
          executedAt,
          kind: 'TELEGRAM_REPLY',
          headline: `Sent to ${tg.recipientHandle} (${tg.messageId})`,
          detailLine: replyText.slice(0, 80),
          safetyBadge: 'VERIFIED TELEGRAM OUTBOX · NO FUNDS MOVED',
          telegramReceipt: tg,
        };
        auditReceipts.unshift(receipt);
        if (auditReceipts.length > 40) auditReceipts.length = 40;
        res.json({ ok: true, receipt });
        return;
      }

      if (body.kind === 'HL_TESTNET_ORDER') {
        const side = body.side === 'LONG' || body.side === 'SHORT' ? body.side : null;
        const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
        const notionalUsd = Number(body.notionalUsd);
        if (
          !side ||
          !/^[A-Z0-9]{2,10}$/.test(symbol) ||
          !Number.isFinite(notionalUsd) ||
          notionalUsd <= 0
        ) {
          res.status(400).json({ ok: false, error: 'Invalid HL_TESTNET_ORDER parameters.' });
          return;
        }

        let position: PaperPosition;
        try {
          position = await executeTestnetPaperOrder(
            {
              kind: 'HL_TESTNET_ORDER',
              symbol,
              side,
              notionalUsd,
              stopLossPct: Number(body.stopLossPct) || userGuardrails.defaultStopLossPct,
              quotedMidPx:
                typeof body.quotedMidPx === 'number' ? body.quotedMidPx : undefined,
              quotedAtMs: typeof body.quotedAtMs === 'number' ? body.quotedAtMs : undefined,
              notifyTelegramChatId:
                typeof body.notifyTelegramChatId === 'string'
                  ? body.notifyTelegramChatId
                  : 'sandbox-macro',
              notifyTelegramHandle:
                typeof body.notifyTelegramHandle === 'string'
                  ? body.notifyTelegramHandle
                  : '@MacroDesk',
              sourceMessageId:
                typeof body.sourceMessageId === 'string' ? body.sourceMessageId : undefined,
            },
            userGuardrails.maxNotionalUsd,
          );
        } catch (err) {
          if ((err as Error & { code?: string })?.code === 'PRICE_DRIFT_EXCEEDED') {
            res.status(409).json({
              ok: false,
              code: 'PRICE_DRIFT_EXCEEDED',
              error: (err as Error).message,
            });
            return;
          }
          throw err;
        }

        const tgHandle = position.linkedTelegramHandle || '@MacroDesk';
        const receiptMsgText =
          `[Sightline Receipt ${position.orderId}] ${position.side} $${position.notionalUsd} ${position.symbol}-PERP ` +
          `@ VWAP ${formatUsdCompact(position.entryPx)} (SL ${formatUsdCompact(position.stopLossPx)}, MaxRisk $${position.maxLossUsd.toFixed(2)} · Paper/Testnet)`;

        const tg = await sendTelegramOutboxMessage({
          chatId:
            typeof body.notifyTelegramChatId === 'string'
              ? body.notifyTelegramChatId
              : 'sandbox-macro',
          recipientHandle: tgHandle,
          text: receiptMsgText,
          kind: 'EXECUTION_RECEIPT',
          sourceMessageId:
            typeof body.sourceMessageId === 'string' ? body.sourceMessageId : undefined,
        });

        const receipt: ExecuteActionReceipt = {
          receiptId,
          executedAt,
          kind: 'HL_TESTNET_ORDER',
          headline: `${position.orderId} · ${position.side} $${position.notionalUsd} ${position.symbol}-PERP`,
          detailLine: `VWAP ${formatUsdCompact(position.entryPx)} · SL ${formatUsdCompact(position.stopLossPx)} · TG ${tg.messageId}`,
          safetyBadge: 'TESTNET / PAPER ONLY · $0 REAL FUNDS',
          hlOrder: position,
          telegramReceipt: tg,
        };
        auditReceipts.unshift(receipt);
        if (auditReceipts.length > 40) auditReceipts.length = 40;
        res.json({ ok: true, receipt });
        return;
      }

      if (body.kind === 'CLOSE_POSITION') {
        const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
        if (!orderId) {
          res.status(400).json({ ok: false, error: 'orderId is required for CLOSE_POSITION.' });
          return;
        }

        const closedList = await closeTestnetPaperPosition(orderId);
        if (closedList.length === 0) {
          res.status(404).json({ ok: false, error: 'No matching open Testnet position found.' });
          return;
        }

        const totalPnl = closedList.reduce((acc, p) => acc + (p.realizedPnlUsd ?? 0), 0);
        const pnlStr = `${totalPnl >= 0 ? '+' : ''}$${totalPnl.toFixed(2)}`;
        const summaryLabel =
          closedList.length === 1
            ? `${closedList[0].orderId} (${closedList[0].side} $${closedList[0].notionalUsd} ${closedList[0].symbol})`
            : `${closedList.length} Testnet positions`;

        const tgHandle =
          typeof body.notifyTelegramHandle === 'string' && body.notifyTelegramHandle.trim()
            ? body.notifyTelegramHandle.trim()
            : closedList[0].linkedTelegramHandle || '@MacroDesk';

        const tg = await sendTelegramOutboxMessage({
          chatId:
            typeof body.notifyTelegramChatId === 'string'
              ? body.notifyTelegramChatId
              : 'sandbox-macro',
          recipientHandle: tgHandle,
          text: `[Sightline Close Receipt] Flattened ${summaryLabel} @ live mark · Realized PnL ${pnlStr} (Testnet/Paper).`,
          kind: 'EXECUTION_RECEIPT',
        });

        const receipt: ExecuteActionReceipt = {
          receiptId,
          executedAt,
          kind: 'CLOSE_POSITION',
          headline: `Closed ${summaryLabel}`,
          detailLine: `Realized PnL ${pnlStr} · TG ${tg.messageId}`,
          safetyBadge: 'TESTNET / PAPER ONLY · $0 REAL FUNDS',
          closedOrders: closedList,
          telegramReceipt: tg,
        };
        auditReceipts.unshift(receipt);
        if (auditReceipts.length > 40) auditReceipts.length = 40;
        res.json({ ok: true, receipt });
        return;
      }

      if (body.kind === 'PRICE_ALERT') {
        const targetType =
          body.targetType === 'POLYMARKET' || body.targetType === 'HYPERLIQUID'
            ? body.targetType
            : null;
        const threshold = Number(body.threshold);
        const symbolOrSlug = typeof body.symbolOrSlug === 'string' ? body.symbolOrSlug.trim() : '';
        if (!targetType || !Number.isFinite(threshold) || threshold <= 0 || !symbolOrSlug) {
          res.status(400).json({ ok: false, error: 'Invalid PRICE_ALERT parameters.' });
          return;
        }

        const direction: 'ABOVE' | 'BELOW' = body.direction === 'BELOW' ? 'BELOW' : 'ABOVE';
        const label =
          typeof body.label === 'string' && body.label.trim()
            ? body.label.trim().slice(0, 60)
            : symbolOrSlug;

        const rule: PriceAlertRule = {
          alertId: `ALRT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
          targetType,
          symbolOrSlug: symbolOrSlug.slice(0, 80),
          label,
          threshold,
          direction,
          createdAt: executedAt,
          triggered: false,
        };
        alertsStore.unshift(rule);
        if (alertsStore.length > 30) alertsStore.length = 30;

        const unitStr = targetType === 'POLYMARKET' ? `${threshold}¢` : formatUsdCompact(threshold);
        const tgHandle =
          typeof body.notifyTelegramHandle === 'string' && body.notifyTelegramHandle.trim()
            ? body.notifyTelegramHandle.trim()
            : '@MacroDesk';

        const tg = await sendTelegramOutboxMessage({
          chatId:
            typeof body.notifyTelegramChatId === 'string'
              ? body.notifyTelegramChatId
              : 'sandbox-macro',
          recipientHandle: tgHandle,
          text: `[Sightline Alert Armed ${rule.alertId}] Watching ${label} ${direction === 'ABOVE' ? '>=' : '<='} ${unitStr}.`,
          kind: 'EXECUTION_RECEIPT',
        });

        const receipt: ExecuteActionReceipt = {
          receiptId,
          executedAt,
          kind: 'PRICE_ALERT',
          headline: `${rule.alertId} · ${label} ${direction === 'ABOVE' ? '>=' : '<='} ${unitStr}`,
          detailLine: `Armed on G2 HUD + Telegram ${tg.messageId}`,
          safetyBadge: 'READ-ONLY WATCH RULE · $0 REAL FUNDS',
          alertRule: rule,
          telegramReceipt: tg,
        };
        auditReceipts.unshift(receipt);
        if (auditReceipts.length > 40) auditReceipts.length = 40;
        res.json({ ok: true, receipt });
        return;
      }

      res.status(400).json({ ok: false, error: 'Unsupported action kind.' });
    } catch {
      res.status(500).json({ ok: false, error: 'Execution failed safely.' });
    }
  });

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.resolve(currentDir, '../dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.use(
    (
      err: { status?: number; type?: string },
      _req: Request,
      res: Response,
      _next: NextFunction,
    ) => {
      if (err?.type === 'entity.too.large' || err?.status === 413) {
        res.status(413).json({ ok: false, error: 'Request payload exceeds size limit.' });
        return;
      }
      if (err instanceof SyntaxError || err?.status === 400) {
        res.status(400).json({ ok: false, error: 'Malformed JSON request body.' });
        return;
      }
      res.status(500).json({ ok: false, error: 'Internal server error.' });
    },
  );

  return app;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 4101);
  const app = createPulseServer();
  app.listen(port, host, () => {
    console.log(`[Sightline G2] Unified Backend & Preview Server listening on http://${host}:${port}`);
  });
}
