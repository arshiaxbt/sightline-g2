import { EventSourceType } from '@evenrealities/even_hub_sdk';
import type { DualModeG2Bridge, MirroredHudSnapshot } from '../bridge/g2Bridge';
import { getLocalByoSttKey, setLocalByoSttKey } from '../client/standaloneEngine';
import { formatUsdCompact } from '../domain/intentParser';
import { shortenAddress, WALLET_PRESETS } from '../domain/marketMath';
import type {
  ExecuteActionReceipt,
  ExecuteActionRequest,
  SignalsBundleResponse,
  TransportRuntimeMode,
  UserGuardrails,
} from '../domain/types';
import type { G2ControllerState, PulseG2Controller } from '../g2/controller';
import { renderHudMirrorCanvas } from './hudCanvas';
import {
  createIconEl,
  parseSvgElement,
  renderAmbientSceneSvg,
  renderG2EyewearRigSvg,
  renderR1RingControllerSvg,
  type AmbientLensScene,
  type PulseIconName,
} from './iconsAndRig';

type CompanionTabId = 'feed' | 'markets' | 'telegram' | 'guardrails';

const DOMAIN_SCENARIOS: Array<{
  label: string;
  senderHandle: string;
  linkedPerpSymbol: string;
  linkedMarketQuery: string;
  text: string;
}> = [
  {
    label: 'FOMC Shock → ETH Hedge',
    senderHandle: '@MacroDesk',
    linkedPerpSymbol: 'ETH',
    linkedMarketQuery: 'fed',
    text: 'FOMC hold odds repricing +9¢ on Polymarket while ETH funding spikes — hedge ETH exposure?',
  },
  {
    label: 'ETF Sweep → BTC Long',
    senderHandle: '@HyperliquidWhale',
    linkedPerpSymbol: 'BTC',
    linkedMarketQuery: 'btc',
    text: 'Aggressive BTC perp basis sweep on Hyperliquid alongside spot ETF inflow surge — review long trigger.',
  },
  {
    label: 'SOL Vol → Voice Reply',
    senderHandle: '@DeskRisk',
    linkedPerpSymbol: 'SOL',
    linkedMarketQuery: 'sol',
    text: 'SOL volatility expanding ahead of US close while you are in meeting — hold risk limits or stand down?',
  },
];

const QUICK_VOICE_CHIPS: Array<{ label: string; phrase: string }> = [
  { label: '"Short 250 ETH"', phrase: 'Short 250 ETH perp' },
  { label: '"Reply hedging"', phrase: 'Reply on it hedging 250 ETH' },
  { label: '"Alert 80¢"', phrase: 'Set alert at 80 cents' },
];

const VIP_DESK_HANDLES = ['@MacroDesk', '@HyperliquidWhale', '@DevOpsOnCall', '@DeskRisk'];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function generateSyntheticSpeechPcm16k(durationMs = 420): Uint8Array {
  const samples = Math.floor((16_000 * durationMs) / 1000);
  const buf = new ArrayBuffer(samples * 2);
  const view = new DataView(buf);
  for (let i = 0; i < samples; i++) {
    const t = i / 16_000;
    const envelope = Math.sin((Math.PI * i) / samples);
    const wave = Math.sin(2 * Math.PI * 240 * t) * 0.45 + Math.sin(2 * Math.PI * 480 * t) * 0.25;
    view.setInt16(i * 2, Math.round(wave * envelope * 14000), true);
  }
  return new Uint8Array(buf);
}

export interface CompanionApiHelpers {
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
  executeDirectAction(payload: ExecuteActionRequest): Promise<ExecuteActionReceipt>;
}

export function mountCompanionApp(
  root: HTMLElement,
  bridge: DualModeG2Bridge,
  controller: PulseG2Controller,
  api: CompanionApiHelpers,
): void {
  root.replaceChildren();

  let currentScene: AmbientLensScene = 'studio';
  let activeTab: CompanionTabId = 'feed';
  let sdkDrawerOpen = false;
  let r1PulseActive = false;
  let nativeMirrorExpanded = false;
  let waveformPhase = 0;
  let waveformRaf: number | null = null;
  let activeSpeechRec: { stop: () => void } | null = null;
  let dictatingBrowserSpeech = false;

  let latestHudSnap: MirroredHudSnapshot = bridge.getSnapshot();
  let latestCtrlState: G2ControllerState = controller.getState();

  function flashR1Ring(): void {
    r1PulseActive = true;
    syncR1RingGraphic();
    window.setTimeout(() => {
      r1PulseActive = false;
      syncR1RingGraphic();
    }, 180);
  }

  function startBrowserWebSpeechDictation(): void {
    const SpeechCtor =
      (window as unknown as Record<string, unknown>).SpeechRecognition ||
      (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

    if (typeof SpeechCtor !== 'function') {
      void controller.startVoiceCapture(EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
      return;
    }

    if (dictatingBrowserSpeech && activeSpeechRec) {
      activeSpeechRec.stop();
      dictatingBrowserSpeech = false;
      activeSpeechRec = null;
      void controller.finalizeVoiceToSafetyConfirm();
      return;
    }

    void controller.startVoiceCapture(EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
    try {
      const rec = new (SpeechCtor as new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      })();
      rec.lang = 'en-US';
      rec.interimResults = true;
      let latestSpoken = '';
      rec.onresult = ev => {
        let text = '';
        for (let i = 0; i < ev.results.length; i++) {
          text += ev.results[i][0]?.transcript ?? '';
        }
        latestSpoken = text.trim();
        if (latestSpoken) {
          void controller.setVoiceInterimTranscript(latestSpoken);
        }
      };
      rec.onend = () => {
        dictatingBrowserSpeech = false;
        activeSpeechRec = null;
        if (controller.getState().screen === 'VOICE_CAPTURE') {
          void controller.finalizeVoiceToSafetyConfirm(latestSpoken || undefined);
        }
      };
      rec.start();
      dictatingBrowserSpeech = true;
      activeSpeechRec = rec;
    } catch {
      dictatingBrowserSpeech = false;
      activeSpeechRec = null;
    }
  }

  function triggerVoiceToggle(): void {
    flashR1Ring();
    const cState = controller.getState();
    if (cState.screen === 'VOICE_CAPTURE' && !cState.voiceRetryReason) {
      activeSpeechRec?.stop();
      activeSpeechRec = null;
      dictatingBrowserSpeech = false;
      bridge.emitHardwareLongPressRelease(EventSourceType.TOUCH_EVENT_FROM_RING);
      return;
    }

    bridge.emitHardwareLongPressStart(EventSourceType.TOUCH_EVENT_FROM_RING);
    startBrowserWebSpeechDictation();
  }

  // ── 1. Precision 48px Architectural Top Rail ──
  const topRail = el('header', 'pg2-rail');
  const railLeft = el('div', 'pg2-rail-left');
  const wordmark = el('h1', 'pg2-wordmark');
  wordmark.append(el('span', undefined, 'Sightline'), el('span', 'pg2-g2-chip', 'G2'));
  const railDiv = el('span', 'pg2-rail-divider');
  const linkStatus = el('div', 'pg2-link-status');
  const linkDot = el('span', 'pg2-link-dot');
  const linkText = el('span', undefined, 'Express Proxy · Testnet Safe');
  linkStatus.append(linkDot, linkText);
  railLeft.append(wordmark, railDiv, linkStatus);

  const railCenter = el('div', 'pg2-rail-center');
  const sceneGroup = el('div', 'pg2-segmented');
  sceneGroup.setAttribute('role', 'radiogroup');
  sceneGroup.setAttribute('aria-label', 'Optical lens ambient scene');

  const sceneBtns = new Map<AmbientLensScene, HTMLButtonElement>();
  for (const sc of [
    { id: 'studio' as const, label: 'Studio' },
    { id: 'meeting' as const, label: 'Meeting' },
    { id: 'street' as const, label: 'Street' },
  ]) {
    const btn = el('button', 'pg2-seg-btn', sc.label);
    btn.type = 'button';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', sc.id === currentScene ? 'true' : 'false');
    btn.dataset.scene = sc.id;
    btn.addEventListener('click', () => {
      currentScene = sc.id;
      for (const [k, b] of sceneBtns) {
        b.setAttribute('aria-checked', k === currentScene ? 'true' : 'false');
      }
      ambientHost.replaceChildren(parseSvgElement(renderAmbientSceneSvg(currentScene)));
    });
    sceneBtns.set(sc.id, btn);
    sceneGroup.append(btn);
  }
  railCenter.append(sceneGroup);

  const railRight = el('div', 'pg2-rail-right');
  const kbdHint = el('div', 'pg2-kbd-hint');
  const appendKbd = (key: string, desc: string) => {
    kbdHint.append(el('kbd', undefined, key), el('span', undefined, desc));
  };
  appendKbd('Space', 'Tap');
  appendKbd('↑↓', 'Scroll');
  appendKbd('Esc', 'Back');
  appendKbd('V', 'Mic');

  const themeBtn = el('button', 'pg2-icon-btn');
  themeBtn.type = 'button';
  themeBtn.dataset.testid = 'theme-toggle';
  themeBtn.setAttribute('aria-label', 'Toggle daylight companion theme');
  const syncThemeIcon = () => {
    const isLight = document.documentElement.dataset.theme === 'light';
    themeBtn.replaceChildren(createIconEl(isLight ? 'moon' : 'sun', 15));
  };
  syncThemeIcon();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    syncThemeIcon();
  });

  const sdkBtn = el('button', 'pg2-icon-btn');
  sdkBtn.type = 'button';
  sdkBtn.dataset.testid = 'sdk-drawer-toggle';
  sdkBtn.setAttribute('aria-expanded', 'false');
  sdkBtn.append(createIconEl('terminal', 14), el('span', undefined, 'SDK'));

  railRight.append(kbdHint, themeBtn, sdkBtn);
  topRail.append(railLeft, railCenter, railRight);

  // ── 2. Dual-Context Workspace ──
  const workspace = el('main', 'pg2-workspace');

  const leftStage = el('section', 'pg2-left-stage');
  leftStage.setAttribute('aria-label', 'Sightline G2 Optical Hardware Stage');

  const nativeToggleBtn = el('button', 'pg2-icon-btn');
  nativeToggleBtn.type = 'button';
  nativeToggleBtn.style.display = 'none';
  nativeToggleBtn.append(createIconEl('glasses', 15), el('span', undefined, 'Show Lens Mirror'));
  nativeToggleBtn.addEventListener('click', () => {
    nativeMirrorExpanded = !nativeMirrorExpanded;
    refreshAllViews();
  });

  const stageBar = el('div', 'pg2-stage-bar');
  const stageBarLeft = el('div', 'pg2-stage-bar-left');
  const screenReadout = el('span', 'pg2-screen-readout tabular-nums', 'SIGNAL DECK · 1 / 6');
  screenReadout.setAttribute('aria-live', 'polite');

  const filterSeg = el('div', 'pg2-segmented');
  const filterBtns = new Map<string, HTMLButtonElement>();
  for (const f of [
    { id: 'ALL', itemID: 1, label: 'All' },
    { id: 'TELEGRAM', itemID: 2, label: 'VIP Desk' },
    { id: 'MARKETS', itemID: 3, label: 'Markets' },
  ]) {
    const b = el('button', 'pg2-seg-btn', f.label);
    b.type = 'button';
    b.addEventListener('click', () => bridge.emitHardwareMenuSelect(f.itemID));
    filterBtns.set(f.id, b);
    filterSeg.append(b);
  }
  stageBarLeft.append(screenReadout, filterSeg);

  const stageBarRight = el('div', 'pg2-rail-right');
  const micLivePill = el('span', 'pg2-mic-live-pill');
  micLivePill.style.display = 'none';
  micLivePill.append(createIconEl('mic', 12), el('span', undefined, 'Mic Live'));

  const syncFeedBtn = el('button', 'pg2-icon-btn');
  syncFeedBtn.type = 'button';
  syncFeedBtn.setAttribute('aria-label', 'Sync live feeds');
  syncFeedBtn.append(createIconEl('refresh', 14), el('span', undefined, 'Sync'));
  syncFeedBtn.addEventListener('click', () => bridge.emitHardwareMenuSelect(5));
  stageBarRight.append(micLivePill, syncFeedBtn);
  stageBar.append(stageBarLeft, stageBarRight);

  const g2Outer = el('div', 'pg2-g2-stage-outer');
  const g2Stage = el('div', 'pg2-g2-stage');
  const ambientHost = el('div', 'pg2-g2-ambient');
  ambientHost.appendChild(parseSvgElement(renderAmbientSceneSvg(currentScene)));
  const lensTint = el('div', 'pg2-g2-lens-tint');
  const hudCanvas = el('canvas', 'pg2-hud-canvas');
  hudCanvas.setAttribute('aria-label', 'Even Realities G2 576x288 Optical Waveguide Display');
  const rigOverlay = el('div', 'pg2-g2-rig-overlay');
  rigOverlay.appendChild(parseSvgElement(renderG2EyewearRigSvg()));

  const exitOverlay = el('div', 'pg2-exit-overlay');
  exitOverlay.style.display = 'none';
  const exitCopy = el(
    'div',
    undefined,
    'Foreground exit dialogue invoked on G2 (shutDownPageContainer(1))',
  );
  const resumeBtn = el('button', 'pg2-cta-btn pg2-cta-btn--sm', 'Resume HUD');
  resumeBtn.type = 'button';
  resumeBtn.addEventListener('click', () => {
    void controller.navigateToPulseDeck();
  });
  exitOverlay.append(exitCopy, resumeBtn);

  g2Stage.append(ambientHost, lensTint, hudCanvas, rigOverlay, exitOverlay);
  g2Outer.append(g2Stage);

  const hardwareDeck = el('div', 'pg2-hardware-deck');
  const r1Wrap = el('div', 'pg2-r1-wrap');
  const r1SvgHost = el('div', 'pg2-r1-svg-host');
  const syncR1RingGraphic = () => {
    r1SvgHost.replaceChildren(
      parseSvgElement(
        renderR1RingControllerSvg({
          active: r1PulseActive,
          micLive: latestHudSnap.micOpen,
        }),
      ),
    );
  };
  syncR1RingGraphic();

  const r1Up = el('button', 'pg2-r1-hit pg2-r1-hit--up');
  r1Up.type = 'button';
  r1Up.setAttribute('aria-label', 'R1 Ring Scroll Previous');
  r1Up.addEventListener('click', () => {
    flashR1Ring();
    bridge.emitHardwareScrollPrev();
  });

  const r1Down = el('button', 'pg2-r1-hit pg2-r1-hit--down');
  r1Down.type = 'button';
  r1Down.setAttribute('aria-label', 'R1 Ring Scroll Next');
  r1Down.addEventListener('click', () => {
    flashR1Ring();
    bridge.emitHardwareScrollNext();
  });

  const r1Center = el('button', 'pg2-r1-hit pg2-r1-hit--center');
  r1Center.type = 'button';
  r1Center.setAttribute('aria-label', 'R1 Ring Tap Select');
  r1Center.addEventListener('click', () => {
    flashR1Ring();
    bridge.emitHardwareTap();
  });
  r1Wrap.append(r1SvgHost, r1Up, r1Down, r1Center);

  const keycapsGrid = el('div', 'pg2-keycaps-grid');
  const makeKeycap = (
    icon: PulseIconName,
    label: string,
    sub: string,
    testId: string,
    onClick: () => void,
    isPrimary = false,
  ): HTMLButtonElement => {
    const btn = el('button', isPrimary ? 'pg2-keycap is-primary' : 'pg2-keycap');
    btn.type = 'button';
    btn.dataset.testid = testId;
    const topSpan = el('span', 'pg2-keycap-label');
    topSpan.append(createIconEl(icon, 14), el('span', undefined, label));
    btn.append(topSpan, el('span', 'pg2-keycap-sub', sub));
    btn.addEventListener('click', () => {
      flashR1Ring();
      onClick();
    });
    return btn;
  };

  const keyTap = makeKeycap('tap', 'Tap', 'Select · Space', 'key-tap', () => bridge.emitHardwareTap(), true);
  const keyDouble = makeKeycap('doubleTap', '2× Tap', 'Back · Esc', 'key-double-tap', () =>
    bridge.emitHardwareDoubleTap(),
  );
  const keyPrev = makeKeycap('swipeUp', 'Prev', 'Scroll · ↑', 'key-prev', () =>
    bridge.emitHardwareScrollPrev(),
  );
  const keyNext = makeKeycap('swipeDown', 'Next', 'Scroll · ↓', 'key-next', () =>
    bridge.emitHardwareScrollNext(),
  );
  const keyMic = makeKeycap('mic', 'Mic', 'Voice · V', 'key-mic', triggerVoiceToggle);
  keycapsGrid.append(keyTap, keyDouble, keyPrev, keyNext, keyMic);
  hardwareDeck.append(r1Wrap, keycapsGrid);

  const voiceStrip = el('div', 'pg2-voice-strip');
  const scenarioRow = el('div', 'pg2-scenario-bar');
  scenarioRow.append(el('span', 'pg2-strip-label', 'Scenarios:'));

  for (const sc of DOMAIN_SCENARIOS) {
    const pill = el('button', 'pg2-pill-btn pg2-pill-btn--scenario', sc.label);
    pill.type = 'button';
    pill.addEventListener('click', async () => {
      pill.disabled = true;
      try {
        const { bundle } = await api.injectTelegramAlert({
          senderHandle: sc.senderHandle,
          linkedPerpSymbol: sc.linkedPerpSymbol,
          linkedMarketQuery: sc.linkedMarketQuery,
          text: sc.text,
        });
        await controller.applyUpdatedBundle(bundle, true);
        if (controller.getState().screen !== 'PULSE_DECK') {
          await controller.navigateToPulseDeck();
        }
      } finally {
        pill.disabled = false;
      }
    });
    scenarioRow.append(pill);
  }

  for (const vc of QUICK_VOICE_CHIPS) {
    const chip = el('button', 'pg2-pill-btn', vc.label);
    chip.type = 'button';
    chip.dataset.voicePhrase = vc.phrase;
    chip.addEventListener('click', async () => {
      await controller.startVoiceCapture(EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
      bridge.emitSimulatedPcmFrame(generateSyntheticSpeechPcm16k(340));
      await controller.finalizeVoiceToSafetyConfirm(vc.phrase);
    });
    scenarioRow.append(chip);
  }

  const cmdForm = el('form', 'pg2-cmd-form');
  const cmdInput = el('input', 'pg2-input');
  cmdInput.type = 'text';
  cmdInput.placeholder = 'Speak or type a G2 command, e.g. "Short 250 ETH perp" or "Alert 80c"...';
  cmdInput.setAttribute('aria-label', 'G2 voice command input');

  const dictateBtn = el('button', 'pg2-icon-btn');
  dictateBtn.type = 'button';
  dictateBtn.setAttribute('aria-label', 'Dictate command with browser Web Speech');
  dictateBtn.append(createIconEl('mic', 14), el('span', undefined, 'Dictate'));
  dictateBtn.addEventListener('click', () => startBrowserWebSpeechDictation());

  const cmdSubmit = el('button', 'pg2-cta-btn pg2-cta-btn--sm', 'Send');
  cmdSubmit.type = 'submit';
  cmdForm.append(cmdInput, dictateBtn, cmdSubmit);
  cmdForm.addEventListener('submit', async e => {
    e.preventDefault();
    const val = cmdInput.value.trim();
    if (!val) return;
    cmdInput.value = '';
    await controller.startVoiceCapture(EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
    bridge.emitSimulatedPcmFrame(generateSyntheticSpeechPcm16k(300));
    await controller.finalizeVoiceToSafetyConfirm(val);
  });

  voiceStrip.append(scenarioRow, cmdForm);
  leftStage.append(nativeToggleBtn, stageBar, g2Outer, hardwareDeck, voiceStrip);

  // ── 3. Right Stage: 4-Tab Even App Companion Sheet ──
  const sheet = el('section', 'pg2-companion-sheet');
  sheet.setAttribute('aria-label', 'Sightline Companion');

  const sheetHead = el('div', 'pg2-sheet-head');
  const sheetTitle = el('h2', 'pg2-sheet-title', 'Sightline Companion');
  const sheetMeta = el('span', 'pg2-sheet-meta tabular-nums', 'Live · Testnet');
  sheetHead.append(sheetTitle, sheetMeta);

  const tablist = el('div', 'pg2-tablist');
  tablist.setAttribute('role', 'tablist');
  const tabDefs: Array<{ id: CompanionTabId; label: string; icon: PulseIconName }> = [
    { id: 'feed', label: 'Feed', icon: 'feed' },
    { id: 'markets', label: 'Markets', icon: 'markets' },
    { id: 'telegram', label: 'Telegram', icon: 'telegram' },
    { id: 'guardrails', label: 'Guardrails', icon: 'shield' },
  ];
  const tabButtons = new Map<CompanionTabId, HTMLButtonElement>();
  for (const td of tabDefs) {
    const tb = el('button', 'pg2-tab');
    tb.type = 'button';
    tb.id = `pg2-tab-${td.id}`;
    tb.dataset.tab = td.id;
    tb.setAttribute('role', 'tab');
    tb.setAttribute('aria-selected', td.id === activeTab ? 'true' : 'false');
    tb.setAttribute('aria-controls', `pg2-panel-${td.id}`);
    tb.append(createIconEl(td.icon, 14), el('span', undefined, td.label));
    tb.addEventListener('click', () => {
      activeTab = td.id;
      for (const [k, btn] of tabButtons) {
        btn.setAttribute('aria-selected', k === activeTab ? 'true' : 'false');
      }
      renderSheetBody();
    });
    tabButtons.set(td.id, tb);
    tablist.append(tb);
  }

  const sheetBody = el('div', 'pg2-sheet-body');
  sheetBody.setAttribute('role', 'tabpanel');
  sheet.append(sheetHead, tablist, sheetBody);

  workspace.append(leftStage, sheet);

  // ── 4. Optional SDK Inspector Slide-Over Drawer ──
  const drawerScrim = el('div', 'pg2-scrim');
  drawerScrim.style.display = 'none';
  const drawer = el('aside', 'pg2-drawer');
  drawer.setAttribute('aria-label', 'EvenHub SDK Inspector');
  drawer.style.display = 'none';

  const drawerHead = el('div', 'pg2-sheet-head');
  drawerHead.append(el('h2', 'pg2-sheet-title', 'EvenHub SDK & Transport Inspector'));
  const drawerCloseBtn = el('button', 'pg2-icon-btn');
  drawerCloseBtn.type = 'button';
  drawerCloseBtn.setAttribute('aria-label', 'Close SDK Inspector');
  drawerCloseBtn.appendChild(createIconEl('close', 14));
  drawerHead.append(drawerCloseBtn);

  const drawerBody = el('div', 'pg2-drawer-body');
  drawer.append(drawerHead, drawerBody);

  const setDrawerOpen = (open: boolean) => {
    sdkDrawerOpen = open;
    sdkBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    drawerScrim.style.display = open ? 'block' : 'none';
    drawer.style.display = open ? 'flex' : 'none';
    if (open) {
      renderDrawerContent();
    } else {
      sdkBtn.focus();
    }
  };
  sdkBtn.addEventListener('click', () => setDrawerOpen(!sdkDrawerOpen));
  drawerCloseBtn.addEventListener('click', () => setDrawerOpen(false));
  drawerScrim.addEventListener('click', () => setDrawerOpen(false));

  root.append(topRail, workspace, drawerScrim, drawer);

  window.addEventListener('keydown', e => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      if (e.key === 'Escape' && sdkDrawerOpen) {
        setDrawerOpen(false);
      }
      return;
    }

    if (e.key === ' ') {
      e.preventDefault();
      flashR1Ring();
      bridge.emitHardwareTap();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (sdkDrawerOpen) setDrawerOpen(false);
      else {
        flashR1Ring();
        bridge.emitHardwareDoubleTap();
      }
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      flashR1Ring();
      bridge.emitHardwareScrollPrev();
    } else if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      flashR1Ring();
      bridge.emitHardwareScrollNext();
    } else if (e.key === 'v' || e.key === 'V') {
      e.preventDefault();
      triggerVoiceToggle();
    }
  });

  let copiedCodeFeedback = false;

  function renderSheetBody(): void {
    sheetBody.id = `pg2-panel-${activeTab}`;
    sheetBody.setAttribute('aria-labelledby', `pg2-tab-${activeTab}`);
    sheetBody.replaceChildren();

    const bundle = latestCtrlState.bundle;
    if (!bundle) {
      sheetBody.append(el('div', 'pg2-tag-subtle', 'Connecting live market & Telegram feeds...'));
      return;
    }

    const activeCard = controller.getActiveCard();

    if (activeTab === 'feed') {
      const actionStrip = el('div', 'pg2-action-strip');
      const simBtn = el('button', 'pg2-cta-btn pg2-cta-btn--full');
      simBtn.type = 'button';
      simBtn.dataset.testid = 'simulate-vip-cta';
      simBtn.append(createIconEl('spark', 15), el('span', undefined, 'Simulate VIP Catalyst'));
      simBtn.addEventListener('click', async () => {
        simBtn.disabled = true;
        try {
          const { bundle: updated } = await api.injectTelegramAlert();
          await controller.applyUpdatedBundle(updated, true);
          if (controller.getState().screen !== 'PULSE_DECK') {
            await controller.navigateToPulseDeck();
          }
        } finally {
          simBtn.disabled = false;
        }
      });

      const composerDetails = el('details', 'pg2-accordion');
      composerDetails.append(el('summary', undefined, 'Compose custom VIP signal'));
      const compForm = el('form', 'pg2-stack-form');
      const rowTop = el('div', 'pg2-cmd-form');
      const handleInput = el('input', 'pg2-input');
      handleInput.type = 'text';
      handleInput.value = '@MacroDesk';
      handleInput.setAttribute('aria-label', 'VIP Sender Handle');
      const symSelect = el('select', 'pg2-input');
      symSelect.style.maxWidth = '96px';
      symSelect.setAttribute('aria-label', 'Linked Perp Symbol');
      for (const s of ['ETH', 'BTC', 'SOL', 'HYPE']) {
        const opt = el('option', undefined, s);
        opt.value = s;
        symSelect.append(opt);
      }
      rowTop.append(handleInput, symSelect);

      const msgInput = el('input', 'pg2-input');
      msgInput.type = 'text';
      msgInput.placeholder = 'Custom catalyst alert to push onto G2 lens...';
      msgInput.setAttribute('aria-label', 'Custom VIP message');
      const pushCustomBtn = el('button', 'pg2-cta-btn pg2-cta-btn--sm', 'Push to G2 Lens');
      pushCustomBtn.type = 'submit';
      compForm.append(rowTop, msgInput, pushCustomBtn);
      compForm.addEventListener('submit', async e => {
        e.preventDefault();
        const txt = msgInput.value.trim();
        if (!txt) return;
        const { bundle: updated } = await api.injectTelegramAlert({
          senderHandle: handleInput.value.trim() || '@MacroDesk',
          linkedPerpSymbol: symSelect.value,
          linkedMarketQuery: symSelect.value.toLowerCase(),
          text: txt,
        });
        msgInput.value = '';
        composerDetails.open = false;
        await controller.applyUpdatedBundle(updated, true);
        if (controller.getState().screen !== 'PULSE_DECK') {
          await controller.navigateToPulseDeck();
        }
      });
      composerDetails.append(compForm);

      actionStrip.append(simBtn, composerDetails);
      sheetBody.append(actionStrip);

      if (bundle.auditLog.length > 0) {
        const latest = bundle.auditLog[0];
        const callout = el('div', 'pg2-receipt-callout');
        const eye = el('div', 'pg2-receipt-eyebrow tabular-nums');
        eye.append(
          el('span', undefined, 'Latest Sightline Execution Receipt'),
          el('span', undefined, latest.receiptId),
        );
        callout.append(
          eye,
          el('div', 'pg2-row-copy tabular-nums', latest.headline),
          el('div', 'pg2-tag-subtle tabular-nums', latest.detailLine),
        );
        sheetBody.append(callout);
      }

      const streamList = el('div', 'pg2-hairline-list');
      for (const msg of bundle.telegramMessages.slice(0, 8)) {
        const isFocused = activeCard?.telegramMessageId === msg.messageId;
        const row = el(
          'article',
          isFocused ? 'pg2-feed-row is-focused-on-lens' : 'pg2-feed-row',
        );
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-label', `Focus ${msg.senderHandle} signal on G2 lens`);

        const meta = el('div', 'pg2-row-meta');
        const senderGrp = el('div', 'pg2-sender-group');
        if (msg.priority === 'URGENT') {
          senderGrp.append(el('span', 'pg2-urgent-dot'));
        }
        senderGrp.append(
          el('span', 'pg2-sender-handle', msg.senderHandle),
          el('span', 'pg2-sender-role', msg.senderTitle),
        );

        const rightTag = isFocused
          ? el('span', 'pg2-tag-lens', 'On Lens')
          : el('span', 'pg2-tag-subtle', msg.mode === 'live-bot' ? 'Live TG' : 'Loopback');
        meta.append(senderGrp, rightTag);

        row.append(meta, el('div', 'pg2-row-copy', msg.text));

        for (const rep of msg.replies.slice(0, 2)) {
          row.append(
            el('div', 'pg2-thread-reply tabular-nums', `${rep.text} · ${rep.replyId}`),
          );
        }

        const focusHandler = () => {
          void controller.focusSymbolOrMarket({ messageId: msg.messageId });
        };
        row.addEventListener('click', focusHandler);
        row.addEventListener('keydown', ev => {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            focusHandler();
          }
        });
        streamList.append(row);
      }
      sheetBody.append(streamList);
      return;
    }

    if (activeTab === 'markets') {
      // Section 0: Read-Only Live 0x... Hyperliquid Wallet Liquidation Watch!
      const walletSec = el('div', 'pg2-engraved-card');
      const wHead = el('div', 'pg2-row-meta');
      wHead.append(
        el('h3', 'pg2-section-label', 'Live Hyperliquid Wallet Liquidation Watch'),
        el('span', 'pg2-tag-subtle', 'Read-Only'),
      );
      walletSec.append(wHead);

      const presetRow = el('div', 'pg2-btn-row');
      for (const preset of WALLET_PRESETS) {
        const chip = el('button', 'pg2-pill-btn', preset.label);
        chip.type = 'button';
        chip.dataset.walletPreset = preset.address;
        chip.addEventListener('click', async () => {
          chip.disabled = true;
          try {
            const { bundle: updated } = await api.setWatchedWallet(preset.address, preset.label);
            await controller.applyUpdatedBundle(updated, true);
            await controller.focusSymbolOrMarket({ wallet: true });
          } finally {
            chip.disabled = false;
          }
        });
        presetRow.append(chip);
      }
      walletSec.append(presetRow);

      const wForm = el('form', 'pg2-cmd-form');
      const wInput = el('input', 'pg2-input');
      wInput.type = 'text';
      wInput.placeholder = '0x... Hyperliquid wallet address';
      wInput.value = bundle.watchedWallet?.address ?? '';
      wInput.setAttribute('aria-label', 'Hyperliquid 0x wallet address');
      const wWatchBtn = el('button', 'pg2-cta-btn pg2-cta-btn--sm', 'Watch');
      wWatchBtn.type = 'submit';
      wForm.append(wInput, wWatchBtn);

      if (bundle.watchedWallet) {
        const wClearBtn = el('button', 'pg2-icon-btn', 'Clear');
        wClearBtn.type = 'button';
        wClearBtn.addEventListener('click', async () => {
          const { bundle: updated } = await api.setWatchedWallet(null);
          await controller.applyUpdatedBundle(updated, true);
        });
        wForm.append(wClearBtn);
      }

      wForm.addEventListener('submit', async e => {
        e.preventDefault();
        const addr = wInput.value.trim();
        if (!addr) return;
        const { bundle: updated } = await api.setWatchedWallet(addr);
        await controller.applyUpdatedBundle(updated, true);
        await controller.focusSymbolOrMarket({ wallet: true });
      });
      walletSec.append(wForm);

      if (bundle.watchedWallet) {
        const ww = bundle.watchedWallet;
        const badgeCls =
          ww.overallRiskTier === 'DANGER'
            ? 'pg2-risk-badge pg2-risk-badge--danger'
            : ww.overallRiskTier === 'WARN'
              ? 'pg2-risk-badge pg2-risk-badge--warn'
              : 'pg2-risk-badge pg2-risk-badge--safe';
        const liqTxt =
          ww.nearestLiqPct !== null
            ? `Nearest Liq ${ww.nearestLiqPct.toFixed(1)}% (${ww.overallRiskTier})`
            : 'SAFE · Unleveraged';

        const summaryRow = el('div', 'pg2-row-meta tabular-nums');
        summaryRow.append(
          el(
            'span',
            'pg2-kv-val',
            `${ww.label || shortenAddress(ww.address)} · Eq ${formatUsdCompact(ww.accountValueUsd)} · Margin ${formatUsdCompact(ww.totalMarginUsedUsd)}`,
          ),
          el('span', badgeCls, liqTxt),
        );
        walletSec.append(summaryRow);
      }
      sheetBody.append(walletSec);

      // Section A: Polymarket 24h CLOB Catalysts
      const pmSec = el('div');
      const pmHead = el('div', 'pg2-section-head');
      pmHead.append(
        el('h3', 'pg2-section-label', 'Polymarket 24h CLOB Catalysts'),
        el('span', 'pg2-tag-subtle', 'Click to project on G2'),
      );
      pmSec.append(pmHead);

      const pmList = el('div', 'pg2-hairline-list');
      for (const m of bundle.polymarket.slice(0, 5)) {
        const isFocused =
          activeCard?.id === `card-mkt-${m.id}` || activeCard?.pmSummary?.slug === m.slug;
        const row = el('div', isFocused ? 'pg2-pm-row is-focused-on-lens' : 'pg2-pm-row');
        row.tabIndex = 0;

        const top = el('div', 'pg2-row-meta');
        const titleSpan = el('span', 'pg2-row-copy', m.shortTitle);
        titleSpan.style.fontWeight = '500';
        const oddsSpan = el(
          'span',
          'pg2-sender-handle pg2-pos-text tabular-nums',
          `YES ${m.yesPriceCents.toFixed(1)}¢`,
        );
        top.append(titleSpan, oddsSpan);

        const track = el('div', 'pg2-pm-bar-track');
        const fill = el('div', 'pg2-pm-bar-fill');
        fill.style.width = `${Math.min(100, Math.max(2, m.yesPriceCents))}%`;
        track.append(fill);

        const sub = el('div', 'pg2-row-meta tabular-nums');
        const rangeStr = `24h ${m.low24hCents.toFixed(0)}¢–${m.high24hCents.toFixed(0)}¢ · $${(m.volume24hUsd / 1_000_000).toFixed(2)}M`;
        const deltaStr = `${m.delta24hCents >= 0 ? '+' : ''}${m.delta24hCents.toFixed(1)}¢`;
        const deltaSpan = el(
          'span',
          m.delta24hCents >= 0 ? 'pg2-tag-subtle pg2-pos-text' : 'pg2-tag-subtle pg2-neg-text',
          deltaStr,
        );
        const leftMeta = el(
          'span',
          'pg2-tag-subtle',
          m.source === 'fallback' ? `${rangeStr} · DEMO BENCHMARK` : rangeStr,
        );
        sub.append(leftMeta, deltaSpan);

        row.append(top, track, sub);
        row.addEventListener('click', () => {
          void controller.focusSymbolOrMarket({ marketId: m.id, slug: m.slug });
        });
        pmList.append(row);
      }
      pmSec.append(pmList);

      // Section B: Hyperliquid Perps + L2 Spread
      const hlSec = el('div');
      const hlHead = el('div', 'pg2-section-head');
      hlHead.append(
        el('h3', 'pg2-section-label', 'Hyperliquid Perps & L2 Book'),
        el('span', 'pg2-tag-subtle', bundle.feedsStatus.hyperliquid),
      );
      hlSec.append(hlHead);

      const tbl = el('table', 'pg2-table tabular-nums');
      const thead = el('thead');
      const hr = el('tr');
      for (const h of ['Perp', 'Mid', '24h', 'Spread']) {
        hr.append(el('th', undefined, h));
      }
      thead.append(hr);
      const tbody = el('tbody');
      for (const p of bundle.hyperliquid.slice(0, 5)) {
        const isFocused = activeCard?.hlSummary?.symbol === p.symbol;
        const tr = el('tr', isFocused ? 'is-focused-on-lens' : '');
        tr.append(
          el('td', undefined, `${p.symbol}-PERP`),
          el('td', undefined, formatUsdCompact(p.midPx)),
          el(
            'td',
            p.change24hPct >= 0 ? 'pg2-pos-text' : 'pg2-neg-text',
            `${p.change24hPct >= 0 ? '+' : ''}${p.change24hPct.toFixed(2)}%`,
          ),
          el('td', undefined, `${p.spreadBps.toFixed(1)} bps`),
        );
        tr.addEventListener('click', () => {
          void controller.focusSymbolOrMarket({ symbol: p.symbol });
        });
        tbody.append(tr);
      }
      tbl.append(thead, tbody);
      hlSec.append(tbl);

      // Section C: Open Testnet Hedges
      const posSec = el('div');
      const posHead = el('div', 'pg2-section-head');
      posHead.append(
        el('h3', 'pg2-section-label', `Open Testnet Hedges (${bundle.positions.length})`),
      );
      if (bundle.positions.length > 1) {
        const flatAllBtn = el('button', 'pg2-ghost-danger-btn', 'Flatten All');
        flatAllBtn.type = 'button';
        flatAllBtn.addEventListener('click', async () => {
          await api.executeDirectAction({
            kind: 'CLOSE_POSITION',
            orderId: 'ALL',
            notifyTelegramHandle: '@MacroDesk',
          });
          bridge.emitHardwareMenuSelect(5);
        });
        posHead.append(flatAllBtn);
      }
      posSec.append(posHead);

      if (bundle.positions.length === 0) {
        posSec.append(
          el(
            'div',
            'pg2-tag-subtle',
            'No open paper hedges — Tap G2 or click "Short 250 ETH" to preview 2-step VWAP execution.',
          ),
        );
      } else {
        const posWrap = el('div', 'pg2-action-strip');
        for (const pos of bundle.positions) {
          const card = el('div', 'pg2-position-row tabular-nums');
          const info = el('div');
          info.append(
            el(
              'div',
              'pg2-sender-handle',
              `${pos.side} $${pos.notionalUsd} ${pos.symbol} @ ${formatUsdCompact(pos.entryPx)}`,
            ),
            el(
              'div',
              'pg2-tag-subtle',
              `SL ${formatUsdCompact(pos.stopLossPx)} · uPnL ${pos.unrealizedPnlUsd >= 0 ? '+' : ''}$${pos.unrealizedPnlUsd.toFixed(2)}`,
            ),
          );
          const closeBtn = el('button', 'pg2-ghost-danger-btn', 'Close');
          closeBtn.type = 'button';
          closeBtn.addEventListener('click', async () => {
            closeBtn.disabled = true;
            try {
              await api.executeDirectAction({
                kind: 'CLOSE_POSITION',
                orderId: pos.orderId,
                notifyTelegramHandle: pos.linkedTelegramHandle || '@MacroDesk',
              });
              bridge.emitHardwareMenuSelect(5);
            } finally {
              closeBtn.disabled = false;
            }
          });
          card.append(info, closeBtn);
          posWrap.append(card);
        }
        posSec.append(posWrap);
      }

      sheetBody.append(pmSec, hlSec, posSec);
      return;
    }

    if (activeTab === 'telegram') {
      const pairCard = el('div', 'pg2-engraved-card');
      pairCard.append(
        el('div', 'pg2-section-label', 'Zero-OAuth Device Link'),
        el('div', 'pg2-pair-code-large tabular-nums', bundle.pairing.pairingCode),
      );

      const btnRow = el('div', 'pg2-btn-row');
      const copyBtn = el('button', 'pg2-cta-btn pg2-cta-btn--sm');
      copyBtn.type = 'button';
      copyBtn.append(
        createIconEl(copiedCodeFeedback ? 'check' : 'copy', 14),
        el('span', undefined, copiedCodeFeedback ? 'Copied' : 'Copy Code'),
      );
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard?.writeText(bundle.pairing.pairCommand);
        } catch {
          // Ignore clipboard restriction
        }
        copiedCodeFeedback = true;
        renderSheetBody();
        window.setTimeout(() => {
          copiedCodeFeedback = false;
          if (activeTab === 'telegram') renderSheetBody();
        }, 1800);
      });

      const rotBtn = el('button', 'pg2-icon-btn');
      rotBtn.type = 'button';
      rotBtn.append(createIconEl('refresh', 14), el('span', undefined, 'Rotate'));
      rotBtn.addEventListener('click', () => {
        void api.rotatePairCode();
      });

      btnRow.append(copyBtn, rotBtn);
      pairCard.append(
        btnRow,
        el(
          'div',
          'pg2-tag-subtle tabular-nums',
          `Send ${bundle.pairing.pairCommand} to your Telegram bot — or use Feed sandbox instantly.`,
        ),
      );

      const kv = el('div', 'pg2-kv-grid');
      const c1 = el('div');
      c1.append(
        el('div', 'pg2-kv-label', 'Bridge Mode'),
        el(
          'div',
          'pg2-kv-val',
          bundle.pairing.mode === 'live-bot' ? 'Live Telegram Bot' : 'Loopback Sandbox',
        ),
      );
      const c2 = el('div');
      c2.append(
        el('div', 'pg2-kv-label', 'Paired Channel'),
        el('div', 'pg2-kv-val', bundle.pairing.pairedHandle ?? 'Sandbox Default'),
      );
      kv.append(c1, c2);

      const botAcc = el('details', 'pg2-accordion');
      botAcc.append(el('summary', undefined, 'Optional: Connect Live Bot Token (RAM-Only)'));
      const bForm = el('form', 'pg2-stack-form');
      const tokIn = el('input', 'pg2-input');
      tokIn.type = 'password';
      tokIn.autocomplete = 'off';
      tokIn.placeholder = '123456789:AA... (held strictly in server RAM)';
      tokIn.setAttribute('aria-label', 'Telegram Bot Token');
      const chatIn = el('input', 'pg2-input');
      chatIn.type = 'text';
      chatIn.placeholder = 'Optional numeric chat_id';
      chatIn.setAttribute('aria-label', 'Telegram Chat ID');
      const statusLine = el('div', 'pg2-tag-subtle', 'Tokens are never logged or written to disk.');
      const subBtn = el('button', 'pg2-cta-btn pg2-cta-btn--sm', 'Connect Bot');
      subBtn.type = 'submit';
      bForm.append(tokIn, chatIn, subBtn, statusLine);
      bForm.addEventListener('submit', async e => {
        e.preventDefault();
        const t = tokIn.value.trim();
        if (!t) return;
        statusLine.textContent = 'Verifying via api.telegram.org/getMe...';
        const res = await api.connectTelegramToken(t, chatIn.value.trim() || undefined);
        tokIn.value = '';
        statusLine.textContent = res.ok
          ? 'Connected live Telegram Bot in RAM.'
          : res.error ?? 'Connection failed.';
      });
      botAcc.append(bForm);

      sheetBody.append(pairCard, kv, botAcc);
      return;
    }

    // Tab 4: Guardrails (Max Notional + Stop-Loss + Public Privacy Mask + Tactile Undo + BYO Whisper Key)
    const gr = bundle.guardrails;
    const capCard = el('div', 'pg2-engraved-card');
    const capHead = el('div', 'pg2-row-meta');
    capHead.append(
      el('span', 'pg2-section-label', 'Max Notional per G2 Order'),
      el('span', 'pg2-sender-handle tabular-nums', `$${gr.maxNotionalUsd}`),
    );
    const slider = el('input', 'pg2-slider');
    slider.type = 'range';
    slider.min = '50';
    slider.max = '2500';
    slider.step = '50';
    slider.value = String(gr.maxNotionalUsd);
    slider.setAttribute('aria-label', 'Maximum notional order cap in USD');
    const capValSpan = capHead.lastElementChild as HTMLElement;
    slider.addEventListener('input', () => {
      capValSpan.textContent = `$${slider.value}`;
    });
    slider.addEventListener('change', async () => {
      const nextMax = Number(slider.value);
      const nextDef = Math.min(gr.defaultNotionalUsd, nextMax);
      const { bundle: updated } = await api.updateGuardrails({
        maxNotionalUsd: nextMax,
        defaultNotionalUsd: nextDef,
      });
      await controller.applyUpdatedBundle(updated, false);
    });
    capCard.append(
      capHead,
      slider,
      el(
        'div',
        'pg2-tag-subtle tabular-nums',
        `Default size: $${gr.defaultNotionalUsd} · Orders above $${gr.maxNotionalUsd} clamp automatically.`,
      ),
    );

    // Public Privacy Mask Toggle ($••• on G2 Lens)
    const privRow = el('label', 'pg2-toggle-row');
    const privChk = el('input');
    privChk.type = 'checkbox';
    privChk.checked = Boolean(gr.privacyMaskPublic);
    privChk.dataset.testid = 'privacy-mask-toggle';
    privChk.addEventListener('change', async () => {
      const { bundle: updated } = await api.updateGuardrails({
        privacyMaskPublic: privChk.checked,
      });
      await controller.applyUpdatedBundle(updated, false);
    });
    privRow.append(
      el('span', 'pg2-sender-handle', 'Public Privacy Mask ($••• on G2 Lens)'),
      privChk,
    );

    // Tactile Undo Window Selector (0s / 3s / 5s)
    const undoBlock = el('div', 'pg2-action-strip');
    undoBlock.append(el('div', 'pg2-section-label', 'Tactile Undo Window (Post-Confirm)'));
    const undoSeg = el('div', 'pg2-segmented');
    for (const sec of [0, 3, 5]) {
      const b = el(
        'button',
        gr.undoWindowSec === sec ? 'pg2-seg-btn is-active tabular-nums' : 'pg2-seg-btn tabular-nums',
        sec === 0 ? '0s (Instant)' : `${sec}s Undo`,
      );
      b.type = 'button';
      b.addEventListener('click', async () => {
        const { bundle: updated } = await api.updateGuardrails({ undoWindowSec: sec });
        await controller.applyUpdatedBundle(updated, false);
      });
      undoSeg.append(b);
    }
    undoBlock.append(undoSeg);

    // Auto Stop-Loss Distance
    const slBlock = el('div', 'pg2-action-strip');
    slBlock.append(el('div', 'pg2-section-label', 'Auto Stop-Loss Distance'));
    const slSeg = el('div', 'pg2-segmented');
    for (const pct of [1, 2, 2.5, 5]) {
      const b = el(
        'button',
        gr.defaultStopLossPct === pct
          ? 'pg2-seg-btn is-active tabular-nums'
          : 'pg2-seg-btn tabular-nums',
        `${pct}%`,
      );
      b.type = 'button';
      b.addEventListener('click', async () => {
        const { bundle: updated } = await api.updateGuardrails({ defaultStopLossPct: pct });
        await controller.applyUpdatedBundle(updated, false);
      });
      slSeg.append(b);
    }
    slBlock.append(slSeg);

    // Optional BYO Groq / OpenAI Whisper STT Key (Browser localStorage only)
    const sttCard = el('div', 'pg2-engraved-card');
    sttCard.append(el('div', 'pg2-section-label', 'BYO Whisper STT Key (Local Browser Only)'));
    const sttForm = el('form', 'pg2-cmd-form');
    const sttIn = el('input', 'pg2-input');
    sttIn.type = 'password';
    sttIn.autocomplete = 'off';
    sttIn.placeholder = getLocalByoSttKey()
      ? 'Key saved locally (enter new gsk_... / sk-... or clear)'
      : 'Optional Groq gsk_... or OpenAI sk-... key';
    sttIn.setAttribute('aria-label', 'BYO Whisper API Key');
    const sttSave = el('button', 'pg2-cta-btn pg2-cta-btn--sm', 'Save');
    sttSave.type = 'submit';
    sttForm.append(sttIn, sttSave);
    const sttNote = el(
      'div',
      'pg2-tag-subtle',
      getLocalByoSttKey()
        ? 'Local Whisper key active (stored strictly in localStorage).'
        : 'Silent or unrecognized PCM never triggers a synthetic order.',
    );
    sttForm.addEventListener('submit', e => {
      e.preventDefault();
      setLocalByoSttKey(sttIn.value);
      sttIn.value = '';
      renderSheetBody();
    });
    sttCard.append(sttForm, sttNote);

    // VIP Sender Allowlist
    const allowBlock = el('div');
    allowBlock.append(el('div', 'pg2-section-label', 'VIP Sender Allowlist'));
    for (const handle of VIP_DESK_HANDLES) {
      const row = el('label', 'pg2-toggle-row');
      const chk = el('input');
      chk.type = 'checkbox';
      chk.checked = gr.allowedSenders.includes(handle);
      chk.addEventListener('change', async () => {
        const set = new Set(gr.allowedSenders);
        if (chk.checked) set.add(handle);
        else if (set.size > 1) set.delete(handle);
        else {
          chk.checked = true;
          return;
        }
        const { bundle: updated } = await api.updateGuardrails({
          allowedSenders: Array.from(set),
        });
        await controller.applyUpdatedBundle(updated, false);
      });
      row.append(el('span', 'pg2-sender-handle', handle), chk);
      allowBlock.append(row);
    }

    sheetBody.append(capCard, privRow, undoBlock, slBlock, sttCard, allowBlock);
  }

  function renderDrawerContent(): void {
    if (!sdkDrawerOpen) return;
    drawerBody.replaceChildren();

    const bundle = latestCtrlState.bundle;
    const tMode = api.getTransportMode();
    const hwSec = el('div', 'pg2-engraved-card tabular-nums');
    hwSec.append(
      el('div', 'pg2-section-label', 'Hardware & Transport Telemetry'),
      el(
        'div',
        'pg2-kv-val',
        `Bridge: ${latestHudSnap.mode === 'evenhub-native' ? 'EvenHub Native WebView' : '576×288 Optical Simulator'}`,
      ),
      el(
        'div',
        'pg2-kv-val',
        `Transport: ${tMode === 'express-proxy' ? 'Express Proxy' : 'Direct Live CORS'}`,
      ),
      el('div', 'pg2-kv-val', `Active Screen: ${latestCtrlState.screen}`),
      el('div', 'pg2-kv-val', `Containers: ${latestHudSnap.containerTotalNum} / 4 (Simulator Cap)`),
      el('div', 'pg2-kv-val', 'Image Container: 200×100 4-bit 2x Sparkline PNG'),
      el('div', 'pg2-kv-val', `Safety: 1s Tap Lock · 10s Quote TTL · ${bundle?.guardrails.undoWindowSec ?? 5}s Undo`),
    );
    drawerBody.append(hwSec);

    if (bundle) {
      const feedSec = el('div', 'pg2-engraved-card tabular-nums');
      feedSec.append(
        el('div', 'pg2-section-label', 'Upstream Feed Health'),
        el('div', 'pg2-kv-val', `Polymarket Gamma+CLOB: ${bundle.feedsStatus.polymarket}`),
        el('div', 'pg2-kv-val', `Hyperliquid Candles+L2: ${bundle.feedsStatus.hyperliquid}`),
        el('div', 'pg2-kv-val', `Telegram Bridge: ${bundle.feedsStatus.telegram}`),
      );
      drawerBody.append(feedSec);

      const auditSec = el('div');
      auditSec.append(
        el('div', 'pg2-section-label', `Execution Audit Receipts (${bundle.auditLog.length})`),
      );
      const traceReceipts = el('div', 'pg2-trace-box tabular-nums');
      if (bundle.auditLog.length === 0) {
        traceReceipts.append(el('div', undefined, 'No write receipts recorded in this session yet.'));
      } else {
        for (const r of bundle.auditLog.slice(0, 10)) {
          traceReceipts.append(el('div', undefined, `${r.receiptId} · ${r.headline}`));
        }
      }
      auditSec.append(traceReceipts);
      drawerBody.append(auditSec);
    }

    const bleSec = el('div');
    bleSec.append(el('div', 'pg2-section-label', 'EvenHub BLE / SDK Event Trace'));
    const bleBox = el('div', 'pg2-trace-box tabular-nums');
    for (const tr of latestHudSnap.eventTrace) {
      bleBox.append(el('div', undefined, `[${tr.at}] ${tr.summary}`));
    }
    bleSec.append(bleBox);
    drawerBody.append(bleSec);
  }

  function syncWaveformLoop(): void {
    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (latestHudSnap.micOpen && !prefersReduced) {
      if (waveformRaf === null) {
        const tick = () => {
          if (!latestHudSnap.micOpen) {
            waveformRaf = null;
            return;
          }
          waveformPhase += 0.22;
          renderHudMirrorCanvas(
            hudCanvas,
            latestHudSnap,
            latestCtrlState.lastSparkPixels,
            waveformPhase,
          );
          waveformRaf = window.requestAnimationFrame(tick);
        };
        waveformRaf = window.requestAnimationFrame(tick);
      }
    } else if (waveformRaf !== null) {
      window.cancelAnimationFrame(waveformRaf);
      waveformRaf = null;
    }
  }

  function refreshAllViews(): void {
    renderHudMirrorCanvas(
      hudCanvas,
      latestHudSnap,
      latestCtrlState.lastSparkPixels,
      waveformPhase,
    );
    syncWaveformLoop();
    syncR1RingGraphic();

    const isNative = latestHudSnap.mode === 'evenhub-native';
    const transportLabel =
      api.getTransportMode() === 'express-proxy' ? 'Express Proxy' : 'Direct Live CORS';
    const isNarrowMobile = typeof window !== 'undefined' && window.innerWidth <= 640;
    linkText.textContent = isNative
      ? `EvenHub Native · ${transportLabel}`
      : isNarrowMobile
        ? `${transportLabel} · Safe`
        : `${transportLabel} · R1 Ring · Testnet Safe`;

    nativeToggleBtn.style.display = isNative ? 'inline-flex' : 'none';
    const hideMirror = isNative && !nativeMirrorExpanded;
    stageBar.style.display = hideMirror ? 'none' : 'flex';
    g2Outer.style.display = hideMirror ? 'none' : 'flex';
    hardwareDeck.style.display = hideMirror ? 'none' : 'flex';

    const cards = controller.getFilteredCards();
    const screenNames: Record<G2ControllerState['screen'], string> = {
      PULSE_DECK: `SIGNAL DECK · ${latestCtrlState.selectedCardIndex + 1} / ${Math.max(1, cards.length)}`,
      QUICK_ACT: 'QUICK ACT',
      VOICE_CAPTURE: 'VOICE CAPTURE',
      SAFETY_CONFIRM: '2-STEP CONFIRM',
      PENDING_UNDO: `TACTILE UNDO · ${latestCtrlState.undoRemainingSec}S`,
    };
    screenReadout.textContent = screenNames[latestCtrlState.screen];

    for (const [fid, btn] of filterBtns) {
      btn.classList.toggle('is-active', latestCtrlState.filter === fid);
    }

    micLivePill.style.display = latestHudSnap.micOpen ? 'inline-flex' : 'none';
    keyMic.classList.toggle('is-mic-live', latestHudSnap.micOpen);
    exitOverlay.style.display = latestHudSnap.lastShutdownExitMode !== null ? 'flex' : 'none';

    const bundle = latestCtrlState.bundle;
    if (bundle) {
      const pmMode = bundle.feedsStatus.polymarket === 'live' ? 'Live' : 'Resilient';
      sheetMeta.textContent = `${pmMode} · ${bundle.positions.length} Open`;
    }

    renderSheetBody();
    renderDrawerContent();
  }

  bridge.onSnapshot(snap => {
    latestHudSnap = snap;
    refreshAllViews();
  });

  controller.onStateChange(st => {
    latestCtrlState = st;
    refreshAllViews();
  });
}
