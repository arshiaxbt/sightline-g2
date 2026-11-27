/**
 * PulseG2 — 1.5px Stroke Monochrome Icons, Even G2 Titanium Eyewear Rig,
 * Even R1 Ring Controller & Ambient Optical Lens Scenes.
 *
 * Uses XML DOMParser + document.importNode exclusively for safe static SVG node creation.
 */

export type PulseIconName =
  | 'tap'
  | 'doubleTap'
  | 'swipeUp'
  | 'swipeDown'
  | 'mic'
  | 'micOff'
  | 'telegram'
  | 'spark'
  | 'shield'
  | 'copy'
  | 'check'
  | 'refresh'
  | 'terminal'
  | 'sun'
  | 'moon'
  | 'feed'
  | 'markets'
  | 'sliders'
  | 'close'
  | 'glasses';

export type AmbientLensScene = 'studio' | 'meeting' | 'street';

const ICON_PATHS: Record<PulseIconName, string> = {
  tap: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7.5" stroke-dasharray="2.5 2.5"/>',
  doubleTap:
    '<circle cx="12" cy="12" r="2.2"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="9.5" opacity="0.55"/>',
  swipeUp: '<path d="M12 19V5"/><path d="m6.5 10.5 5.5-5.5 5.5 5.5"/>',
  swipeDown: '<path d="M12 5v14"/><path d="m6.5 13.5 5.5 5.5 5.5-5.5"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/><path d="M9 21h6"/>',
  micOff:
    '<path d="M9 9v2a3 3 0 0 0 5.12 2.12"/><path d="M15 9.34V6a3 3 0 0 0-5.94-.6"/><path d="M18.5 11.5a6.5 6.5 0 0 1-11.2 4.48"/><path d="M12 18v3"/><path d="M3 3l18 18"/>',
  telegram: '<path d="M21 4 3 11.2l6.2 2.3L18.5 6.5l-7.2 8.4V20l3.3-3.1 4.1 2.6L21 4Z"/>',
  spark:
    '<path d="M12 3v4"/><path d="M12 17v4"/><path d="M3 12h4"/><path d="M17 12h4"/><path d="m6.3 6.3 2.8 2.8"/><path d="m14.9 14.9 2.8 2.8"/><path d="m17.7 6.3-2.8 2.8"/><path d="m9.1 14.9-2.8 2.8"/><circle cx="12" cy="12" r="2"/>',
  shield:
    '<path d="M12 3 5 6v6c0 4.6 3 7.8 7 9 4-1.2 7-4.4 7-9V6l-7-3Z"/><path d="m9.2 12.2 2 2 3.8-4.2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  refresh:
    '<path d="M20 11a8 8 0 0 0-13.6-5.6L4 7.8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 13.6 5.6L20 16.2"/><path d="M20 20v-4h-4"/>',
  terminal:
    '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7.5 9.5 3 2.5-3 2.5"/><path d="M12.5 14.5h4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2"/><path d="M12 19.5v2"/><path d="m4.9 4.9 1.4 1.4"/><path d="m17.7 17.7 1.4 1.4"/><path d="M2.5 12h2"/><path d="M19.5 12h2"/><path d="m4.9 19.1 1.4-1.4"/><path d="m17.7 6.3 1.4-1.4"/>',
  moon: '<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z"/>',
  feed: '<path d="M4 6h16"/><path d="M4 12h11"/><path d="M4 18h14"/><circle cx="19" cy="12" r="1.5"/>',
  markets:
    '<path d="M4 18h16"/><path d="m5 14 4.5-4.5 3.5 3 6-6.5"/><path d="M15.5 6H19v3.5"/>',
  sliders:
    '<path d="M4 7h16"/><circle cx="9" cy="7" r="2"/><path d="M4 17h16"/><circle cx="15" cy="17" r="2"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
  glasses:
    '<rect x="2.5" y="8" width="7.5" height="7" rx="2.5"/><rect x="14" y="8" width="7.5" height="7" rx="2.5"/><path d="M10 11.2c.6-.7 1.3-1 2-1s1.4.3 2 1"/>',
};

let sharedXmlParser: DOMParser | null = null;

export function parseSvgElement(svgMarkup: string): SVGSVGElement {
  if (!sharedXmlParser) {
    sharedXmlParser = new DOMParser();
  }
  const doc = sharedXmlParser.parseFromString(svgMarkup.trim(), 'image/svg+xml');
  return document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
}

export function iconSvg(name: PulseIconName, size = 16, className = ''): string {
  const cls = className ? ` class="${className}"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg"${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

export function createIconEl(name: PulseIconName, size = 16, className = ''): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = className ? `pg2-icon ${className}` : 'pg2-icon';
  wrap.appendChild(parseSvgElement(iconSvg(name, size)));
  return wrap;
}

export function renderAmbientSceneSvg(scene: AmbientLensScene): string {
  if (scene === 'meeting') {
    return `<svg viewBox="0 0 840 370" preserveAspectRatio="xMidYMid slice" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="pg2-mt-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#171A1D"/>
          <stop offset="56%" stop-color="#121416"/>
          <stop offset="100%" stop-color="#0B0B0A"/>
        </linearGradient>
        <radialGradient id="pg2-mt-light" cx="50%" cy="12%" r="60%">
          <stop offset="0%" stop-color="#E7DEC8" stop-opacity="0.14"/>
          <stop offset="100%" stop-color="#E7DEC8" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="pg2-mt-desk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1E1A16" stop-opacity="0.85"/>
          <stop offset="100%" stop-color="#0A0908" stop-opacity="0.96"/>
        </linearGradient>
      </defs>
      <rect width="840" height="370" fill="url(#pg2-mt-bg)"/>
      <rect width="840" height="370" fill="url(#pg2-mt-light)"/>
      <g stroke="#DCE2E8" stroke-opacity="0.06" stroke-width="1">
        <line x1="168" y1="0" x2="168" y2="255"/>
        <line x1="336" y1="0" x2="336" y2="255"/>
        <line x1="504" y1="0" x2="504" y2="255"/>
        <line x1="672" y1="0" x2="672" y2="255"/>
        <line x1="0" y1="255" x2="840" y2="255"/>
      </g>
      <polygon points="0,268 840,268 840,370 0,370" fill="url(#pg2-mt-desk)"/>
      <line x1="0" y1="268" x2="840" y2="268" stroke="#E7DEC8" stroke-opacity="0.10" stroke-width="1"/>
      <ellipse cx="420" cy="185" rx="340" ry="155" fill="#040705" fill-opacity="0.44"/>
    </svg>`;
  }

  if (scene === 'street') {
    return `<svg viewBox="0 0 840 370" preserveAspectRatio="xMidYMid slice" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="pg2-st-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0D1218"/>
          <stop offset="62%" stop-color="#13161B"/>
          <stop offset="100%" stop-color="#090A0C"/>
        </linearGradient>
        <radialGradient id="pg2-bokeh-amber" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#F2B866" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#F2B866" stop-opacity="0"/>
        </radialGradient>
        <radialGradient id="pg2-bokeh-cool" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#8AB4D8" stop-opacity="0.16"/>
          <stop offset="100%" stop-color="#8AB4D8" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="840" height="370" fill="url(#pg2-st-sky)"/>
      <g fill="#0A0C0F" opacity="0.72">
        <rect x="24" y="88" width="96" height="190"/>
        <rect x="132" y="130" width="74" height="148"/>
        <rect x="646" y="102" width="84" height="176"/>
        <rect x="742" y="74" width="82" height="204"/>
      </g>
      <circle cx="96" cy="156" r="46" fill="url(#pg2-bokeh-amber)"/>
      <circle cx="728" cy="144" r="54" fill="url(#pg2-bokeh-amber)"/>
      <circle cx="195" cy="236" r="38" fill="url(#pg2-bokeh-cool)"/>
      <circle cx="630" cy="228" r="42" fill="url(#pg2-bokeh-cool)"/>
      <rect x="0" y="274" width="840" height="96" fill="#08090B" fill-opacity="0.86"/>
      <ellipse cx="420" cy="185" rx="330" ry="150" fill="#040705" fill-opacity="0.50"/>
    </svg>`;
  }

  return `<svg viewBox="0 0 840 370" preserveAspectRatio="xMidYMid slice" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="pg2-std-glow" cx="50%" cy="50%" r="58%">
        <stop offset="0%" stop-color="#0E1711"/>
        <stop offset="58%" stop-color="#090B0A"/>
        <stop offset="100%" stop-color="#060707"/>
      </radialGradient>
      <pattern id="pg2-std-grid" width="28" height="28" patternUnits="userSpaceOnUse">
        <path d="M 28 0 L 0 0 0 28" fill="none" stroke="#ECEAE4" stroke-opacity="0.025" stroke-width="0.75"/>
      </pattern>
    </defs>
    <rect width="840" height="370" fill="url(#pg2-std-glow)"/>
    <rect width="840" height="370" fill="url(#pg2-std-grid)"/>
  </svg>`;
}

export function renderG2EyewearRigSvg(): string {
  return `<svg viewBox="0 0 840 370" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="pg2-ti-frame" x1="0" y1="0" x2="840" y2="370" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#5B5D5B"/>
        <stop offset="28%" stop-color="#8D8F8A"/>
        <stop offset="52%" stop-color="#3F4241"/>
        <stop offset="78%" stop-color="#7D7F7A"/>
        <stop offset="100%" stop-color="#353736"/>
      </linearGradient>
      <linearGradient id="pg2-ti-inner" x1="0" y1="24" x2="0" y2="346" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#ECEAE4" stop-opacity="0.22"/>
        <stop offset="50%" stop-color="#ECEAE4" stop-opacity="0.04"/>
        <stop offset="100%" stop-color="#ECEAE4" stop-opacity="0.14"/>
      </linearGradient>
      <linearGradient id="pg2-lens-sheen" x1="120" y1="20" x2="460" y2="320" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.06"/>
        <stop offset="32%" stop-color="#FFFFFF" stop-opacity="0"/>
        <stop offset="68%" stop-color="#3CFA44" stop-opacity="0.015"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.03"/>
      </linearGradient>
      <linearGradient id="pg2-temple-l" x1="0" y1="0" x2="82" y2="0" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#1B1D1D" stop-opacity="0"/>
        <stop offset="100%" stop-color="#5E605D" stop-opacity="0.95"/>
      </linearGradient>
      <linearGradient id="pg2-temple-r" x1="758" y1="0" x2="840" y2="0" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#5E605D" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="#1B1D1D" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <path d="M 0 112 L 74 106 L 74 122 L 0 124 Z" fill="url(#pg2-temple-l)"/>
    <path d="M 766 106 L 840 112 L 840 124 L 766 122 Z" fill="url(#pg2-temple-r)"/>
    <rect x="70" y="102" width="12" height="24" rx="3" fill="#2A2C2B" stroke="#767873" stroke-width="1"/>
    <rect x="758" y="102" width="12" height="24" rx="3" fill="#2A2C2B" stroke="#767873" stroke-width="1"/>
    <circle cx="76" cy="110" r="1.4" fill="#B5B4AC"/>
    <circle cx="76" cy="118" r="1.4" fill="#B5B4AC"/>
    <circle cx="764" cy="110" r="1.4" fill="#B5B4AC"/>
    <circle cx="764" cy="118" r="1.4" fill="#B5B4AC"/>
    <path
      d="M 88 97 C 88 46, 130 30, 224 30 L 352 30 C 382 30, 396 44, 420 44 C 444 44, 458 30, 488 30 L 616 30 C 710 30, 752 46, 752 97 L 752 255 C 752 316, 702 342, 608 342 L 496 342 C 458 342, 446 325, 420 325 C 394 325, 382 342, 344 342 L 232 342 C 138 342, 88 316, 88 255 Z"
      fill="url(#pg2-lens-sheen)"
    />
    <path
      d="M 82 96 C 82 40, 126 24, 224 24 L 354 24 C 386 24, 400 38, 420 38 C 440 38, 454 24, 486 24 L 616 24 C 714 24, 758 40, 758 96 L 758 256 C 758 322, 706 348, 608 348 L 494 348 C 456 348, 444 330, 420 330 C 396 330, 384 348, 346 348 L 232 348 C 134 348, 82 322, 82 256 Z"
      stroke="url(#pg2-ti-frame)"
      stroke-width="3.2"
    />
    <path
      d="M 88 97 C 88 46, 130 30, 224 30 L 352 30 C 382 30, 396 44, 420 44 C 444 44, 458 30, 488 30 L 616 30 C 710 30, 752 46, 752 97 L 752 255 C 752 316, 702 342, 608 342 L 496 342 C 458 342, 446 325, 420 325 C 394 325, 382 342, 344 342 L 232 342 C 138 342, 88 316, 88 255 Z"
      stroke="url(#pg2-ti-inner)"
      stroke-width="1"
    />
    <path d="M 398 334 C 393 341, 386 344, 378 346" stroke="#8A8B85" stroke-opacity="0.30" stroke-width="1.4" stroke-linecap="round"/>
    <path d="M 442 334 C 447 341, 454 344, 462 346" stroke="#8A8B85" stroke-opacity="0.30" stroke-width="1.4" stroke-linecap="round"/>
    <g stroke="#3CFA44" stroke-opacity="0.24" stroke-width="1">
      <path d="M 136 56 L 136 46 L 146 46"/>
      <path d="M 694 46 L 704 46 L 704 56"/>
      <path d="M 136 308 L 136 318 L 146 318"/>
      <path d="M 694 318 L 704 318 L 704 308"/>
    </g>
    <text x="420" y="364" text-anchor="middle" fill="#8A8880" font-family="JetBrains Mono, monospace" font-size="9.5" letter-spacing="1.6" opacity="0.72">EVEN G2 · HAOS WAVEGUIDE 576×288</text>
  </svg>`;
}

export function renderR1RingControllerSvg(opts?: { active?: boolean; micLive?: boolean }): string {
  const ringStroke = opts?.micLive
    ? '#F5B82E'
    : opts?.active
      ? '#3CFA44'
      : 'rgba(236, 234, 228, 0.24)';

  return `<svg viewBox="0 0 100 100" fill="none" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="pg2-r1-metal" x1="12" y1="10" x2="88" y2="90" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#8B8D87"/>
        <stop offset="45%" stop-color="#383B3A"/>
        <stop offset="100%" stop-color="#6E706B"/>
      </linearGradient>
      <radialGradient id="pg2-r1-core" cx="50%" cy="42%" r="55%">
        <stop offset="0%" stop-color="#1E2121"/>
        <stop offset="100%" stop-color="#101212"/>
      </radialGradient>
    </defs>
    <circle cx="50" cy="50" r="44" fill="url(#pg2-r1-core)" stroke="url(#pg2-r1-metal)" stroke-width="4.5"/>
    <circle cx="50" cy="50" r="38" stroke="${ringStroke}" stroke-width="1.25" stroke-dasharray="${opts?.micLive ? '6 4' : 'none'}"/>
    <path d="M 46 21 L 50 17 L 54 21" stroke="#9A9890" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M 46 79 L 50 83 L 54 79" stroke="#9A9890" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="50" cy="50" r="17" fill="#161919" stroke="rgba(236, 234, 228, 0.16)" stroke-width="1"/>
    <circle cx="50" cy="50" r="3.2" fill="${opts?.micLive ? '#F5B82E' : '#3CFA44'}" opacity="${opts?.active || opts?.micLive ? '0.95' : '0.65'}"/>
    <text x="50" y="62" text-anchor="middle" fill="#8A8880" font-family="JetBrains Mono, monospace" font-size="7" letter-spacing="1.2">R1</text>
  </svg>`;
}
