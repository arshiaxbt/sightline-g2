import {
  CreateStartUpPageContainer,
  ImageContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  RebuildPageContainer,
  TextContainerProperty,
  validateEvenHubPageContainer,
  type EvenHubPageContainerLike,
} from '@evenrealities/even_hub_sdk';
import { getTextWidth, measureTextWrap, pxTruncate } from '@evenrealities/pretext';
import { formatUsdCompact } from '../domain/intentParser';
import type {
  ExecuteActionReceipt,
  FeedFilterMode,
  PulseCard,
  QuickActionProposal,
} from '../domain/types';
import { SPARK_HEIGHT, SPARK_WIDTH } from './sparklinePng';

export const G2_CANVAS_WIDTH = 576;
export const G2_CANVAS_HEIGHT = 288;
export const G2_LINE_HEIGHT_PX = 27;

export const SIMULATOR_MAX_CONTAINERS = 4;
export const SIMULATOR_MAX_IMAGE_WIDTH = 200;
export const SIMULATOR_MAX_IMAGE_HEIGHT = 100;

export function stripTrailingNewlines(text: string): string {
  return text.replace(/[\r\n]+$/, '');
}

/**
 * Public Privacy Mask (`guardrails.privacyMaskPublic`):
 * Redacts dollar notional, equity, margin, and PnL values on the G2 optical lens as `$•••`
 * while preserving asset tickers, direction, Polymarket `¢`, and liquidation `%`.
 */
export function applyLensPrivacyMask(text: string, privacyMask = false): string {
  if (!privacyMask) return text;
  return text.replace(/([+-]?)\$(?!0\s+real\b)[\d,.]+[kKmM]?/g, '$1$•••');
}

export function fitLinesWithPretext(
  lines: string[],
  innerWidthPx: number,
  maxLines: number,
): string {
  const fitted: string[] = [];

  for (const rawLine of lines) {
    if (fitted.length >= maxLines) break;
    const clean = rawLine.replace(/\s+/g, ' ').trim();
    if (!clean) continue;

    const measured = measureTextWrap(clean, innerWidthPx);
    if (measured.lineCount <= 1) {
      fitted.push(clean);
      continue;
    }

    const remainingSlots = maxLines - fitted.length;
    if (remainingSlots === 1) {
      fitted.push(pxTruncate(clean, innerWidthPx));
    } else {
      const words = clean.split(' ');
      let firstLine = '';
      let restIdx = 0;
      for (let i = 0; i < words.length; i++) {
        const candidate = firstLine ? `${firstLine} ${words[i]}` : words[i];
        if (getTextWidth(candidate) <= innerWidthPx) {
          firstLine = candidate;
          restIdx = i + 1;
        } else {
          break;
        }
      }
      if (!firstLine) {
        fitted.push(pxTruncate(clean, innerWidthPx));
      } else {
        fitted.push(firstLine);
        const remainder = words.slice(restIdx).join(' ');
        if (remainder && fitted.length < maxLines) {
          fitted.push(pxTruncate(remainder, innerWidthPx));
        }
      }
    }
  }

  return stripTrailingNewlines(fitted.slice(0, maxLines).join('\n'));
}

export interface SimulatorValidationIssue {
  valid: boolean;
  errors: string[];
}

export function validateG2SimulatorPage(
  page: CreateStartUpPageContainer | RebuildPageContainer,
): SimulatorValidationIssue {
  const errors: string[] = [];

  const sdkCheck = validateEvenHubPageContainer(page as EvenHubPageContainerLike);
  if (!sdkCheck.valid) {
    errors.push(`SDK validation error: ${sdkCheck.code} — ${sdkCheck.message}`);
  }

  const texts = page.textObject ?? [];
  const lists = page.listObject ?? [];
  const images = page.imageObject ?? [];
  const actualCount = texts.length + lists.length + images.length;

  if (page.containerTotalNum !== actualCount) {
    errors.push(
      `containerTotalNum (${page.containerTotalNum}) !== actual containers (${actualCount})`,
    );
  }
  if (actualCount < 1 || actualCount > SIMULATOR_MAX_CONTAINERS) {
    errors.push(`Container count ${actualCount} exceeds simulator limit (1..${SIMULATOR_MAX_CONTAINERS})`);
  }

  let captureCount = 0;
  const seenIds = new Set<number>();
  const seenNames = new Set<string>();

  for (const t of texts) {
    if (t.isEventCapture === 1) captureCount += 1;
    if (typeof t.containerID === 'number') {
      if (seenIds.has(t.containerID)) errors.push(`Duplicate containerID ${t.containerID}`);
      seenIds.add(t.containerID);
    }
    if (t.containerName) {
      if (t.containerName.length > 16) errors.push(`containerName "${t.containerName}" > 16 chars`);
      if (seenNames.has(t.containerName)) errors.push(`Duplicate containerName "${t.containerName}"`);
      seenNames.add(t.containerName);
    }
    if (typeof t.content === 'string') {
      if (t.content.endsWith('\n')) errors.push(`Container "${t.containerName}" has trailing newline`);
      if (t.content.length > 980)
        errors.push(`Container "${t.containerName}" exceeds 1000-char startup/rebuild cap`);
    }
  }

  for (const l of lists) {
    if (l.isEventCapture === 1) captureCount += 1;
    if (typeof l.containerID === 'number') {
      if (seenIds.has(l.containerID)) errors.push(`Duplicate containerID ${l.containerID}`);
      seenIds.add(l.containerID);
    }
    if (l.containerName) {
      if (l.containerName.length > 16) errors.push(`containerName "${l.containerName}" > 16 chars`);
      seenNames.add(l.containerName);
    }
  }

  for (const img of images) {
    if ((img as unknown as Record<string, unknown>).isEventCapture !== undefined) {
      errors.push(`Image container "${img.containerName}" must never define isEventCapture`);
    }
    if ((img.width ?? 0) > SIMULATOR_MAX_IMAGE_WIDTH || (img.height ?? 0) > SIMULATOR_MAX_IMAGE_HEIGHT) {
      errors.push(
        `Image "${img.containerName}" (${img.width}x${img.height}) exceeds simulator 200x100 limit`,
      );
    }
    if (typeof img.containerID === 'number') {
      if (seenIds.has(img.containerID)) errors.push(`Duplicate containerID ${img.containerID}`);
      seenIds.add(img.containerID);
    }
    if (img.containerName) {
      if (img.containerName.length > 16) errors.push(`containerName "${img.containerName}" > 16 chars`);
      seenNames.add(img.containerName);
    }
  }

  if (captureCount !== 1) {
    errors.push(`Exactly 1 container must set isEventCapture: 1 (found ${captureCount})`);
  }

  return { valid: errors.length === 0, errors };
}

function sanitizeLensCopy(raw: string): string {
  return raw
    .replace(/^BREAKING:\s*/i, '')
    .replace(/^URGENT:\s*/i, '')
    .replace(/\s*Tap G2 temple.*$/i, '')
    .replace(/^["“]+|["”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatPulseDeckCardText(card: PulseCard, privacyMaskPublic = false): string {
  // Active LVGL Focus Frame: width 368, borderWidth 1, paddingLength 6 => innerWidth = 354px; height 210 => max 6 lines
  const innerWidth = 354;
  const cleanSource = card.headlineTag.replace(/^TG\s+/i, '').trim();
  const privSuffix = privacyMaskPublic ? '  ·  PRIV' : '';
  const sourceLine = pxTruncate(`${cleanSource}  ·  ${card.ageLabel}${privSuffix}`, innerWidth);

  if (card.walletSummary) {
    const ws = card.walletSummary;
    const eqRaw = `Equity ${formatUsdCompact(ws.accountValueUsd)}  ·  Margin ${formatUsdCompact(ws.marginUsedUsd)}`;
    const pnlSign = ws.topPnlUsd >= 0 ? '+' : '';
    const topRaw = `${ws.topSide === 'SHORT' ? 'Short' : 'Long'} ${ws.topCoin}  ·  uPnL ${pnlSign}${formatUsdCompact(ws.topPnlUsd)}`;
    const liqLine =
      ws.nearestLiqPct !== null
        ? `Nearest Liq ${ws.nearestLiqPct.toFixed(1)}%  ·  Tier ${ws.riskTier}`
        : 'Nearest Liq Unleveraged  ·  Tier SAFE';

    const lines = [
      sourceLine,
      pxTruncate(applyLensPrivacyMask(eqRaw, privacyMaskPublic), innerWidth),
      pxTruncate(applyLensPrivacyMask(topRaw, privacyMaskPublic), innerWidth),
      pxTruncate(liqLine, innerWidth),
    ];
    if (card.hlSummary) {
      lines.push(
        pxTruncate(
          `${card.hlSummary.symbol}-PERP  ${formatUsdCompact(card.hlSummary.priceUsd)}`,
          innerWidth,
        ),
      );
    }
    return fitLinesWithPretext(lines, innerWidth, 6);
  }

  const cleanHeadline = applyLensPrivacyMask(sanitizeLensCopy(card.primaryQuote), privacyMaskPublic);
  const hasOpenPos = Boolean(card.openPositionSummary);
  const headlineBudget = hasOpenPos ? 1 : 2;
  const wrappedHeadline = fitLinesWithPretext([cleanHeadline], innerWidth, headlineBudget);

  const lines: string[] = [sourceLine, ...wrappedHeadline.split('\n')];

  if (card.pmSummary) {
    const sign = card.pmSummary.deltaCents >= 0 ? '+' : '';
    lines.push(
      pxTruncate(
        `${card.pmSummary.label}  ·  YES ${card.pmSummary.yesCents.toFixed(0)}¢ (${sign}${card.pmSummary.deltaCents.toFixed(1)}¢)`,
        innerWidth,
      ),
    );
  }

  if (card.hlSummary) {
    const sign = card.hlSummary.change24hPct >= 0 ? '+' : '';
    lines.push(
      pxTruncate(
        `${card.hlSummary.symbol}-PERP  ${formatUsdCompact(card.hlSummary.priceUsd)}  (${sign}${card.hlSummary.change24hPct.toFixed(1)}%)`,
        innerWidth,
      ),
    );
  }

  if (card.openPositionSummary) {
    const pos = card.openPositionSummary;
    const pnlSign = pos.unrealizedPnlUsd >= 0 ? '+' : '';
    const sideWord = pos.side === 'SHORT' ? 'Short' : 'Long';
    const rawPosLine = `Open ${sideWord} $${pos.notionalUsd}  ·  ${pnlSign}$${Math.abs(pos.unrealizedPnlUsd).toFixed(2)}`;
    const maskedPosLine = privacyMaskPublic
      ? `${applyLensPrivacyMask(rawPosLine, true)}  ·  PRIV`
      : rawPosLine;
    lines.push(pxTruncate(maskedPosLine, innerWidth));
  }

  const fitted = fitLinesWithPretext(lines, innerWidth, 6);
  return fitted.length <= 215 ? fitted : stripTrailingNewlines(fitted.slice(0, 212) + '…');
}

export function formatDeckHeaderText(params: {
  filter: FeedFilterMode;
  cardIndex: number;
  totalCards: number;
  tgLive: boolean;
  privacyMaskPublic?: boolean;
  batteryPct?: number;
}): string {
  const viewLabel =
    params.filter === 'TELEGRAM'
      ? 'VIP Desk'
      : params.filter === 'MARKETS'
        ? 'Markets'
        : 'All Signals';
  const liveTag = params.tgLive ? '  ·  Live' : '';
  const privTag = params.privacyMaskPublic ? '  ·  Masked' : '';
  const bat = typeof params.batteryPct === 'number' ? `  ·  ${params.batteryPct}%` : '';
  const raw = `Sightline  ·  ${viewLabel}${liveTag}${privTag}  ·  ${params.cardIndex + 1} / ${Math.max(1, params.totalCards)}${bat}`;
  return pxTruncate(raw, 566);
}

export function buildRootPulseDeckStartup(params: {
  card: PulseCard;
  filter: FeedFilterMode;
  cardIndex: number;
  totalCards: number;
  tgLive: boolean;
  privacyMaskPublic?: boolean;
  batteryPct?: number;
}): CreateStartUpPageContainer {
  const hdr = new TextContainerProperty({
    containerID: 1,
    containerName: 'header',
    xPosition: 0,
    yPosition: 0,
    width: 576,
    height: 32,
    borderWidth: 0,
    paddingLength: 2,
    textColor: 2,
    isEventCapture: 0,
    content: formatDeckHeaderText(params),
  });

  // Active LVGL Focus Frame strictly on the single `isEventCapture: 1` container!
  const cardText = new TextContainerProperty({
    containerID: 2,
    containerName: 'card',
    xPosition: 0,
    yPosition: 36,
    width: 368,
    height: 210,
    borderWidth: 1,
    borderColor: 6,
    borderRadius: 6,
    paddingLength: 6,
    textColor: 4,
    isEventCapture: 1,
    content: formatPulseDeckCardText(params.card, params.privacyMaskPublic),
  });

  const spark = new ImageContainerProperty({
    containerID: 3,
    containerName: 'spark',
    xPosition: 376,
    yPosition: 68,
    width: SPARK_WIDTH,
    height: SPARK_HEIGHT,
  });

  const ftr = new TextContainerProperty({
    containerID: 4,
    containerName: 'footer',
    xPosition: 0,
    yPosition: 252,
    width: 576,
    height: 36,
    borderWidth: 0,
    paddingLength: 4,
    textColor: 2,
    isEventCapture: 0,
    content: pxTruncate('Tap · Actions     Scroll · Next     Hold · Voice', 564),
  });

  const menu = new MenuContainerProperty({
    menuItems: [
      new MenuItemProperty({ itemID: 1, itemName: 'Filter: All' }),
      new MenuItemProperty({ itemID: 2, itemName: 'Filter: VIP Desk' }),
      new MenuItemProperty({ itemID: 3, itemName: 'Filter: Markets' }),
      new MenuItemProperty({ itemID: 4, itemName: 'Voice Command' }),
      new MenuItemProperty({ itemID: 5, itemName: 'Sync Live Feeds' }),
    ],
  });

  return new CreateStartUpPageContainer({
    containerTotalNum: 4,
    textObject: [hdr, cardText, ftr],
    imageObject: [spark],
    menuObject: menu,
  });
}

export function buildRootPulseDeckRebuild(params: {
  card: PulseCard;
  filter: FeedFilterMode;
  cardIndex: number;
  totalCards: number;
  tgLive: boolean;
  privacyMaskPublic?: boolean;
  batteryPct?: number;
}): RebuildPageContainer {
  const start = buildRootPulseDeckStartup(params);
  return new RebuildPageContainer({
    containerTotalNum: start.containerTotalNum,
    textObject: start.textObject,
    imageObject: start.imageObject,
    menuObject: start.menuObject,
  });
}

export function formatQuickActMenuText(
  actions: QuickActionProposal[],
  selectedIndex: number,
  privacyMaskPublic = false,
): string {
  const innerWidth = 556;
  const rows = actions.slice(0, 4).map((act, idx) => {
    const cursor = idx === selectedIndex ? '> ' : '   ';
    const label = applyLensPrivacyMask(act.shortG2Label, privacyMaskPublic);
    return pxTruncate(`${cursor}${label}`, innerWidth);
  });
  return stripTrailingNewlines(rows.join('\n'));
}

export function buildQuickActPage(
  card: PulseCard,
  selectedIndex: number,
  privacyMaskPublic = false,
): RebuildPageContainer {
  const cleanSource = card.headlineTag.replace(/^TG\s+/i, '').trim();
  const sym = card.hlSummary?.symbol ? `${card.hlSummary.symbol}-PERP` : 'Testnet';

  const qaHeader = new TextContainerProperty({
    containerID: 1,
    containerName: 'qaHeader',
    xPosition: 0,
    yPosition: 0,
    width: 576,
    height: 32,
    borderWidth: 0,
    paddingLength: 2,
    textColor: 2,
    isEventCapture: 0,
    content: pxTruncate(`Actions  ·  ${cleanSource}  ·  ${sym}`, 566),
  });

  const qaMenu = new TextContainerProperty({
    containerID: 2,
    containerName: 'qaMenu',
    xPosition: 0,
    yPosition: 36,
    width: 576,
    height: 210,
    borderWidth: 1,
    borderColor: 6,
    borderRadius: 6,
    paddingLength: 6,
    textColor: 4,
    isEventCapture: 1,
    content: formatQuickActMenuText(card.quickActions, selectedIndex, privacyMaskPublic),
  });

  const qaFooter = new TextContainerProperty({
    containerID: 3,
    containerName: 'qaFooter',
    xPosition: 0,
    yPosition: 252,
    width: 576,
    height: 36,
    borderWidth: 0,
    paddingLength: 4,
    textColor: 2,
    isEventCapture: 0,
    content: pxTruncate('Tap · Review     Scroll · Select     2xTap · Back', 564),
  });

  return new RebuildPageContainer({
    containerTotalNum: 3,
    textObject: [qaHeader, qaMenu, qaFooter],
  });
}

export function formatVoiceCaptureBodyText(params: {
  sourceLabel: string;
  transcript: string;
  pcmBytesCount: number;
  level0to10: number;
  retryReason?: string | null;
}): string {
  const innerWidth = 556;
  if (params.retryReason) {
    return fitLinesWithPretext(
      [
        'Voice unclear — tap to retry or pick preset',
        params.retryReason,
        'No order or message was staged.',
        'e.g. Short 250 ETH  ·  Reply sounds good  ·  Alert 80c',
      ],
      innerWidth,
      6,
    );
  }

  const humanSource =
    params.sourceLabel === 'R1_RING'
      ? 'R1 Ring Mic'
      : params.sourceLabel === 'GLASSES_L'
        ? 'Left Temple Mic'
        : 'Right Temple Mic';

  const filled = Math.max(1, Math.min(12, Math.round((params.level0to10 / 10) * 12)));
  const meter = '━'.repeat(filled) + '─'.repeat(12 - filled);
  const spoken = params.transcript.trim() || 'Speak an order, reply, or odds alert';

  return fitLinesWithPretext(
    [
      `Listening  ·  ${humanSource}`,
      meter,
      spoken,
      'e.g. Short 250 ETH  ·  Reply sounds good  ·  Alert 80c',
    ],
    innerWidth,
    6,
  );
}

export function buildVoiceCapturePage(params: {
  sourceLabel: string;
  transcript: string;
  pcmBytesCount: number;
  level0to10: number;
  retryReason?: string | null;
}): RebuildPageContainer {
  const vcBody = new TextContainerProperty({
    containerID: 1,
    containerName: 'vcBody',
    xPosition: 0,
    yPosition: 8,
    width: 576,
    height: 238,
    borderWidth: 1,
    borderColor: 6,
    borderRadius: 6,
    paddingLength: 6,
    textColor: 4,
    isEventCapture: 1,
    content: formatVoiceCaptureBodyText(params),
  });

  const vcFooter = new TextContainerProperty({
    containerID: 2,
    containerName: 'vcFooter',
    xPosition: 0,
    yPosition: 252,
    width: 576,
    height: 36,
    borderWidth: 0,
    paddingLength: 4,
    textColor: 2,
    isEventCapture: 0,
    content: pxTruncate(
      params.retryReason
        ? 'Tap · Retry Voice          2xTap · Return to Deck'
        : 'Tap · Review Intent          2xTap · Cancel',
      564,
    ),
  });

  return new RebuildPageContainer({
    containerTotalNum: 2,
    textObject: [vcBody, vcFooter],
  });
}

export function buildSafetyConfirmPage(
  proposal: QuickActionProposal,
  receipt?: ExecuteActionReceipt | null,
  options?: { staleReason?: string | null; privacyMaskPublic?: boolean },
): RebuildPageContainer {
  const innerWidth = 556;
  const mask = Boolean(options?.privacyMaskPublic);

  let bodyLines: string[];
  let footerText: string;

  if (receipt) {
    bodyLines = [
      `Confirmed  ·  ${receipt.receiptId}`,
      applyLensPrivacyMask(receipt.headline, mask),
      applyLensPrivacyMask(receipt.detailLine, mask),
      'Testnet Safe Mode  ·  $0 real funds moved',
    ];
    footerText = 'Tap · Return to Deck';
  } else if (options?.staleReason) {
    bodyLines = [
      'Quote Expired  ·  Refresh Required',
      options.staleReason,
      applyLensPrivacyMask(proposal.actionSummary, mask),
      'Tap once to fetch a fresh live quote before confirming',
    ];
    footerText = 'Tap · Refresh Live Quote          2xTap · Cancel';
  } else {
    bodyLines = [
      proposal.confirmTitle,
      applyLensPrivacyMask(proposal.actionSummary, mask),
      ...(proposal.vwapLine ? [applyLensPrivacyMask(proposal.vwapLine, mask)] : []),
      applyLensPrivacyMask(proposal.safetyLine, mask),
      applyLensPrivacyMask(proposal.notifyLine, mask),
    ];
    footerText = 'Tap · Stage Execution          2xTap · Cancel';
  }

  const cfBody = new TextContainerProperty({
    containerID: 1,
    containerName: 'cfBody',
    xPosition: 0,
    yPosition: 8,
    width: 576,
    height: 238,
    borderWidth: 1,
    borderColor: 6,
    borderRadius: 6,
    paddingLength: 6,
    textColor: 4,
    isEventCapture: 1,
    content: fitLinesWithPretext(bodyLines, innerWidth, 6),
  });

  const cfFooter = new TextContainerProperty({
    containerID: 2,
    containerName: 'cfFooter',
    xPosition: 0,
    yPosition: 252,
    width: 576,
    height: 36,
    borderWidth: 0,
    paddingLength: 4,
    textColor: 3,
    isEventCapture: 0,
    content: pxTruncate(footerText, 564),
  });

  return new RebuildPageContainer({
    containerTotalNum: 2,
    textObject: [cfBody, cfFooter],
  });
}

export function formatPendingUndoBodyText(params: {
  proposal: QuickActionProposal;
  remainingSec: number;
  totalSec: number;
  cancelled?: boolean;
  privacyMaskPublic?: boolean;
}): string {
  const innerWidth = 556;
  const mask = Boolean(params.privacyMaskPublic);

  if (params.cancelled) {
    return fitLinesWithPretext(
      [
        'Cancelled — nothing sent',
        applyLensPrivacyMask(params.proposal.actionSummary, mask),
        'Tactile Undo intercepted execution cleanly.',
        'Tap or 2xTap to return to Sightline Deck',
      ],
      innerWidth,
      6,
    );
  }

  const totalDots = Math.max(1, Math.min(8, params.totalSec));
  const litDots = Math.max(0, Math.min(totalDots, params.remainingSec));
  const dots = '●'.repeat(litDots) + '○'.repeat(totalDots - litDots);

  return fitLinesWithPretext(
    [
      `Sending in ${params.remainingSec}s  ·  Tap to Undo   ${dots}`,
      applyLensPrivacyMask(params.proposal.actionSummary, mask),
      params.proposal.vwapLine
        ? applyLensPrivacyMask(params.proposal.vwapLine, mask)
        : applyLensPrivacyMask(params.proposal.safetyLine, mask),
      'Single Tap cancels immediately  ·  2xTap sends now',
    ],
    innerWidth,
    6,
  );
}

export function buildPendingUndoPage(params: {
  proposal: QuickActionProposal;
  remainingSec: number;
  totalSec: number;
  cancelled?: boolean;
  privacyMaskPublic?: boolean;
}): RebuildPageContainer {
  const undoBody = new TextContainerProperty({
    containerID: 1,
    containerName: 'undoBody',
    xPosition: 0,
    yPosition: 8,
    width: 576,
    height: 238,
    borderWidth: 1,
    borderColor: 6,
    borderRadius: 6,
    paddingLength: 6,
    textColor: 4,
    isEventCapture: 1,
    content: formatPendingUndoBodyText(params),
  });

  const undoFooter = new TextContainerProperty({
    containerID: 2,
    containerName: 'undoFooter',
    xPosition: 0,
    yPosition: 252,
    width: 576,
    height: 36,
    borderWidth: 0,
    paddingLength: 4,
    textColor: 3,
    isEventCapture: 0,
    content: pxTruncate(
      params.cancelled
        ? 'Tap · Return to Sightline Deck'
        : 'Tap · Undo Cancel          2xTap · Send Now',
      564,
    ),
  });

  return new RebuildPageContainer({
    containerTotalNum: 2,
    textObject: [undoBody, undoFooter],
  });
}
