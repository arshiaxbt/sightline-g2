export type FeedFilterMode = 'ALL' | 'TELEGRAM' | 'MARKETS';

export type TransportRuntimeMode = 'express-proxy' | 'direct-live-cors';

export type MacroMarketTopic =
  | 'MACRO_RATES'
  | 'CRYPTO_BTC'
  | 'CRYPTO_ETH'
  | 'CRYPTO_SOL'
  | 'CRYPTO_BROAD';

export interface PolymarketSnapshot {
  id: string;
  slug: string;
  question: string;
  shortTitle: string;
  topic: MacroMarketTopic;
  primarySymbol: 'BTC' | 'ETH' | 'SOL' | 'HYPE';
  clobTokenId?: string;
  outcomes: [string, string];
  yesPriceCents: number;
  noPriceCents: number;
  delta24hCents: number;
  low24hCents: number;
  high24hCents: number;
  volume24hUsd: number;
  sparkline: number[];
  historySource?: 'clob-24h' | 'synthetic-fallback';
  source: 'live' | 'fallback';
  url: string;
}

export interface OrderbookImpactPreview {
  symbol: string;
  side: 'LONG' | 'SHORT';
  notionalUsd: number;
  midPriceUsd: number;
  vwapPriceUsd: number;
  spreadBps: number;
  slippageBps: number;
  estLiqDistancePct: number;
  depthSufficient: boolean;
  quotedAtMs: number;
}

export interface HyperliquidPerpSnapshot {
  symbol: string;
  markPx: number;
  midPx: number;
  oraclePx: number;
  prevDayPx: number;
  low24hPx: number;
  high24hPx: number;
  change24hPct: number;
  fundingRateHourlyPct: number;
  dayNtlVlmUsd: number;
  maxLeverage: number;
  szDecimals: number;
  spreadBps: number;
  vwapBuy250: number;
  vwapSell250: number;
  sparkline: number[];
  candleSource?: 'hl-1h-candles' | 'synthetic-fallback';
  source: 'testnet-live' | 'mainnet-readonly' | 'fallback';
}

export type LiquidationRiskTier = 'SAFE' | 'WARN' | 'DANGER';

export interface WatchedWalletPosition {
  coin: string;
  side: 'LONG' | 'SHORT';
  szi: number;
  entryPx: number;
  markPx: number;
  positionValueUsd: number;
  unrealizedPnlUsd: number;
  liquidationPx: number | null;
  liqDistancePct: number | null;
  leverage: number;
  riskTier: LiquidationRiskTier;
}

export interface WatchedWalletSnapshot {
  address: string;
  label?: string;
  accountValueUsd: number;
  totalMarginUsedUsd: number;
  totalNtlPosUsd: number;
  withdrawableUsd: number;
  nearestLiqPct: number | null;
  overallRiskTier: LiquidationRiskTier;
  positions: WatchedWalletPosition[];
  fetchedAt: string;
}

export interface PaperPosition {
  orderId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  notionalUsd: number;
  sizeCoins: number;
  entryPx: number;
  currentPx: number;
  stopLossPx: number;
  stopLossPct: number;
  maxLossUsd: number;
  spreadBps?: number;
  slippageBps?: number;
  unrealizedPnlUsd: number;
  unrealizedPnlPct: number;
  openedAt: string;
  closedAt?: string;
  realizedPnlUsd?: number;
  status: 'OPEN' | 'CLOSED';
  linkedTelegramHandle?: string;
}

export interface PriceAlertRule {
  alertId: string;
  targetType: 'POLYMARKET' | 'HYPERLIQUID';
  symbolOrSlug: string;
  label: string;
  threshold: number;
  direction: 'ABOVE' | 'BELOW';
  createdAt: string;
  triggered: boolean;
}

export interface TelegramReplyEntry {
  replyId: string;
  text: string;
  sentAt: string;
  kind: 'SMART_REPLY' | 'VOICE_REPLY' | 'EXECUTION_RECEIPT';
}

export interface TelegramVipMessage {
  messageId: string;
  chatId: string;
  senderHandle: string;
  senderTitle: string;
  text: string;
  timestamp: string;
  priority: 'URGENT' | 'HIGH' | 'NORMAL';
  linkedPerpSymbol?: string;
  linkedMarketQuery?: string;
  mode: 'sandbox-loopback' | 'live-bot';
  replies: TelegramReplyEntry[];
}

export interface TelegramReplyPayload {
  kind: 'TELEGRAM_REPLY';
  chatId: string;
  recipientHandle: string;
  replyText: string;
  sourceMessageId?: string;
  viaVoice?: boolean;
}

export interface HyperliquidOrderPayload {
  kind: 'HL_TESTNET_ORDER';
  symbol: string;
  side: 'LONG' | 'SHORT';
  notionalUsd: number;
  stopLossPct: number;
  quotedMidPx?: number;
  quotedAtMs?: number;
  notifyTelegramChatId?: string;
  notifyTelegramHandle?: string;
  sourceMessageId?: string;
}

export interface PriceAlertPayload {
  kind: 'PRICE_ALERT';
  targetType: 'POLYMARKET' | 'HYPERLIQUID';
  symbolOrSlug: string;
  label: string;
  threshold: number;
  direction: 'ABOVE' | 'BELOW';
  notifyTelegramChatId?: string;
  notifyTelegramHandle?: string;
}

export interface ClosePositionPayload {
  kind: 'CLOSE_POSITION';
  orderId: string | 'ALL';
  notifyTelegramChatId?: string;
  notifyTelegramHandle?: string;
}

export type ExecuteActionRequest =
  | TelegramReplyPayload
  | HyperliquidOrderPayload
  | PriceAlertPayload
  | ClosePositionPayload;

export interface QuickActionProposal {
  id: string;
  kind: ExecuteActionRequest['kind'] | 'VOICE_TRIGGER';
  shortG2Label: string;
  confirmTitle: string;
  actionSummary: string;
  safetyLine: string;
  notifyLine: string;
  vwapLine?: string;
  quotedAtMs?: number;
  quotedMidPx?: number;
  orderbookPreview?: OrderbookImpactPreview;
  clampedFromUsd?: number;
  payload?: ExecuteActionRequest;
}

export interface PulseCard {
  id: string;
  category: 'catalyst' | 'telegram' | 'market' | 'wallet';
  priority: 'URGENT' | 'HIGH' | 'NORMAL';
  headlineTag: string;
  ageLabel: string;
  primaryQuote: string;
  pmSummary?: {
    label: string;
    yesCents: number;
    deltaCents: number;
    low24hCents?: number;
    high24hCents?: number;
    slug: string;
    source?: 'live' | 'fallback';
  };
  hlSummary?: {
    symbol: string;
    priceUsd: number;
    low24hPx?: number;
    high24hPx?: number;
    spreadBps?: number;
    change24hPct: number;
    fundingHourlyPct: number;
  };
  walletSummary?: {
    addressShort: string;
    label?: string;
    accountValueUsd: number;
    marginUsedUsd: number;
    topCoin: string;
    topSide: 'LONG' | 'SHORT';
    topPnlUsd: number;
    nearestLiqPct: number | null;
    riskTier: LiquidationRiskTier;
  };
  openPositionSummary?: {
    orderId: string;
    side: 'LONG' | 'SHORT';
    notionalUsd: number;
    unrealizedPnlUsd: number;
  };
  sparklineSeries: number[];
  sparklineLabel: string;
  sparklineDeltaLabel: string;
  sparklineLowLabel?: string;
  sparklineHighLabel?: string;
  gaugeRatio: number;
  telegramChatId?: string;
  telegramHandle?: string;
  telegramMessageId?: string;
  quickActions: QuickActionProposal[];
}

export interface ExecuteActionReceipt {
  receiptId: string;
  executedAt: string;
  kind: ExecuteActionRequest['kind'];
  headline: string;
  detailLine: string;
  safetyBadge: string;
  hlOrder?: PaperPosition;
  closedOrders?: PaperPosition[];
  telegramReceipt?: {
    messageId: string;
    mode: 'sandbox-loopback' | 'live-bot';
    recipientHandle: string;
    text: string;
  };
  alertRule?: PriceAlertRule;
}

export interface PairingStatus {
  pairingCode: string;
  pairCommand: string;
  paired: boolean;
  pairedChatId: string | null;
  pairedHandle: string | null;
  botConnected: boolean;
  botUsername: string | null;
  mode: 'sandbox-loopback' | 'live-bot';
}

export interface UserGuardrails {
  defaultNotionalUsd: number;
  maxNotionalUsd: number;
  defaultStopLossPct: number;
  undoWindowSec: number;
  privacyMaskPublic: boolean;
  allowedSenders: string[];
  paperOnlyLocked: true;
}

export interface SignalsBundleResponse {
  fetchedAt: string;
  transportMode?: TransportRuntimeMode;
  feedsStatus: {
    polymarket: 'live' | 'mixed' | 'fallback';
    hyperliquid: 'testnet-live' | 'mainnet-readonly' | 'fallback';
    telegram: 'live-bot' | 'sandbox-loopback';
  };
  guardrails: UserGuardrails;
  watchedWallet: WatchedWalletSnapshot | null;
  cards: PulseCard[];
  polymarket: PolymarketSnapshot[];
  hyperliquid: HyperliquidPerpSnapshot[];
  positions: PaperPosition[];
  alerts: PriceAlertRule[];
  telegramMessages: TelegramVipMessage[];
  auditLog: ExecuteActionReceipt[];
  pairing: PairingStatus;
}

export interface SttResponse {
  ok: boolean;
  transcript: string;
  unrecognized?: boolean;
  reason?: string;
  wavBytesLength: number;
  durationMs: number;
  rmsEnergy: number;
  pcmRmsInt16?: number;
  voiceDetected: boolean;
  engine: 'cloud-whisper' | 'browser-hint' | 'unrecognized-silence';
  proposal?: QuickActionProposal | null;
}
