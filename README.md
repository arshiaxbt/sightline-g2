# Sightline G2 — Heads-Up Market, Liquidation Watch & Telegram Execution HUD

![Sightline G2 Hero Banner](docs/assets/cover-banner-1600x900.png)

> **Live Zero-Install Studio (Direct CORS)**: **https://arshiaxbt.github.io/sightline-g2/**  
> **EvenHub Sideload Package (`.ehpk`)**: [`releases/sightline-g2.ehpk`](releases/sightline-g2.ehpk) (`113 KB`)  
> **Hackathon**: Heads Up: Even Realities Hackathon (`DoraHacks #2477`)  
> **Package ID**: `com.sightline.g2` · **Version**: `2.0.0` · **License**: `MIT`  
> **Official Stack**: `@evenrealities/even_hub_sdk@0.0.16` · `@evenrealities/pretext@0.1.4` · `@evenrealities/evenhub-cli@0.2.0` · Verified on `@evenrealities/evenhub-simulator@0.9.5`  
> **Tracks Targeted**:
> - **Primary (`02 · Crypto & DeFi`)**: Real 24h **Polymarket CLOB** hourly probability curves + live **Hyperliquid** `1h` candles, `l2Book` VWAP slippage & price-drift guard, read-only live `0x...` wallet liquidation watch (`clearinghouseState`), and Testnet/Paper execution.
> - **Secondary (`01 · Messaging & News`) + `Best Telegram Integration ($1,000)`**: Priority **Telegram** VIP desk pings, WebView-safe 6-digit pairing (`SL-XXXXXX`), 1-tap smart replies, RMS-gated voice replies, and automatic execution receipts posted back to Telegram.

---

## Native `576×288` LVGL Captures (`@evenrealities/evenhub-simulator@0.9.5`)

Every screen below was captured directly from the official **`@evenrealities/evenhub-simulator@0.9.5` native LVGL framebuffer (`GET /api/screenshot/glasses`)** with **`0` console errors**:

| 1. Signal Deck (`2x` `200×100` CLOB Chart) | 2. Live `0x...` Whale Liquidation HUD |
| :---: | :---: |
| ![Signal Deck](docs/sim/01-signal-deck.png) | ![Wallet Liquidation HUD](docs/sim/02-wallet-liquidation-hud.png) |
| **3. Tactile Action Drawer (`R1` / Temple)** | **4. Guarded Confirm (`l2Book` VWAP & bps)** |
| ![Action Drawer](docs/sim/03-action-drawer.png) | ![Guarded Confirm VWAP](docs/sim/04-guarded-confirm-vwap.png) |
| **5. `5s` Tactile Undo Window (`●●●●●`)** | **6. Verified Execution & Telegram Receipt** |
| ![5s Tactile Undo](docs/sim/05-tactile-undo-window.png) | ![Confirmed Receipt](docs/sim/06-confirmed-receipt.png) |
| **7. Public Privacy Mask (`$•••` on Lens)** | **8. Zero-Backend Static `.ehpk` / CORS Mode** |
| ![Public Privacy Mask](docs/sim/07-public-privacy-mask.png) | ![Zero-Backend Direct CORS](docs/sim/08-standalone-cors-zero-backend.png) |

---

## Why Sightline G2 Stands Out on Even Realities G2

1. **Zero-Backend Autonomous Dual-Transport Engine (`src/client/standaloneEngine.ts`)**:
   Probes `/api/health` on startup (`1,200ms` timeout). Uses `Express Proxy` when running locally (`npm start`), and **automatically switches to `Direct Live CORS`** when opened on **GitHub Pages** or sideloaded as **`releases/sightline-g2.ehpk`** inside Even App / `evenhub-simulator` with **zero backend required** — streaming real Polymarket Gamma + 24h CLOB history and Hyperliquid `metaAndAssetCtxs`, `candleSnapshot`, `l2Book`, and `clearinghouseState` directly from whitelisted HTTPS APIs.
2. **Read-Only Live `0x...` Wallet Liquidation Watch (`clearinghouseState`)**:
   Paste any mainnet Hyperliquid `0x...` address (or click 1 of 3 verified live whale/desk presets: `HYPE Whale Short`, `Macro Perp Desk`, `30-Pair Quant`) to project live account equity, margin used, top position uPnL, and **exact `%` distance to liquidation (`SAFE` / `WARN <18%` / `DANGER <8%`)** onto the G2 waveguide with `$0` custody and zero private keys.
3. **Real Market Microstructure (`prices-history`, `candleSnapshot`, `l2Book` VWAP)**:
   Replaces synthetic charts with real 24h Polymarket CLOB hourly history and Hyperliquid `1h` candles rendered inside a custom **`200×100` 4-bit grayscale PNG** featuring **`2x` (`10×14 px`) bold pixel-art numerals** and 24h `L / H` range markers, plus live `l2Book` orderbook walking (`VWAP`, spread bps, slippage bps) and a **`1%` (`> 100 bps`) adverse price-drift block**.
4. **Tactile Safety Trio + Public Privacy Mask (`$•••`)**:
   - **`1,000ms` Transition Tap Lock**: Prevents accidental bounce taps when a new screen or alert renders.
   - **`10s` Stale-Quote Auto-Expiry**: Expires stale `SAFETY_CONFIRM` quotes automatically.
   - **`5s` Tactile Undo Countdown (`PENDING_UNDO`)**: Counts down `Sending in 5s · Tap to Undo ●●●●●` on the lens (`Single Tap` cancels cleanly with zero network write; `2×Tap` sends immediately).
   - **Public Privacy Mask (`$•••`)**: Masks exact dollar balances, notional sizes, and PnL on the waveguide in meetings or public spaces while preserving tickers, `¢`, and liquidation `%`.
5. **Honest RMS Voice Pipeline (Zero False-Trade Fallback)**:
   Computes 16-bit PCM RMS amplitude (`computePcm16Rms`). Silent (`RMS < 150`) or unrecognized audio **never** defaults to a trade order — instead prompting a safe retry on the lens, paired with Browser Web Speech dictation and optional local-only BYO Groq/OpenAI Whisper STT (`whisper-large-v3-turbo`).

---

## 60-Second Quickstart (Local Express OR Zero-Backend Static / `.ehpk`)

```bash
npm install
npm test        # 20/20 Vitest unit, protocol, safety-trio, & zero-innerHTML tests
npm run pack    # Builds dist/ + packages releases/sightline-g2.ehpk (113 KB)
npm start       # Starts unified Express + Sightline Studio on http://127.0.0.1:4101
```

### Run Inside Official `@evenrealities/evenhub-simulator`
```bash
# Option A: Connected to local Express proxy
npx @evenrealities/evenhub-simulator@0.9.5 http://127.0.0.1:4101

# Option B: Pure static dist/ or GitHub Pages URL (Zero backend — Direct Live CORS!)
npx serve dist -l 4199
npx @evenrealities/evenhub-simulator@0.9.5 http://127.0.0.1:4199
```

---

## Money Safety, Auth & Privacy Guarantees
- **Zero Real-Fund Custody (`$0` at risk)**: Strictly read-only mainnet market/wallet telemetry + Hyperliquid Testnet/Paper execution (`SL-TN-*`). Zero seed phrases, zero private keys, zero wallet signing popups.
- **WebView-Safe Pairing**: Rotatable 6-digit pairing code (`SL-XXXXXX`) — zero Google OAuth inside Even App WebViews.
- **Strict Secret Isolation**: Optional Telegram Bot token stays in server RAM only; optional BYO Whisper STT key stays in browser `localStorage` (`type="password"`) only.

---

## Pre-Existing Open Source vs. Built Fresh (`Nov 23 – Nov 29, 2026`)
- **Pre-existing public OSS packages (prior to Nov 23)**: `@evenrealities/even_hub_sdk@0.0.16`, `@evenrealities/pretext@0.1.4`, `@evenrealities/evenhub-cli@0.2.0`, `@evenrealities/evenhub-simulator@0.9.5`, `express`, `cors`, `vite`, `typescript`, `vitest`.
- **Built 100% fresh during hackathon window**: All `Sightline G2` source code (`src/`, `server/`, `tests/`), `StandaloneCorsTransport` dual-transport engine, `DualModeG2Bridge`, `200×100` `2x` pixel-art sparkline PNG encoder, `l2Book` VWAP & `clearinghouseState` liquidation watch math, Tactile Safety Trio (`1s` tap lock, `10s` quote TTL, `5s` `PENDING_UNDO`), Public Privacy Mask (`$•••`), RMS-gated voice pipeline, Titanium G2 Eyewear Studio UI (Dark + Clean Daylight), and 20-test Vitest suite.

---

## Top 5 Even Hub SDK & Partner API Feature Requests

1. **Even Hub SDK (`@evenrealities/even_hub_sdk`) — Explicit Helper for Protobuf Zero-Value `CLICK_EVENT`**:
   Normalizing present tap envelopes (`CLICK_EVENT = 0` omitted on protobuf3 wire) inside `fromJson` or exposing `event.isTap()` would prevent naive apps from treating `audioEvent` PCM frames as phantom taps.
2. **Even Hub Firmware & Simulator — Align Container/Image Caps + Native 1D Sparkline Primitive**:
   Aligning `@evenrealities/evenhub-simulator` caps (`<= 4` containers, `<= 200×100` images) with SDK protocol caps (`12` containers, `288×144` images) and offering a native 1D sparkline primitive (16–32 ints instead of PNG bytes) would cut BLE frame latency (~104ms).
3. **Even Hub Platform — Low-Power Declarative Glance Wake Webhook**:
   Allowing a push webhook to wake the G2 waveguide for 4 seconds on urgent liquidation or VIP alerts without keeping the WebView active would dramatically extend battery life.
4. **Telegram Bot API — Ephemeral Single-Thread Device-Code Pairing Tokens**:
   Short-lived 6-digit device-code tokens scoped to one thread (`read_messages` + `send_reply`) would let smart-glasses users connect priority chats without full `@BotFather` setup.
5. **Polymarket Gamma & Hyperliquid Info APIs — Inline 12-Point Hourly Sparkline Array**:
   Including a compact 12-point hourly trajectory inline in `/events` and `metaAndAssetCtxs` would eliminate secondary CLOB/candle requests over mobile BLE connections.

---

## License
Released under the [MIT License](LICENSE).
