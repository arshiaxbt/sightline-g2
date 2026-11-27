import {
  EventSourceType,
  OsEventTypeList,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';

/**
 * Resolves `undefined -> OsEventTypeList.CLICK_EVENT` ONLY when the envelope object itself is present.
 */
export function eventTypeOf(
  envelope?: { eventType?: OsEventTypeList } | null,
): OsEventTypeList | null {
  if (!envelope) return null;
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT;
}

export type NormalizedG2Input =
  | { kind: 'AUDIO_PCM'; pcm: Uint8Array; direction: number | null; speakerRole: string }
  | { kind: 'MENU_ITEM'; itemID: number }
  | { kind: 'DOUBLE_CLICK' }
  | { kind: 'LONG_PRESS_START'; source: EventSourceType }
  | { kind: 'LONG_PRESS_RELEASE'; source: EventSourceType }
  | { kind: 'SCROLL_NEXT' }
  | { kind: 'SCROLL_PREV' }
  | { kind: 'CLICK' }
  | { kind: 'FOREGROUND_ENTER' }
  | { kind: 'FOREGROUND_EXIT' }
  | { kind: 'SYSTEM_EXIT' }
  | { kind: 'IGNORED' };

/**
 * Firmware Lifecycle Hardening:
 * Deduplicates identical `sysEvent` ordinals arriving within `windowMs` (`600ms` default)
 * to prevent BLE double-delivery bursts on physical G2 firmware.
 */
export class SysEventDeduplicator {
  private lastOrdinal: OsEventTypeList | null = null;
  private lastAtMs = 0;
  private readonly windowMs: number;

  constructor(windowMs = 600) {
    this.windowMs = Math.max(0, windowMs);
  }

  shouldDrop(event: EvenHubEvent, nowMs = Date.now()): boolean {
    if (this.windowMs <= 0 || !event.sysEvent) return false;
    const resolved = eventTypeOf(event.sysEvent);
    if (resolved === null || resolved === OsEventTypeList.IMU_DATA_REPORT) return false;
    if (this.lastOrdinal === resolved && nowMs - this.lastAtMs < this.windowMs) {
      return true;
    }
    this.lastOrdinal = resolved;
    this.lastAtMs = nowMs;
    return false;
  }

  reset(): void {
    this.lastOrdinal = null;
    this.lastAtMs = 0;
  }
}

export function classifyEvenHubEvent(event: EvenHubEvent): NormalizedG2Input[] {
  const actions: NormalizedG2Input[] = [];

  if (event.audioEvent?.audioPcm && event.audioEvent.audioPcm.byteLength > 0) {
    actions.push({
      kind: 'AUDIO_PCM',
      pcm: event.audioEvent.audioPcm,
      direction: event.audioEvent.direction ?? null,
      speakerRole: String(event.audioEvent.speakerRole ?? 'unknown'),
    });
  }

  if (event.menuItemClickEvent && typeof event.menuItemClickEvent.itemID === 'number') {
    actions.push({
      kind: 'MENU_ITEM',
      itemID: event.menuItemClickEvent.itemID,
    });
    return actions;
  }

  const sysType = eventTypeOf(event.sysEvent);
  const textType = eventTypeOf(event.textEvent);
  const listType = eventTypeOf(event.listEvent);
  const types = [sysType, textType, listType].filter((t): t is OsEventTypeList => t !== null);

  if (types.length === 0) {
    if (actions.length === 0) actions.push({ kind: 'IGNORED' });
    return actions;
  }

  if (
    types.includes(OsEventTypeList.SYSTEM_EXIT_EVENT) ||
    types.includes(OsEventTypeList.ABNORMAL_EXIT_EVENT)
  ) {
    actions.push({ kind: 'SYSTEM_EXIT' });
    return actions;
  }

  if (types.includes(OsEventTypeList.FOREGROUND_EXIT_EVENT)) {
    actions.push({ kind: 'FOREGROUND_EXIT' });
    return actions;
  }

  if (types.includes(OsEventTypeList.FOREGROUND_ENTER_EVENT)) {
    actions.push({ kind: 'FOREGROUND_ENTER' });
    return actions;
  }

  if (types.every(t => t === OsEventTypeList.IMU_DATA_REPORT)) {
    actions.push({ kind: 'IGNORED' });
    return actions;
  }

  // CRITICAL: Always check DOUBLE_CLICK_EVENT before CLICK_EVENT
  if (types.includes(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
    actions.push({ kind: 'DOUBLE_CLICK' });
    return actions;
  }

  if (types.includes(OsEventTypeList.LONG_PRESS_EVENT)) {
    actions.push({
      kind: 'LONG_PRESS_START',
      source: event.sysEvent?.eventSource ?? EventSourceType.TOUCH_EVENT_FROM_GLASSES_R,
    });
    return actions;
  }

  if (types.includes(OsEventTypeList.LONG_PRESS_RELEASE_EVENT)) {
    actions.push({
      kind: 'LONG_PRESS_RELEASE',
      source: event.sysEvent?.eventSource ?? EventSourceType.TOUCH_EVENT_FROM_GLASSES_R,
    });
    return actions;
  }

  if (types.includes(OsEventTypeList.SCROLL_BOTTOM_EVENT)) {
    actions.push({ kind: 'SCROLL_NEXT' });
    return actions;
  }

  if (types.includes(OsEventTypeList.SCROLL_TOP_EVENT)) {
    actions.push({ kind: 'SCROLL_PREV' });
    return actions;
  }

  if (types.includes(OsEventTypeList.CLICK_EVENT)) {
    actions.push({ kind: 'CLICK' });
    return actions;
  }

  actions.push({ kind: 'IGNORED' });
  return actions;
}
