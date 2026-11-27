# PulseG2 — Heads-Up Alpha & Telegram Execution HUD for Even Realities G2 (`PROJ-20261126-002`)

- **Hackathon**: Heads Up: Even Realities Hackathon (`https://dorahacks.io/hackathon/even-realities`)
- **Tracks Targeted Simultaneously**:
  1. **Primary Track — `02 · Crypto & DeFi`**: **Polymarket** (live odds, volume, catalyst shifts) + **Hyperliquid** (live Testnet mark prices, funding rates, positions, and 1-tap paper/testnet order execution).
  2. **Secondary Track — `01 · Messaging & News`**: **Telegram** (filtered priority alpha/work chats, instant smart-draft & voice replies, and automated execution receipts posted back to Telegram).
  3. **Special Prize (`\$1,000`)**: **Best Telegram Integration** on Even G2.
- **Package ID**: `com.pulsestudio.pulseg2` *(strictly lowercase alphanumeric segments, zero hyphens — required by `evenhub pack`)*
- **App Name (`app.json`)**: `PulseG2` *(<= 20 chars)*

---

## 1. Judging Criteria Alignment (100% Rubric Optimization)

| Criterion | Weight | How `PulseG2` Wins |
| :--- | :--- | :--- |
| **Usefulness on G2** | **30%** | Solves a high-frequency everyday moment: monitoring VIP Telegram messages + live Polymarket/Hyperliquid swings hands-free in meetings or on the move without pulling out a phone. |
| **Read and Write** | **25%** | **Read**: One glanceable signal on screen (`<=180` chars pixel-measured via `@evenrealities/pretext` + `200×80` sparkline). **Write**: Reply to Telegram by short voice phrase or 1-tap AI/smart draft, OR trigger a 2-step tap-confirmed Hyperliquid Testnet hedge / price alert that writes a receipt straight back to Telegram in `<3 seconds`. |
| **Technical Execution** | **20%** | Real `@evenrealities/even_hub_sdk@0.0.16`, `@evenrealities/pretext@0.1.4`, `@evenrealities/evenhub-cli@0.2.0` compiled `.ehpk` bundle, Express/TS CORS & secret-safe backend proxy (`server/`), live Polymarket Gamma/CLOB + Hyperliquid Testnet + Telegram Bot APIs with resilient offline/demo fallback, and automated Vitest + Playwright E2E suite. |
| **UX for Display & Voice** | **15%** | Built strictly for `576×288` 4-bit green micro-LED (`<=4` containers per page, `<=200×100` greyscale sparkline image, brightness hierarchy `textColor: 4` vs `2`, short voice intent grammar + 3 smart presets). |
| **Business Potential & Safety** | **10%** | Zero user fund custody (strictly Hyperliquid Testnet / Paper simulation + read-only market data), zero secrets in client bundle, 6-digit Pairing Code auth (no broken WebView Google OAuth), mandatory 2-step tap confirmation before any write action. |

---

## 2. Critical Even G2 Hardware & SDK Rules (MUST FOLLOW EXACTLY)

Reference files pre-staged on VPS (read-only reference, do NOT copy raw clones into `projects/app-01`):
- `/root/.gemini/antigravity/brain/cc7c8147-ca63-499b-be0a-361be65788c4/scratch/evenhub-ref/sdk/package/README.md` & `dist/index.d.ts`
- `/root/.gemini/antigravity/brain/cc7c8147-ca63-499b-be0a-361be65788c4/scratch/evenhub-ref/g2-notes/docs/` (`display.md`, `input-events.md`, `ui-patterns.md`, `packaging.md`, `simulator.md`)
- `/root/.gemini/antigravity/brain/cc7c8147-ca63-499b-be0a-361be65788c4/scratch/evenhub-ref/templates/` (`asr`, `image`, `minimal`)

### Non-Negotiable SDK & Simulator Constraints:
1. **Max 4 Containers Per Page (Simulator Hard Limit)**:
   - `@evenrealities/evenhub-simulator` **rejects pages with `> 4` containers** and **rejects `ImageContainerProperty` larger than `200×100` px**!
   - Every G2 screen in `PulseG2` MUST use **`containerTotalNum <= 4`** and any `ImageContainerProperty` MUST be **`width: 200, height: 80` (or `<= 200×100`)**.
   - Either omit `zOrderIndex` on **all** containers of a page, or set unique `zOrderIndex` on **every** container of that page (SDK rejects partial `zOrderIndex`).
   - `containerName` MUST be `<= 16` characters and unique per page.
2. **Exactly One `isEventCapture: 1` Container Per Page**:
   - Never set `isEventCapture` on `ImageContainerProperty` (unsupported). Place `isEventCapture: 1` on the active `TextContainerProperty` or `ListContainerProperty`.
3. **Zero-Value Protobuf `CLICK_EVENT` Quirk (CRITICAL BUG PREVENTION)**:
   - `OsEventTypeList.CLICK_EVENT === 0`. Protobuf omits `0` on the wire, so a single tap arrives as `{ sysEvent: {} }` or `{ textEvent: { containerID: 1 } }` where `eventType === undefined`!
   - Always parse with:
     ```ts
     function eventTypeOf(env?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
       if (!env) return null;
       return env.eventType ?? OsEventTypeList.CLICK_EVENT;
     }
     ```
   - Never write `event.sysEvent?.eventType ?? CLICK_EVENT` directly, or every `audioEvent` PCM frame will falsely fire `CLICK_EVENT`!
   - Always check `DOUBLE_CLICK_EVENT` **before** `CLICK_EVENT`.
   - Handle events arriving via `sysEvent`, `textEvent`, OR `listEvent` (simulator sends `sysEvent`; physical G2 sends `textEvent`/`listEvent`).
4. **Root-Page Double-Tap Exit Requirement**:
   - On the **Home / Feed screen (Root)**, `DOUBLE_CLICK_EVENT` MUST call `bridge.shutDownPageContainer(1)` (Even Hub rejects apps that fail this!).
   - On **child screens** (Detail / Reply / Hedge Confirm / Voice Capture), `DOUBLE_CLICK_EVENT` navigates **Back** to the Home screen!
5. **BLE Queue Debounce & Serial Image Writes**:
   - Debounce `textContainerUpgrade` calls by **`>= 120 ms`**, and strip trailing `\n` so accidental scrollbars don't appear.
   - Serialize `updateImageRawData` via a Promise chain (max 1 in-flight image transfer at a time).
6. **Dual-Mode Bridge Adapter (`src/bridge/g2Bridge.ts`)**:
   - When running inside **Even App WebView** or **`@evenrealities/evenhub-simulator`** (`window.flutter_inappwebview` present, or `waitForEvenAppBridge()` resolves within `1200ms`), use the real `EvenAppBridge` from `@evenrealities/even_hub_sdk@0.0.16`.
   - When opened in a **standard desktop/mobile browser** (no `flutter_inappwebview`), seamlessly activate a built-in **Interactive G2 Optical HUD Simulator (`576×288` `#3CFA44` monochrome green lens renderer + hardware gesture controls: `Tap`, `Double-Tap`, `Scroll ▲/▼`, `Long-Press Voice`, `Menu`)** driven by the **exact same container state & `EvenHubEvent` dispatcher**! This guarantees judges can test 100% of the G2 experience both in `evenhub-simulator` AND instantaneously via any browser URL!

---

## 3. G2 Lens Screen Architecture (`576 × 288` Monochrome Green)

Keep every screen glanceable in `< 2 seconds` (one thing that matters + 1-tap action):

1. **Screen 1 — `Pulse Deck` (Root Glance Feed, `containerTotalNum: 4`)**:
   - `containerID: 1` (`header`, Text `x:0, y:0, w:576, h:34, textColor: 2, isEventCapture: 0`):
     `PULSEG2 · TG:LIVE · HL-TESTNET  [1/4]  ▲84%`
   - `containerID: 2` (`card`, Text `x:0, y:36, w:368, h:196, borderWidth: 1, borderColor: 8, paddingLength: 6, textColor: 4, isEventCapture: 1`):
     Single priority card combining **Telegram message** OR **linked Polymarket + Hyperliquid signal**, formatted with `@evenrealities/pretext` so lines never clip awkwardly:
     ```
     [TG @AlphaDesk · 12s ago]
     "Hot CPI leak—Fed hold spiking!"
     PM Fed Hold: 78c ▲+9c
     HL ETH-PERP: $3,142 (-1.8%)
     ```
   - `containerID: 3` (`spark`, Image `x:376, y:44, w:200, h:96`):
     Crisp 4-bit monochrome sparkline + probability/PnL gauge rendered onto an offscreen `200×96` canvas and pushed as PNG/raw bytes via `updateImageRawData`.
   - `containerID: 4` (`footer`, Text `x:0, y:238, w:576, h:50, textColor: 3, isEventCapture: 0`):
     `[TAP] Act / Reply  [SCROLL] Next Card  [HOLD] Voice  [2xTAP] Exit`
   - Plus `menuObject` contextual menu (`itemID: 1` `Filter: All`, `2` `Filter: Telegram`, `3` `Filter: Markets`, `4` `Voice Command`, `5` `Sync Now`).

2. **Screen 2 — `Quick Act: Read & Write` (Child Screen, `containerTotalNum: 3`)**:
   - Triggered by `TAP` on any card! Shows **context-aware smart actions** selectable via `SCROLL` (`>` cursor) + `TAP`:
     - For a **Telegram + Market Catalyst Card**:
       ```
       > 1. TG Reply: "Copy — hedging $250 ETH on HL Testnet"
         2. HL Testnet: Short $250 ETH-PERP (SL +2.5%) + TG Receipt
         3. TG Reply: "Watching Polymarket 80c level first"
         4. [VOICE] Speak custom reply or hedge command
       ```
   - `DOUBLE_CLICK_EVENT` returns cleanly to Screen 1.

3. **Screen 3 — `Voice Capture & Intent Parser` (Child Screen, `containerTotalNum: 2`)**:
   - Triggered by `LONG_PRESS_EVENT` (`GLASSES_R` / `RING`) or selecting `[VOICE]`:
   - Calls `bridge.audioControl(true, AudioInputSource.Glasses)` (after startup page exists!), streams `16kHz PCM s16le` chunks (`audioEvent.audioPcm`) to our backend `/api/stt` (which supports zero-key deterministic WAV/energy framing + optional Gemini/OpenAI/Deepgram STT key if configured + Web Speech API in browser companion mode!), parses short natural commands (`"reply sounds good"`, `"short 250 eth"`, `"long 100 btc"`, `"alert polymarket 85"`), and transitions directly to Screen 4 confirmation!

4. **Screen 4 — `Two-Step Safety Confirm & Receipt` (Child Screen, `containerTotalNum: 2`)**:
   - Enforces strict money & messaging safety before executing any write:
     ```
     CONFIRM ACTION (TESTNET / SAFE MODE)
     ────────────────────────────────────
     Action: SHORT $250 ETH-PERP @ $3,142.40 (HL Testnet)
     Safety: Max Loss $6.25 (SL $3,220.96) · Paper/Testnet Only
     Notify: Post verifiable receipt to Telegram @AlphaDesk

     > [TAP] Confirm & Send    [2xTAP] Cancel
     ```
   - On `TAP`, executes via `POST /api/act` → returns sub-second receipt (`HL Testnet Order #...` + `Telegram msg_id #...`) rendered right on the lens!

---

## 4. Companion WebView & Backend Proxy Architecture (`projects/app-01/`)

### Directory Layout
```
projects/app-01/
├── app.json                 # Valid EvenHub manifest (edition "202601", package_id "com.pulsestudio.pulseg2", g2-microphone + network whitelist)
├── index.html               # Zoom-locked Even WebView host
├── package.json             # Single clean workspace or root+server scripts (dev, build, pack, test, test:e2e, start)
├── vite.config.ts           # Vite config (proxies /api -> localhost:4101 in dev; serves built dist/ from Express on 127.0.0.1:4101 in prodpreview!)
├── .env.example             # Optional TELEGRAM_BOT_TOKEN, HL_TESTNET_PRIVATE_KEY (ephemeral testnet only, never required!), STT_API_KEY
├── src/                     # Frontend TypeScript (Companion WebView UI + EvenHub SDK G2 Engine)
│   ├── main.ts
│   ├── bridge/              # Real EvenAppBridge + Automatic 576x288 Optical Lens Simulator fallback
│   ├── g2/                  # Screen state machine, @evenrealities/pretext formatter, 200x96 sparkline generator
│   ├── domain/              # Signal models, voice intent parser, smart-draft generator
│   └── ui/                  # Official Even Realities Dark OS Companion UI (#232323 / #2E2E2E / #3CFA44 / #FF453A)
├── server/                  # Express + TypeScript Backend Proxy (runs on 127.0.0.1:4101)
│   ├── index.ts             # Unified API + static dist/ host (CORS enabled, SSRF-safe, rate-limited, zero leaked keys)
│   ├── polymarket.ts        # Real live fetch from gamma-api.polymarket.com (top macro/crypto markets + sparkline history + graceful cache fallback)
│   ├── hyperliquid.ts       # Real live fetch from api.hyperliquid-testnet.xyz/info (allMids, metaAndAssetCtxs) + Testnet/Paper execution engine
│   ├── telegram.ts          # Real Telegram Bot API integration (6-digit Pairing Code `/pair XXXXXX`, getUpdates/sendMessage) + instant Zero-Key Sandbox Loopback Chat so judges can test Read & Write immediately without needing a token!
│   └── stt.ts               # PCM s16le 16kHz WAV framing + pluggable STT & deterministic intent parser
└── tests/                   # Comprehensive Vitest unit/integration tests + E2E flow tests
```

### Companion Phone WebView UI (`src/ui/` — ER Dark OS Aesthetic)
- Uses official Even Realities surfaces (`#232323` background, `#2E2E2E` cards, `#3E3E3E` crisp 1px borders, `#3CFA44` ER phosphor green active indicators, `#FF453A` alert red, monospace numeric figures).
- **Zero Google Login**: Features a clean **6-Digit Telegram Pairing Card** (`PAIR-XXXXXX` with copyable `/pair` command + optional custom Bot Token input stored only in server session / `bridge.setLocalStorage` — NEVER committed) + **Instant Sandbox Demo Injector** (lets judges fire a realistic incoming VIP Telegram message or Polymarket odds spike with 1 click and watch the `576×288` G2 lens update in `120ms`!).
- Shows:
  1. **Interactive `576×288` G2 Optical HUD Mirror + Hardware Controls** (`Temple Tap`, `Double-Tap`, `Scroll ▲/▼`, `R1 Ring Hold-to-Speak`, `Contextual Menu`) — collapsible or side-by-side on desktop, compact on phone WebView!
  2. **Live Connected Data Feeds Status** (Polymarket Live API badge, Hyperliquid Testnet Live API badge, Telegram Bridge / Sandbox badge).
  3. **Watchlist & Priority Chat Filter** (toggle BTC/ETH/SOL/HYPE perps, select Polymarket topics, manage VIP Telegram senders).
  4. **Read & Write Execution Audit Log** (verifiable timestamps, Telegram message IDs / loopback receipts, Hyperliquid Testnet/Paper order IDs, risk guardrails).

---

## 5. Required Deliverables & Verification Gates

1. **Real Live API Verification**:
   - `GET /api/signals` must pull **real live market prices** from `https://api.hyperliquid-testnet.xyz/info` (or `api.hyperliquid.xyz/info` read-only fallback) and **real active prediction markets** from `https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=10`, combined with live/sandbox Telegram priority messages — with automatic cached fallback if an external API times out so the app **never** crashes offline.
2. **Real `.ehpk` Package Generation**:
   - Run `npx evenhub pack app.json dist -o pulseg2.ehpk` (using `@evenrealities/evenhub-cli@0.2.0`) and verify exit code `0` and valid `.ehpk` output! (Keep `*.ehpk` in `releases/pulseg2.ehpk` or document exact `npm run pack` command + verify `app.json` passes every `evenhub pack` schema check!).
3. **Automated Tests (`npm test`)**:
   - Unit & integration tests covering:
     - `eventTypeOf` zero-value protobuf `CLICK_EVENT` vs `audioEvent` isolation
     - `@evenrealities/pretext` pixel-width wrapping & `<=4` container / `<=200×100` image bounds
     - Root `DOUBLE_CLICK_EVENT` -> `shutDownPageContainer(1)` vs child screen back-navigation
     - Voice phrase intent parser (`reply ...`, `short 250 eth`, `long 100 btc`, `alert ...`)
     - Backend `/api/signals`, `/api/pair`, `/api/telegram/inject`, `/api/act` (Telegram reply + Hyperliquid Testnet/Paper hedge + receipt loop)
4. **README & 5 Organizer Feature Requests**:
   - Per official hackathon rules:
     - Document what existed before Nov 23 (open-source `@evenrealities/*` SDKs, Vite, Express) vs 100% built fresh during the hackathon (`PulseG2`).
     - Include the optional **"Top 5 API & Even Hub SDK Feature Requests"** section (giving Even Realities, Telegram, Polymarket, and Hyperliquid concrete, high-signal developer feedback from building `PulseG2`!).
