import {
  AudioEvent,
  AudioInputSource,
  AudioSpeakerRole,
  CreateStartUpPageContainer,
  EventSourceType,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  MenuContainerProperty,
  MenuItemClickEvent,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  Sys_ItemEvent,
  TextContainerProperty,
  TextContainerUpgrade,
  Text_ItemEvent,
  waitForEvenAppBridge,
  type DeviceStatus,
  type EvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { validateG2SimulatorPage } from '../g2/formatter';

export type BridgeRuntimeMode = 'evenhub-native' | 'browser-hud-simulator';

export interface MirroredTextContainer {
  containerID: number;
  containerName: string;
  xPosition: number;
  yPosition: number;
  width: number;
  height: number;
  borderWidth: number;
  borderColor: number;
  borderRadius: number;
  paddingLength: number;
  textColor: number;
  isEventCapture: number;
  content: string;
}

export interface MirroredImageContainer {
  containerID: number;
  containerName: string;
  xPosition: number;
  yPosition: number;
  width: number;
  height: number;
  pngBytes: Uint8Array | null;
}

export interface MirroredHudSnapshot {
  mode: BridgeRuntimeMode;
  startupCreated: boolean;
  containerTotalNum: number;
  textContainers: MirroredTextContainer[];
  imageContainers: MirroredImageContainer[];
  menuItems: Array<{ itemID: number; itemName: string }>;
  micOpen: boolean;
  micSource: AudioInputSource;
  lastShutdownExitMode: number | null;
  batteryPct: number;
  eventTrace: Array<{ at: string; summary: string }>;
}

export class DualModeG2Bridge {
  public readonly mode: BridgeRuntimeMode;
  private readonly nativeBridge: EvenAppBridge | null;
  private readonly eventListeners = new Set<(event: EvenHubEvent) => void>();
  private readonly snapshotListeners = new Set<(snap: MirroredHudSnapshot) => void>();
  private readonly localKV = new Map<string, string>();

  // Serial promise queue for BLE image raw updates (max 1 in-flight transfer)
  private imageTransferChain: Promise<ImageRawDataUpdateResult> = Promise.resolve(
    ImageRawDataUpdateResult.success,
  );

  private state: MirroredHudSnapshot;

  constructor(nativeBridge: EvenAppBridge | null) {
    this.nativeBridge = nativeBridge;
    this.mode = nativeBridge ? 'evenhub-native' : 'browser-hud-simulator';
    this.state = {
      mode: this.mode,
      startupCreated: false,
      containerTotalNum: 0,
      textContainers: [],
      imageContainers: [],
      menuItems: [],
      micOpen: false,
      micSource: AudioInputSource.Glasses,
      lastShutdownExitMode: null,
      batteryPct: 88,
      eventTrace: [],
    };

    if (this.nativeBridge) {
      this.nativeBridge.onEvenHubEvent(ev => {
        this.recordTrace(this.describeEvent(ev));
        for (const cb of this.eventListeners) cb(ev);
      });
      this.nativeBridge.onDeviceStatusChanged((status: DeviceStatus) => {
        if (typeof status.batteryLevel === 'number') {
          this.state.batteryPct = status.batteryLevel;
          this.notifySnapshot();
        }
      });
    }
  }

  static async connect(timeoutMs = 950): Promise<DualModeG2Bridge> {
    const hasFlutterWebView =
      typeof window !== 'undefined' &&
      Boolean((window as unknown as Record<string, unknown>).flutter_inappwebview);

    if (!hasFlutterWebView) {
      return new DualModeG2Bridge(null);
    }

    try {
      const native = await Promise.race<EvenAppBridge | null>([
        waitForEvenAppBridge(),
        new Promise<null>(resolve => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      return new DualModeG2Bridge(native);
    } catch {
      return new DualModeG2Bridge(null);
    }
  }

  getSnapshot(): MirroredHudSnapshot {
    return {
      ...this.state,
      textContainers: this.state.textContainers.map(t => ({ ...t })),
      imageContainers: this.state.imageContainers.map(i => ({ ...i })),
      menuItems: this.state.menuItems.map(m => ({ ...m })),
      eventTrace: [...this.state.eventTrace],
    };
  }

  onSnapshot(cb: (snap: MirroredHudSnapshot) => void): () => void {
    this.snapshotListeners.add(cb);
    cb(this.getSnapshot());
    return () => this.snapshotListeners.delete(cb);
  }

  onEvenHubEvent(cb: (event: EvenHubEvent) => void): () => void {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }

  private notifySnapshot(): void {
    const snap = this.getSnapshot();
    for (const cb of this.snapshotListeners) cb(snap);
  }

  private recordTrace(summary: string): void {
    const at = new Date().toISOString().slice(11, 23);
    this.state.eventTrace.unshift({ at, summary });
    if (this.state.eventTrace.length > 18) {
      this.state.eventTrace.length = 18;
    }
    this.notifySnapshot();
  }

  private describeEvent(ev: EvenHubEvent): string {
    if (ev.audioEvent) return `audioEvent (${ev.audioEvent.audioPcm.byteLength}B PCM)`;
    if (ev.menuItemClickEvent) return `menuItemClickEvent (#${ev.menuItemClickEvent.itemID})`;
    if (ev.sysEvent) {
      const rawType = ev.sysEvent.eventType;
      return `sysEvent (${rawType === undefined ? 'CLICK_EVENT=0' : OsEventTypeList[rawType] ?? rawType})`;
    }
    if (ev.textEvent) {
      const rawType = ev.textEvent.eventType;
      return `textEvent:${ev.textEvent.containerName} (${rawType === undefined ? 'CLICK_EVENT=0' : OsEventTypeList[rawType] ?? rawType})`;
    }
    if (ev.listEvent) {
      return `listEvent:${ev.listEvent.containerName}`;
    }
    return 'evenHubEvent';
  }

  private applyPageToMirror(
    texts?: TextContainerProperty[],
    images?: ImageContainerProperty[],
    menu?: MenuContainerProperty,
    totalNum?: number,
  ): void {
    this.state.containerTotalNum = totalNum ?? (texts?.length ?? 0) + (images?.length ?? 0);
    this.state.textContainers = (texts ?? []).map(t => ({
      containerID: t.containerID ?? 0,
      containerName: t.containerName ?? '',
      xPosition: t.xPosition ?? 0,
      yPosition: t.yPosition ?? 0,
      width: t.width ?? 576,
      height: t.height ?? 48,
      borderWidth: t.borderWidth ?? 0,
      borderColor: t.borderColor ?? 0,
      borderRadius: t.borderRadius ?? 0,
      paddingLength: t.paddingLength ?? 0,
      textColor: t.textColor ?? 4,
      isEventCapture: t.isEventCapture ?? 0,
      content: t.content ?? '',
    }));

    this.state.imageContainers = (images ?? []).map(img => ({
      containerID: img.containerID ?? 0,
      containerName: img.containerName ?? '',
      xPosition: img.xPosition ?? 0,
      yPosition: img.yPosition ?? 0,
      width: img.width ?? 200,
      height: img.height ?? 96,
      pngBytes: null,
    }));

    this.state.menuItems = (menu?.menuItems ?? []).map(m => ({
      itemID: m.itemID ?? 1,
      itemName: m.itemName ?? '',
    }));
  }

  async createStartUpPageContainer(
    container: CreateStartUpPageContainer,
  ): Promise<StartUpPageCreateResult> {
    const check = validateG2SimulatorPage(container);
    if (!check.valid) {
      console.error('[PulseG2] Invalid startup page:', check.errors);
      return StartUpPageCreateResult.invalid;
    }

    this.state.startupCreated = true;
    this.state.lastShutdownExitMode = null;
    this.applyPageToMirror(
      container.textObject,
      container.imageObject,
      container.menuObject,
      container.containerTotalNum,
    );
    this.recordTrace(`createStartUpPageContainer (${container.containerTotalNum} containers)`);

    if (this.nativeBridge) {
      return this.nativeBridge.createStartUpPageContainer(container);
    }
    return StartUpPageCreateResult.success;
  }

  async rebuildPageContainer(container: RebuildPageContainer): Promise<boolean> {
    const check = validateG2SimulatorPage(container);
    if (!check.valid) {
      console.error('[PulseG2] Invalid rebuild page:', check.errors);
      return false;
    }

    this.applyPageToMirror(
      container.textObject,
      container.imageObject,
      container.menuObject,
      container.containerTotalNum,
    );
    this.recordTrace(`rebuildPageContainer (${container.containerTotalNum} containers)`);

    if (this.nativeBridge) {
      return this.nativeBridge.rebuildPageContainer(container);
    }
    return true;
  }

  async textContainerUpgrade(upgrade: TextContainerUpgrade): Promise<boolean> {
    const target = this.state.textContainers.find(
      c => c.containerID === upgrade.containerID && c.containerName === upgrade.containerName,
    );
    if (target && typeof upgrade.content === 'string') {
      target.content = upgrade.content.replace(/[\r\n]+$/, '');
      if (typeof upgrade.textColor === 'number') {
        target.textColor = upgrade.textColor;
      }
      this.notifySnapshot();
    }

    if (this.nativeBridge) {
      return this.nativeBridge.textContainerUpgrade(upgrade);
    }
    return true;
  }

  /**
   * Serializes all `updateImageRawData` transfers via a Promise chain so two BLE image
   * transfers are never in-flight simultaneously (SPEC.md Rule 5).
   */
  async updateImageRawData(data: ImageRawDataUpdate): Promise<ImageRawDataUpdateResult> {
    const runNext = this.imageTransferChain.then(async () => {
      const target = this.state.imageContainers.find(
        img => img.containerID === data.containerID && img.containerName === data.containerName,
      );
      if (target) {
        if (data.imageData instanceof Uint8Array) {
          target.pngBytes = data.imageData;
        } else if (Array.isArray(data.imageData)) {
          target.pngBytes = new Uint8Array(data.imageData);
        }
        this.notifySnapshot();
      }

      if (this.nativeBridge) {
        return this.nativeBridge.updateImageRawData(data);
      }
      return ImageRawDataUpdateResult.success;
    });

    this.imageTransferChain = runNext.catch(() => ImageRawDataUpdateResult.sendFailed);
    return runNext;
  }

  async audioControl(
    isOpen: boolean,
    source: AudioInputSource = AudioInputSource.Glasses,
  ): Promise<boolean> {
    if (isOpen && !this.state.startupCreated) {
      // Hardware rule: startup page must exist before opening G2 glasses mic
      return false;
    }
    this.state.micOpen = isOpen;
    this.state.micSource = source;
    this.recordTrace(`audioControl(${isOpen ? 'OPEN' : 'CLOSE'}, ${source})`);

    if (this.nativeBridge) {
      return this.nativeBridge.audioControl(isOpen, source);
    }
    return true;
  }

  async shutDownPageContainer(exitMode = 1): Promise<boolean> {
    this.state.lastShutdownExitMode = exitMode;
    this.recordTrace(`shutDownPageContainer(${exitMode})`);
    if (this.nativeBridge) {
      return this.nativeBridge.shutDownPageContainer(exitMode);
    }
    return true;
  }

  async setLocalStorage(key: string, value: string): Promise<boolean> {
    this.localKV.set(key, value);
    if (this.nativeBridge) {
      return this.nativeBridge.setLocalStorage(key, value);
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`pulseg2:${key}`, value);
      }
    } catch {
      // Ignore storage sandbox restrictions
    }
    return true;
  }

  async getLocalStorage(key: string): Promise<string> {
    if (this.nativeBridge) {
      return this.nativeBridge.getLocalStorage(key);
    }
    try {
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem(`pulseg2:${key}`) ?? this.localKV.get(key) ?? '';
      }
    } catch {
      // Ignore
    }
    return this.localKV.get(key) ?? '';
  }

  // ── Hardware Gesture Simulation Dispatchers (feeds exact EvenHubEvent wire shapes) ──

  dispatchSimulatedEvent(event: EvenHubEvent): void {
    this.recordTrace(this.describeEvent(event));
    for (const cb of this.eventListeners) {
      cb(event);
    }
  }

  /** Simulates protobuf zero-value quirk: `CLICK_EVENT (0)` arrives with `eventType: undefined`! */
  emitHardwareTap(): void {
    const sys = new Sys_ItemEvent({});
    sys.eventType = undefined;
    this.dispatchSimulatedEvent({ sysEvent: sys });
  }

  emitHardwareDoubleTap(): void {
    this.dispatchSimulatedEvent({
      sysEvent: new Sys_ItemEvent({
        eventType: OsEventTypeList.DOUBLE_CLICK_EVENT,
        eventSource: EventSourceType.TOUCH_EVENT_FROM_GLASSES_R,
      }),
    });
  }

  emitHardwareScrollNext(): void {
    const capture = this.state.textContainers.find(c => c.isEventCapture === 1);
    this.dispatchSimulatedEvent({
      textEvent: new Text_ItemEvent({
        containerID: capture?.containerID ?? 2,
        containerName: capture?.containerName ?? 'card',
        eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT,
      }),
    });
  }

  emitHardwareScrollPrev(): void {
    const capture = this.state.textContainers.find(c => c.isEventCapture === 1);
    this.dispatchSimulatedEvent({
      textEvent: new Text_ItemEvent({
        containerID: capture?.containerID ?? 2,
        containerName: capture?.containerName ?? 'card',
        eventType: OsEventTypeList.SCROLL_TOP_EVENT,
      }),
    });
  }

  emitHardwareLongPressStart(
    source: EventSourceType = EventSourceType.TOUCH_EVENT_FROM_RING,
  ): void {
    this.dispatchSimulatedEvent({
      sysEvent: new Sys_ItemEvent({
        eventType: OsEventTypeList.LONG_PRESS_EVENT,
        eventSource: source,
      }),
    });
  }

  emitHardwareLongPressRelease(
    source: EventSourceType = EventSourceType.TOUCH_EVENT_FROM_RING,
  ): void {
    this.dispatchSimulatedEvent({
      sysEvent: new Sys_ItemEvent({
        eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT,
        eventSource: source,
      }),
    });
  }

  emitHardwareMenuSelect(itemID: number): void {
    this.dispatchSimulatedEvent({
      menuItemClickEvent: new MenuItemClickEvent({ itemID }),
    });
  }

  emitSimulatedPcmFrame(pcmBytes: Uint8Array): void {
    this.dispatchSimulatedEvent({
      audioEvent: new AudioEvent({
        audioPcm: pcmBytes,
        source: AudioInputSource.Glasses,
        direction: 0,
        speakerRole: AudioSpeakerRole.Self,
      }),
    });
  }
}
