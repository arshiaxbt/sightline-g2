import { computeOrderbookImpact, type RawL2Level } from './marketMath';
import type { PaperPosition, PulseCard, QuickActionProposal, UserGuardrails } from './types';

const SUPPORTED_SYMBOLS = ['BTC', 'ETH', 'SOL', 'HYPE', 'ARB', 'AVAX', 'OP', 'WLD'] as const;

export function formatUsdCompact(price: number): string {
  if (!Number.isFinite(price)) return '$0.00';
  if (price >= 1000) {
    return (
      '$' +
      price.toLocaleString('en-US', {
        minimumFractionDigits: price >= 10000 ? 0 : 2,
        maximumFractionDigits: price >= 10000 ? 1 : 2,
      })
    );
  }
  if (price >= 1) {
    return '$' + price.toFixed(2);
  }
  return '$' + price.toFixed(4);
}

export interface VoiceIntentContext {
  activeCard?: PulseCard;
  liveMidPrices?: Record<string, number>;
  l2Books?: Record<string, [RawL2Level[], RawL2Level[]]>;
  guardrails?: UserGuardrails;
  openPositions?: PaperPosition[];
}

/**
 * Deterministic Voice Intent Parser for Sightline G2.
 * Enforces UserGuardrails notional caps, computes l2Book VWAP slippage previews,
 * and produces calm native G2 confirmation copy.
 */
export function parseVoiceIntent(
  rawTranscript: string,
  ctx: VoiceIntentContext = {},
): QuickActionProposal {
  const cleaned = rawTranscript.replace(/\s+/g, ' ').trim();
  const lower = cleaned.toLowerCase();
  const card = ctx.activeCard;
  const tgHandle = card?.telegramHandle ?? '@MacroDesk';
  const tgChatId = card?.telegramChatId ?? 'sandbox-macro';
  const tgMsgId = card?.telegramMessageId;

  const defaultNotional = ctx.guardrails?.defaultNotionalUsd ?? 250;
  const maxNotional = ctx.guardrails?.maxNotionalUsd ?? 2500;
  const stopLossPct = ctx.guardrails?.defaultStopLossPct ?? 2.5;
  const quotedAtMs = Date.now();

  // 1. Explicit "reply ..." command -> sends voice-drafted reply to VIP Telegram chat
  const replyMatch = cleaned.match(/^(?:send\s+)?(?:telegram\s+)?reply\b[:\s,-]*(.*)$/i);
  if (replyMatch) {
    const bodyRaw = replyMatch[1]?.trim() || 'Copy that — monitoring on Sightline G2.';
    const formattedBody =
      bodyRaw.charAt(0).toUpperCase() +
      bodyRaw
        .slice(1)
        .replace(
          /\$?(\d+)\s*(eth|btc|sol|hype)\b/gi,
          (_, amt, sym) => `$${amt} ${String(sym).toUpperCase()}`,
        );

    return {
      id: `voice-reply-${quotedAtMs}`,
      kind: 'TELEGRAM_REPLY',
      shortG2Label: `Reply ${tgHandle}  ·  "${formattedBody.slice(0, 32)}"`,
      confirmTitle: 'Confirm Telegram Reply',
      actionSummary: `Send to ${tgHandle}: ${formattedBody}`,
      safetyLine: 'Verified VIP thread  ·  No order attached',
      notifyLine: `Channel ${tgHandle}  ·  $0 real funds`,
      quotedAtMs,
      payload: {
        kind: 'TELEGRAM_REPLY',
        chatId: tgChatId,
        recipientHandle: tgHandle,
        replyText: formattedBody,
        sourceMessageId: tgMsgId,
        viaVoice: true,
      },
    };
  }

  let detectedSymbol: string | null = null;
  for (const sym of SUPPORTED_SYMBOLS) {
    const re = new RegExp(`\\b${sym.toLowerCase()}\\b`, 'i');
    if (re.test(lower)) {
      detectedSymbol = sym;
      break;
    }
  }
  if (!detectedSymbol) {
    if (/\bethereum\b/i.test(lower)) detectedSymbol = 'ETH';
    else if (/\bbitcoin\b/i.test(lower)) detectedSymbol = 'BTC';
    else if (/\bsolana\b/i.test(lower)) detectedSymbol = 'SOL';
  }

  // 2. Flatten / Close position command
  if (/\b(close|flatten|exit position)\b/i.test(lower)) {
    const sym = detectedSymbol ?? card?.hlSummary?.symbol;
    const matchingOpen =
      sym && ctx.openPositions
        ? ctx.openPositions.find(p => p.status === 'OPEN' && p.symbol === sym)
        : ctx.openPositions?.find(p => p.status === 'OPEN');

    const targetOrderId = /\ball\b/i.test(lower) ? 'ALL' : matchingOpen?.orderId ?? 'ALL';
    const desc =
      targetOrderId === 'ALL'
        ? 'Flatten all open Testnet positions'
        : `Close ${matchingOpen?.side} $${matchingOpen?.notionalUsd} ${matchingOpen?.symbol}-PERP`;

    return {
      id: `voice-close-${quotedAtMs}`,
      kind: 'CLOSE_POSITION',
      shortG2Label: desc,
      confirmTitle: 'Confirm Position Close',
      actionSummary: desc,
      safetyLine: 'Marks position closed at live Hyperliquid mid  ·  Paper Only',
      notifyLine: `Receipt -> ${tgHandle}  ·  $0 real funds`,
      quotedAtMs,
      payload: {
        kind: 'CLOSE_POSITION',
        orderId: targetOrderId,
        notifyTelegramChatId: tgChatId,
        notifyTelegramHandle: tgHandle,
      },
    };
  }

  const numMatch = lower.match(/\$?\b(\d+(?:\.\d+)?)\b/);
  const parsedNum = numMatch ? Number(numMatch[1]) : null;

  // 3. Price / Probability Alert command
  if (/\b(alert|watch|notify|alarm)\b/i.test(lower)) {
    const isCentsOrPm =
      /\b(cent|cents|polymarket|odds|yes|no)\b/i.test(lower) ||
      /\d+\s*c\b/i.test(lower) ||
      (!detectedSymbol && parsedNum !== null && parsedNum > 0 && parsedNum < 100);

    if (isCentsOrPm) {
      const targetCents = Math.min(99, Math.max(1, Math.round(parsedNum ?? 80)));
      const pmLabel = card?.pmSummary?.label ?? 'Macro Catalyst';
      const pmSlug = card?.pmSummary?.slug ?? 'macro-catalyst';
      const currentCents = card?.pmSummary?.yesCents ?? 50;
      const direction: 'ABOVE' | 'BELOW' = targetCents >= currentCents ? 'ABOVE' : 'BELOW';
      const op = direction === 'ABOVE' ? '>=' : '<=';

      return {
        id: `voice-alert-pm-${quotedAtMs}`,
        kind: 'PRICE_ALERT',
        shortG2Label: `Alert  ·  ${pmLabel} ${op} ${targetCents}¢`,
        confirmTitle: 'Confirm Odds Alert',
        actionSummary: `Watch ${pmLabel} ${op} ${targetCents}¢`,
        safetyLine: 'Read-only watch rule  ·  Zero capital committed',
        notifyLine: `Alert -> G2 Lens + ${tgHandle}`,
        quotedAtMs,
        payload: {
          kind: 'PRICE_ALERT',
          targetType: 'POLYMARKET',
          symbolOrSlug: pmSlug,
          label: pmLabel,
          threshold: targetCents,
          direction,
          notifyTelegramChatId: tgChatId,
          notifyTelegramHandle: tgHandle,
        },
      };
    }

    const sym = detectedSymbol ?? card?.hlSummary?.symbol ?? 'ETH';
    const refPx = ctx.liveMidPrices?.[sym] ?? card?.hlSummary?.priceUsd ?? 1800;
    const thresholdUsd =
      parsedNum && parsedNum > 0 ? parsedNum : Math.round(refPx * 1.03 * 100) / 100;
    const direction: 'ABOVE' | 'BELOW' = thresholdUsd >= refPx ? 'ABOVE' : 'BELOW';
    const op = direction === 'ABOVE' ? '>=' : '<=';

    return {
      id: `voice-alert-hl-${quotedAtMs}`,
      kind: 'PRICE_ALERT',
      shortG2Label: `Alert  ·  ${sym}-PERP ${op} ${formatUsdCompact(thresholdUsd)}`,
      confirmTitle: 'Confirm Price Alert',
      actionSummary: `Watch ${sym}-PERP ${op} ${formatUsdCompact(thresholdUsd)}`,
      safetyLine: 'Read-only watch rule  ·  Zero capital committed',
      notifyLine: `Alert -> G2 Lens + ${tgHandle}`,
      quotedAtMs,
      payload: {
        kind: 'PRICE_ALERT',
        targetType: 'HYPERLIQUID',
        symbolOrSlug: sym,
        label: `${sym}-PERP`,
        threshold: thresholdUsd,
        direction,
        notifyTelegramChatId: tgChatId,
        notifyTelegramHandle: tgHandle,
      },
    };
  }

  // 4. Perp Order / Hedge command
  const isShort = /\b(short|sell|hedge)\b/i.test(lower);
  const isLong = /\b(long|buy)\b/i.test(lower);
  if (isShort || isLong) {
    const side: 'LONG' | 'SHORT' = isShort ? 'SHORT' : 'LONG';
    const sideTitle = side === 'SHORT' ? 'Short' : 'Long';
    const symbol = detectedSymbol ?? card?.hlSummary?.symbol ?? 'ETH';
    const requestedUsd = parsedNum && parsedNum > 0 ? Math.round(parsedNum) : defaultNotional;
    const hardCeiling = Math.min(2500, Math.max(50, maxNotional));
    const wasClamped = requestedUsd > hardCeiling;
    const notionalUsd = Math.min(hardCeiling, Math.max(10, requestedUsd));

    const maxLossUsd = Number(((notionalUsd * stopLossPct) / 100).toFixed(2));
    const fallbackMid =
      ctx.liveMidPrices?.[symbol] ??
      (card?.hlSummary?.symbol === symbol ? card.hlSummary.priceUsd : undefined) ??
      (symbol === 'BTC' ? 62120 : symbol === 'ETH' ? 1750 : symbol === 'SOL' ? 70.6 : 59.0);

    const ob = computeOrderbookImpact(
      ctx.l2Books?.[symbol],
      side,
      notionalUsd,
      symbol,
      fallbackMid,
    );
    const entryPx = ob.vwapPriceUsd;
    const stopPx =
      side === 'SHORT' ? entryPx * (1 + stopLossPct / 100) : entryPx * (1 - stopLossPct / 100);

    const clampNote = wasClamped
      ? ` (Clamped to $${hardCeiling} cap)`
      : ` @ ${formatUsdCompact(entryPx)}`;

    return {
      id: `voice-order-${quotedAtMs}`,
      kind: 'HL_TESTNET_ORDER',
      shortG2Label: `${sideTitle} $${notionalUsd} ${symbol}-PERP  ·  SL ${stopLossPct}%`,
      confirmTitle: 'Confirm Testnet Hedge',
      actionSummary: `${sideTitle} $${notionalUsd} ${symbol}-PERP${clampNote}`,
      vwapLine: `VWAP ${formatUsdCompact(ob.vwapPriceUsd)}  ·  ${ob.slippageBps.toFixed(1)} bps  ·  Liq ~${ob.estLiqDistancePct}%`,
      safetyLine: `Max risk $${maxLossUsd.toFixed(2)}  ·  SL ${formatUsdCompact(stopPx)}  ·  Paper Only`,
      notifyLine: `Receipt -> ${tgHandle}  ·  $0 real funds`,
      quotedAtMs,
      quotedMidPx: ob.midPriceUsd,
      orderbookPreview: ob,
      ...(wasClamped ? { clampedFromUsd: requestedUsd } : {}),
      payload: {
        kind: 'HL_TESTNET_ORDER',
        symbol,
        side,
        notionalUsd,
        stopLossPct,
        quotedMidPx: ob.midPriceUsd,
        quotedAtMs,
        notifyTelegramChatId: tgChatId,
        notifyTelegramHandle: tgHandle,
        sourceMessageId: tgMsgId,
      },
    };
  }

  // 5. Concise spoken text -> Telegram reply
  const fallbackText = cleaned.length > 0 ? cleaned : 'Received — watching levels on Sightline G2.';
  return {
    id: `voice-fallback-${quotedAtMs}`,
    kind: 'TELEGRAM_REPLY',
    shortG2Label: `Reply ${tgHandle}  ·  "${fallbackText.slice(0, 32)}"`,
    confirmTitle: 'Confirm Telegram Reply',
    actionSummary: `Send to ${tgHandle}: ${fallbackText}`,
    safetyLine: 'Verified VIP thread  ·  No order attached',
    notifyLine: `Channel ${tgHandle}  ·  $0 real funds`,
    quotedAtMs,
    payload: {
      kind: 'TELEGRAM_REPLY',
      chatId: tgChatId,
      recipientHandle: tgHandle,
      replyText: fallbackText,
      sourceMessageId: tgMsgId,
      viaVoice: true,
    },
  };
}
