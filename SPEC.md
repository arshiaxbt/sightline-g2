# Sightline G2 — Optical Architecture & Hardware Specification

- **Application**: `Sightline G2` (`com.sightline.g2` · `v2.0.0`)
- **Target Hardware**: Even Realities G2 (`576×288` 4-bit monochrome green micro-LED waveguide) + Even R1 Ring
- **SDK & Tooling**: `@evenrealities/even_hub_sdk@0.0.16`, `@evenrealities/pretext@0.1.4`, `@evenrealities/evenhub-cli@0.2.0`, `@evenrealities/evenhub-simulator@0.9.5`

---

## 1. Hardware & Protocol Invariants

Every screen rendered by `Sightline G2` enforces both SDK protocol validation (`validateEvenHubPageContainer`) and `@evenrealities/evenhub-simulator@0.9.5` physical bounds:

1. **Container Cap**: `1 <= containerTotalNum <= 4` across all modes (`Signal Deck`, `Live Wallet Liquidation HUD`, `Action Drawer`, `Voice Capture`, `Guarded Confirm`, `5s Tactile Undo`, and `Verified Receipt`).
2. **Single Event-Capture Rule**: Exactly one container per screen defines `isEventCapture: 1`, framed with a single rounded LVGL focus border (`borderWidth: 1, borderColor: 6, borderRadius: 6, paddingLength: 6`). Image containers never set `isEventCapture`.
3. **Sparkline Image Budget (`200×100` 4-bit Grayscale PNG)**:
   - Strictly within the `200×100` simulator image limit (`x: 376, y: 68, width: 200, height: 100`).
   - Renders `2x` (`10×14 px`) bold pixel-art primary telemetry (`YES 35¢`, `$1,682`, `LIQ 99%`), delta pill, `2px` anti-aliased curve over real 24h Polymarket CLOB / Hyperliquid `1h` candle series, and 24h `L / H` bounds.
   - Serialized through a single-flight Promise queue (`updateImageRawData`) so concurrent BLE transfers never interleave.
4. **Protobuf Zero-Value Tap Isolation & Firmware Guards**:
   - Handles `OsEventTypeList.CLICK_EVENT === 0` (`eventType: undefined` on wire) strictly inside `sysEvent` / `textEvent` / `listEvent` envelopes so `audioEvent` PCM frames never trigger phantom clicks.
   - Deduplicates identical `sysEvent` ordinals within `600ms`, normalizes `FOREGROUND_ENTER` / `FOREGROUND_EXIT`, and invokes `shutDownPageContainer(1)` on root `DOUBLE_CLICK_EVENT`.

---

## 2. Autonomous Dual-Transport Architecture

1. **`Express Proxy` Mode (`npm start` on `127.0.0.1:4101`)**:
   - Enables RAM-only Telegram Bot API polling/sending (`SL-XXXXXX` 6-digit pairing), server-cached Polymarket/Hyperliquid market depth, and WAV framing on `/api/stt`.
2. **`Direct Live CORS` Standalone Mode (`https://arshiaxbt.github.io/sightline-g2/` & `sightline-g2.ehpk`)**:
   - Automatically activates when `/api/health` is unreachable (`1,200ms` timeout).
   - Queries whitelisted CORS endpoints directly (`gamma-api.polymarket.com`, `clob.polymarket.com/prices-history`, `api.hyperliquid.xyz/info` `metaAndAssetCtxs`, `candleSnapshot`, `l2Book`, `clearinghouseState`) and persists state via `bridge.setLocalStorage` / `localStorage`.

---

## 3. Execution & Voice Safety Guarantees

- **Zero Real-Fund Custody**: Strictly read-only mainnet telemetry (`clearinghouseState` `0x...` wallet watch) + Hyperliquid Testnet/Paper execution (`SL-TN-*`, `$0` real funds).
- **Tactile Safety Trio**: `1,000ms` screen-transition tap lock, `10s` stale-quote expiry + `1%` (`> 100 bps`) adverse price-drift block with live `l2Book` VWAP preview, and a `5s` tactile Undo window (`PENDING_UNDO`) before any write dispatches.
- **Public Privacy Mask (`$•••`)**: Redacts dollar notional, equity, margin, and PnL values on the waveguide when enabled.
- **Honest RMS Voice Gate**: Computes 16-bit PCM RMS (`computePcm16Rms >= 150`); silent or unrecognized audio transitions safely to a retry prompt and never defaults to a synthetic order.
