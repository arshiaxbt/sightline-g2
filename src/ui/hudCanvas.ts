import type { MirroredHudSnapshot } from '../bridge/g2Bridge';
import { G2_CANVAS_HEIGHT, G2_CANVAS_WIDTH } from '../g2/formatter';
import { SPARK_HEIGHT, SPARK_WIDTH } from '../g2/sparklinePng';

let cachedOffscreenSpark: HTMLCanvasElement | null = null;

function getOffscreenSparkCanvas(w: number, h: number): HTMLCanvasElement {
  if (!cachedOffscreenSpark) {
    cachedOffscreenSpark = document.createElement('canvas');
  }
  if (cachedOffscreenSpark.width !== w) cachedOffscreenSpark.width = w;
  if (cachedOffscreenSpark.height !== h) cachedOffscreenSpark.height = h;
  return cachedOffscreenSpark;
}

/**
 * Transparent Optical Waveguide Compositor (`576x288` Even G2 Micro-LED).
 * Renders active LVGL focus frames (`borderWidth: 1, borderRadius: 6`) + alpha-blended `200x100` `2x` sparklines.
 */
export function renderHudMirrorCanvas(
  canvas: HTMLCanvasElement,
  snapshot: MirroredHudSnapshot,
  sparkPixels: Uint8Array | null,
  waveformPhase = 0,
): void {
  if (canvas.width !== G2_CANVAS_WIDTH) canvas.width = G2_CANVAS_WIDTH;
  if (canvas.height !== G2_CANVAS_HEIGHT) canvas.height = G2_CANVAS_HEIGHT;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, G2_CANVAS_WIDTH, G2_CANVAS_HEIGHT);

  ctx.fillStyle = 'rgba(60, 250, 68, 0.022)';
  for (let y = 0; y < G2_CANVAS_HEIGHT; y += 3) {
    ctx.fillRect(0, y, G2_CANVAS_WIDTH, 1);
  }

  for (const tc of snapshot.textContainers) {
    const isHeader =
      tc.containerName === 'header' ||
      tc.containerName === 'qaHeader' ||
      (tc.yPosition === 0 && tc.height <= 36);
    const isFooter =
      tc.containerName === 'footer' ||
      tc.containerName === 'qaFooter' ||
      tc.containerName === 'vcFooter' ||
      tc.containerName === 'cfFooter' ||
      tc.containerName === 'undoFooter' ||
      tc.yPosition >= 245;

    // Active LVGL Focus Frame strictly on containers declaring `borderWidth > 0` (`isEventCapture: 1`)
    if (tc.borderWidth > 0) {
      ctx.save();
      const alpha = Math.max(0.18, Math.min(0.65, (tc.borderColor || 6) / 16));
      ctx.strokeStyle = `rgba(60, 250, 68, ${alpha.toFixed(2)})`;
      ctx.lineWidth = tc.borderWidth;
      const r = Math.max(0, Math.min(10, tc.borderRadius || 6));
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(
          tc.xPosition + 0.5,
          tc.yPosition + 0.5,
          tc.width - 1,
          tc.height - 1,
          r,
        );
      } else {
        ctx.rect(tc.xPosition + 0.5, tc.yPosition + 0.5, tc.width - 1, tc.height - 1);
      }
      ctx.stroke();
      ctx.restore();
    }

    const pad = tc.paddingLength + tc.borderWidth;
    const innerX = tc.xPosition + pad + (tc.isEventCapture === 1 ? 4 : 0);
    const innerY = tc.yPosition + pad;
    const maxW = Math.max(24, tc.width - pad * 2 - (tc.isEventCapture === 1 ? 6 : 0));

    if (tc.isEventCapture === 1) {
      ctx.fillStyle = 'rgba(60, 250, 68, 0.72)';
      ctx.fillRect(tc.xPosition + 4, innerY + 3, 2, 13);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(tc.xPosition, tc.yPosition, tc.width, tc.height);
    ctx.clip();
    ctx.textBaseline = 'top';

    const rawLines = tc.content.split('\n');
    let cursorY = innerY + 1;
    const lineStep = isHeader || isFooter ? 21 : 27;

    for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
      const rawLine = rawLines[lineIdx];

      if (isHeader) {
        ctx.font = '500 12.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = 'rgba(60, 250, 68, 0.66)';
        ctx.shadowBlur = 0;
      } else if (isFooter) {
        ctx.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = 'rgba(60, 250, 68, 0.58)';
        ctx.shadowBlur = 0;
      } else if (lineIdx === 0 && tc.containerName !== 'qaMenu') {
        ctx.font = '600 13.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = 'rgba(60, 250, 68, 0.84)';
        ctx.shadowBlur = 0;
      } else if (
        /\b(YES\s+\d|-PERP\b|VWAP\b|Max risk\b|Receipt ->|Alert ->|Open\s+(Short|Long)|Nearest Liq|Equity\b|Sending in\b)/i.test(
          rawLine,
        )
      ) {
        ctx.font = '500 13.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = 'rgba(60, 250, 68, 0.92)';
        ctx.shadowColor = 'rgba(60, 250, 68, 0.24)';
        ctx.shadowBlur = 3;
      } else {
        ctx.font = '500 15px "Space Grotesk", "IBM Plex Sans", system-ui, sans-serif';
        ctx.fillStyle = '#3CFA44';
        ctx.shadowColor = 'rgba(60, 250, 68, 0.36)';
        ctx.shadowBlur = 5;
      }

      const words = rawLine.split(' ');
      let current = '';
      for (const word of words) {
        const test = current ? `${current} ${word}` : word;
        if (ctx.measureText(test).width <= maxW || !current) {
          current = test;
        } else {
          ctx.fillText(current, innerX, cursorY);
          cursorY += lineStep;
          current = word;
        }
      }
      if (current || rawLine === '') {
        ctx.fillText(current, innerX, cursorY);
        cursorY += lineStep;
      }
      if (cursorY > tc.yPosition + tc.height - 4) break;
    }

    ctx.restore();
  }

  // Alpha-blended 200x100 `2x` Sparkline Composite
  for (const img of snapshot.imageContainers) {
    if (!sparkPixels || sparkPixels.length < SPARK_WIDTH * SPARK_HEIGHT) continue;
    const w = Math.min(img.width, SPARK_WIDTH);
    const h = Math.min(img.height, SPARK_HEIGHT);
    const offscreen = getOffscreenSparkCanvas(w, h);
    const octx = offscreen.getContext('2d');
    if (!octx) continue;

    const imageData = octx.createImageData(w, h);
    const dst = imageData.data;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const lum = sparkPixels[y * SPARK_WIDTH + x] ?? 0;
        const idx = (y * w + x) * 4;
        if (lum === 0) {
          dst[idx + 3] = 0;
        } else {
          dst[idx] = 60;
          dst[idx + 1] = 250;
          dst[idx + 2] = 68;
          dst[idx + 3] = Math.min(255, Math.round(lum * 1.05));
        }
      }
    }
    octx.putImageData(imageData, 0, 0);

    ctx.save();
    ctx.shadowColor = 'rgba(60, 250, 68, 0.35)';
    ctx.shadowBlur = 4;
    ctx.drawImage(offscreen, img.xPosition, img.yPosition);
    ctx.restore();
  }

  if (snapshot.micOpen) {
    ctx.save();
    ctx.fillStyle = '#3CFA44';
    ctx.shadowColor = 'rgba(60, 250, 68, 0.4)';
    ctx.shadowBlur = 4;
    const startX = 424;
    const centerY = 198;
    for (let b = 0; b < 16; b++) {
      const wave =
        Math.abs(Math.sin(waveformPhase + b * 0.55)) * 0.65 +
        Math.abs(Math.cos(waveformPhase * 1.4 - b * 0.35)) * 0.35;
      const halfH = Math.max(2, Math.round(wave * 17));
      ctx.fillRect(startX + b * 8, centerY - halfH, 4, halfH * 2);
    }
    ctx.restore();
  }
}
