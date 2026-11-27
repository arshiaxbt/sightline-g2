/**
 * Sightline G2 — Pure TypeScript 200x100 4-bit Grayscale Optical Sparkline Renderer + RFC-2083 PNG Encoder.
 *
 * Upgrades:
 *  - Full `200x100` simulator-max image container (`SPARK_WIDTH = 200`, `SPARK_HEIGHT = 100`)
 *  - `2x` scaled (`10x14 px`) bold pixel-art headline metric (`YES 64¢`, `$1,682`, `LIQ 14%`)
 *  - `1x` (`5x7 px`) right-aligned delta pill badge
 *  - `2px` anti-aliased bright trajectory (`y: 26..80`) + vertical luminance gradient fill
 *  - `L ...` / `H ...` 24h range bounds (`y: 88..95`) + subtle `1px` rounded border (`lum 55`)
 */

export const SPARK_WIDTH = 200;
export const SPARK_HEIGHT = 100;

const FONT_5X7: Record<string, number[]> = {
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ',': [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
  ':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  '%': [0x19, 0x19, 0x02, 0x04, 0x08, 0x13, 0x13],
  '$': [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '¢': [0x04, 0x0e, 0x10, 0x10, 0x10, 0x0e, 0x04],
  '•': [0x00, 0x0e, 0x1f, 0x1f, 0x0e, 0x00, 0x00],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
};

function gray4(level0to15: number): number {
  const clamped = Math.max(0, Math.min(15, Math.round(level0to15)));
  return clamped * 17;
}

function setPx(buf: Uint8Array, w: number, h: number, x: number, y: number, lum: number): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= w || iy < 0 || iy >= h) return;
  const idx = iy * w + ix;
  if (lum > buf[idx]) {
    buf[idx] = lum;
  }
}

function drawBitmapText(
  buf: Uint8Array,
  w: number,
  h: number,
  text: string,
  startX: number,
  startY: number,
  lum: number,
): void {
  let cursorX = startX;
  for (let i = 0; i < text.length; i++) {
    const rawCh = text[i];
    const key = rawCh === '¢' || rawCh === '•' ? rawCh : rawCh.toUpperCase();
    const glyph = FONT_5X7[key] ?? FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits >> (4 - col)) & 1) {
          setPx(buf, w, h, cursorX + col, startY + row, lum);
        }
      }
    }
    cursorX += 6;
    if (cursorX + 5 >= w - 2) break;
  }
}

/**
 * Renders bold `2x` scaled (`10x14 px`) headline telemetry at top-left of the 200x100 frame.
 */
function drawBitmapText2x(
  buf: Uint8Array,
  w: number,
  h: number,
  text: string,
  startX: number,
  startY: number,
  lum: number,
  maxRightX: number,
): void {
  let cursorX = startX;
  for (let i = 0; i < text.length; i++) {
    if (cursorX + 10 > maxRightX) break;
    const rawCh = text[i];
    const key = rawCh === '¢' || rawCh === '•' ? rawCh : rawCh.toUpperCase();
    const glyph = FONT_5X7[key] ?? FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col++) {
        if ((bits >> (4 - col)) & 1) {
          const px = cursorX + col * 2;
          const py = startY + row * 2;
          setPx(buf, w, h, px, py, lum);
          setPx(buf, w, h, px + 1, py, lum);
          setPx(buf, w, h, px, py + 1, lum);
          setPx(buf, w, h, px + 1, py + 1, lum);
        }
      }
    }
    cursorX += rawCh === ' ' ? 7 : rawCh === '.' || rawCh === ',' ? 6 : 11;
  }
}

function drawRounded1pxBorder(buf: Uint8Array, w: number, h: number, lum: number): void {
  for (let x = 3; x <= w - 4; x++) {
    setPx(buf, w, h, x, 0, lum);
    setPx(buf, w, h, x, h - 1, lum);
  }
  for (let y = 3; y <= h - 4; y++) {
    setPx(buf, w, h, 0, y, lum);
    setPx(buf, w, h, w - 1, y, lum);
  }
  // Rounded corner chamfers (radius ~3px)
  const corners: Array<[number, number]> = [
    [2, 1],
    [1, 2],
    [w - 3, 1],
    [w - 2, 2],
    [2, h - 2],
    [1, h - 3],
    [w - 3, h - 2],
    [w - 2, h - 3],
  ];
  for (const [cx, cy] of corners) {
    setPx(buf, w, h, cx, cy, lum);
  }
}

function drawAntiAliasedLine2px(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  lum: number,
): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    const iy = Math.floor(y);
    const frac = y - iy;
    setPx(buf, w, h, x, iy, Math.round(lum * (1 - frac * 0.35)));
    setPx(buf, w, h, x, iy + 1, Math.round(lum * (0.55 + frac * 0.45)));
    setPx(buf, w, h, x, iy - 1, Math.round(lum * 0.28));
  }
}

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(typeAscii: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = typeAscii.charCodeAt(i);
  }
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return out;
}

export function encodeGrayscalePng(
  pixels: Uint8Array,
  width = SPARK_WIDTH,
  height = SPARK_HEIGHT,
): Uint8Array {
  const rowStride = width + 1;
  const rawLen = rowStride * height;
  const rawScanlines = new Uint8Array(rawLen);

  for (let y = 0; y < height; y++) {
    const dstOffset = y * rowStride;
    rawScanlines[dstOffset] = 0;
    rawScanlines.set(pixels.subarray(y * width, (y + 1) * width), dstOffset + 1);
  }

  const maxBlock = 65535;
  const numBlocks = Math.max(1, Math.ceil(rawLen / maxBlock));
  const zlibBytes = new Uint8Array(2 + numBlocks * 5 + rawLen + 4);
  zlibBytes[0] = 0x78;
  zlibBytes[1] = 0x01;

  let ptr = 2;
  let remaining = rawLen;
  let srcPtr = 0;
  for (let b = 0; b < numBlocks; b++) {
    const chunkLen = Math.min(maxBlock, remaining);
    const isFinal = b === numBlocks - 1 ? 1 : 0;
    zlibBytes[ptr++] = isFinal;
    zlibBytes[ptr++] = chunkLen & 0xff;
    zlibBytes[ptr++] = (chunkLen >>> 8) & 0xff;
    const nlen = (~chunkLen) & 0xffff;
    zlibBytes[ptr++] = nlen & 0xff;
    zlibBytes[ptr++] = (nlen >>> 8) & 0xff;
    zlibBytes.set(rawScanlines.subarray(srcPtr, srcPtr + chunkLen), ptr);
    ptr += chunkLen;
    srcPtr += chunkLen;
    remaining -= chunkLen;
  }

  const adler = adler32(rawScanlines);
  const zView = new DataView(zlibBytes.buffer);
  zView.setUint32(ptr, adler, false);

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 0;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', zlibBytes);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const total = signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  const png = new Uint8Array(total);
  let offset = 0;
  png.set(signature, offset);
  offset += signature.length;
  png.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  png.set(idatChunk, offset);
  offset += idatChunk.length;
  png.set(iendChunk, offset);
  return png;
}

export interface SparklineRenderInput {
  series: number[];
  topLabel: string;
  deltaLabel: string;
  lowLabel?: string;
  highLabel?: string;
  gaugeRatio: number;
  width?: number;
  height?: number;
}

export interface SparklineRenderOutput {
  width: number;
  height: number;
  pixels: Uint8Array;
  pngBytes: Uint8Array;
}

export function renderSparklineGauge(input: SparklineRenderInput): SparklineRenderOutput {
  const width = Math.min(200, Math.max(20, input.width ?? SPARK_WIDTH));
  const height = Math.min(100, Math.max(20, input.height ?? SPARK_HEIGHT));
  const pixels = new Uint8Array(width * height);

  // Subtle 1px rounded border (luminance 55)
  drawRounded1pxBorder(pixels, width, height, 55);

  // Normalize lowercase 'c' suffix on cents labels to crisp '¢' glyph
  const cleanTop = input.topLabel.replace(/(\d)c\b/gi, '$1¢').slice(0, 12);
  const cleanDelta = input.deltaLabel.replace(/(\d)c\b/gi, '$1¢').slice(0, 9);

  // Right-aligned 1x 5x7 delta pill badge
  const pillW = cleanDelta.length * 6 + 6;
  const pillLeft = Math.max(122, width - 6 - pillW);
  for (let py = 5; py <= 16; py++) {
    for (let px = pillLeft; px < pillLeft + pillW && px < width - 3; px++) {
      if (
        (py === 5 || py === 16) &&
        (px === pillLeft || px === pillLeft + pillW - 1)
      ) {
        continue;
      }
      setPx(pixels, width, height, px, py, 36);
    }
  }
  drawBitmapText(pixels, width, height, cleanDelta, pillLeft + 3, 7, gray4(13));

  // Bold 2x (10x14 px) primary metric headline at top-left
  drawBitmapText2x(pixels, width, height, cleanTop, 6, 5, gray4(15), pillLeft - 4);

  // Plot 2px anti-aliased sparkline curve in y = 26..80
  const series = input.series.length >= 2 ? input.series : [50, 52, 51, 54, 56];
  const minVal = Math.min(...series);
  const maxVal = Math.max(...series);
  const span = Math.max(0.0001, maxVal - minVal);

  const plotLeft = 6;
  const plotRight = width - 8;
  const plotTop = 26;
  const plotBottom = Math.min(80, height - 18);

  const midY = Math.round((plotTop + plotBottom) / 2);
  for (let x = plotLeft; x <= plotRight; x += 5) {
    setPx(pixels, width, height, x, midY, gray4(2));
  }

  const coords: Array<{ x: number; y: number }> = series.map((val, idx) => {
    const x = plotLeft + (idx / (series.length - 1)) * (plotRight - plotLeft);
    const norm = (val - minVal) / span;
    const y = plotBottom - norm * (plotBottom - plotTop);
    return { x, y };
  });

  // Smooth vertical luminance gradient underneath trajectory
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const xStart = Math.round(p0.x);
    const xEnd = Math.round(p1.x);
    for (let x = xStart; x <= xEnd; x++) {
      const t = xEnd === xStart ? 0 : (x - xStart) / (xEnd - xStart);
      const curveY = Math.round(p0.y + (p1.y - p0.y) * t);
      for (let y = curveY + 1; y <= plotBottom; y++) {
        const fade = Math.max(0, 1 - (y - curveY) / Math.max(1, plotBottom - plotTop + 4));
        const lum = Math.round(12 + fade * 52);
        setPx(pixels, width, height, x, y, lum);
      }
    }
  }

  // 2px anti-aliased bright curve
  for (let i = 0; i < coords.length - 1; i++) {
    drawAntiAliasedLine2px(
      pixels,
      width,
      height,
      coords[i].x,
      coords[i].y,
      coords[i + 1].x,
      coords[i + 1].y,
      gray4(14),
    );
  }

  // Live endpoint beacon
  const last = coords[coords.length - 1];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (Math.abs(dx) + Math.abs(dy) <= 3) {
        setPx(pixels, width, height, last.x + dx, last.y + dy, gray4(15));
      }
    }
  }

  // Bottom 24h Low / High range bounds (y = 88..95)
  if (height >= 96) {
    const lowTxt = (input.lowLabel ?? `L ${minVal.toFixed(minVal >= 100 ? 0 : 1)}`)
      .replace(/(\d)c\b/gi, '$1¢')
      .slice(0, 13);
    const highTxt = (input.highLabel ?? `H ${maxVal.toFixed(maxVal >= 100 ? 0 : 1)}`)
      .replace(/(\d)c\b/gi, '$1¢')
      .slice(0, 13);
    drawBitmapText(pixels, width, height, lowTxt, 6, height - 11, gray4(9));
    const highX = Math.max(104, width - 6 - highTxt.length * 6);
    drawBitmapText(pixels, width, height, highTxt, highX, height - 11, gray4(9));
  }

  return {
    width,
    height,
    pixels,
    pngBytes: encodeGrayscalePng(pixels, width, height),
  };
}
