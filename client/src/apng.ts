// Real APNG encoder + ZIP writer, all client-side.
// APNG structure: signature, IHDR, acTL, fcTL+IDAT (frame 0, also the
// default image), then fcTL+fdAT for every following frame, IEND.

export type AnimType = "bounce" | "sway" | "pulse" | "slide" | "spin";

export interface AnimSettings {
  animType: AnimType;
  intensity: number; // 1..10
  frames: number; // 5..20
  seconds: number; // 1..4
  loops: number; // 1..4, seconds*loops<=4
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Incremental CRC32 over streamed chunks (W-LT3-04). */
export function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function crc32OfBlob(blob: Blob, signal?: AbortSignal): Promise<number> {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    throwIfAborted(signal);
    const { done, value } = await reader.read();
    if (done) break;
    if (value) crc = crc32Update(crc, value);
  }
  return crc;
}

function u32be(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}
function u16be(value: number): Uint8Array {
  return new Uint8Array([(value >>> 8) & 0xff, value & 0xff]);
}
function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = ascii(type);
  const crc = crc32(concat([typeBytes, data]));
  return concat([u32be(data.length), typeBytes, data, u32be(crc)]);
}

interface PngParts {
  ihdr: Uint8Array;
  idat: Uint8Array; // concatenated IDAT payloads
}

function parsePng(bytes: Uint8Array): PngParts {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== signature[i]) throw new Error("不是有效的 PNG 資料");
  }
  let ihdr: Uint8Array | null = null;
  const idatParts: Uint8Array[] = [];
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length =
      ((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0);
    const type = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    );
    const data = bytes.slice(offset + 8, offset + 8 + length);
    if (type === "IHDR") ihdr = data;
    if (type === "IDAT") idatParts.push(data);
    offset += 12 + length;
    if (type === "IEND") break;
  }
  if (!ihdr || idatParts.length === 0) throw new Error("PNG 缺少 IHDR 或 IDAT");
  return { ihdr, idat: concat(idatParts) };
}

/** Motion transform for frame phase t in [0,1). Returns canvas-space offsets. */
export function motionAt(settings: AnimSettings, t: number) {
  const k = settings.intensity / 5; // 1 = default strength
  const wave = Math.sin(2 * Math.PI * t);
  switch (settings.animType) {
    case "bounce":
      return { x: 0, y: -16 * k * (0.5 - 0.5 * Math.cos(2 * Math.PI * t)), rotate: 0, scale: 1 };
    case "sway":
      return { x: 0, y: 0, rotate: (7 * k * wave * Math.PI) / 180, scale: 1 };
    case "pulse":
      return { x: 0, y: 0, rotate: 0, scale: 1 + 0.07 * k * wave };
    case "slide":
      return { x: 20 * k * wave, y: 0, rotate: 0, scale: 1 };
    case "spin":
      return {
        x: 0,
        y: -6 * k * (0.5 - 0.5 * Math.cos(2 * Math.PI * t)),
        rotate: (16 * k * wave * Math.PI) / 180,
        scale: 1 + 0.03 * k * wave,
      };
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("圖片載入失敗"));
    img.src = src;
  });
}

async function imageFromUrl(url: string): Promise<HTMLImageElement> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("圖片下載失敗");
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await loadImage(objectUrl);
  } finally {
    // Keep the object URL alive until draw completes; callers draw right
    // after, so revoke on a delay instead of immediately.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
  }
}

/** Draw one animation frame onto a transparent canvas of w×h.
 * LT-04: the fit box is shrunk by the worst-case transformed bounding box
 * over the whole cycle, so even intensity 10 (slide ±40px, bounce -32px,
 * pulse 1.14x, spin ±32°) never clips outside the canvas. */
function drawFrame(
  img: HTMLImageElement,
  w: number,
  h: number,
  settings: AnimSettings,
  t: number,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法建立畫布");
  ctx.clearRect(0, 0, w, h);
  const margin = 4;
  const fit = Math.min((w - margin * 2) / img.naturalWidth, (h - margin * 2) / img.naturalHeight);
  let drawW = img.naturalWidth * fit;
  let drawH = img.naturalHeight * fit;
  const scaleX = w / 320;
  const scaleY = h / 270;
  // Sample the full cycle: artwork rect is x[-drawW/2, drawW/2],
  // y[-drawH, 0] around the bottom-center anchor before motion.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const corners: [number, number][] = [
    [-drawW / 2, -drawH], [drawW / 2, -drawH], [-drawW / 2, 0], [drawW / 2, 0],
    [0, -drawH], [-drawW / 2, -drawH / 2], [drawW / 2, -drawH / 2], [0, 0],
  ];
  for (let i = 0; i < 72; i++) {
    const m = motionAt(settings, i / 72);
    const cos = Math.cos(m.rotate);
    const sin = Math.sin(m.rotate);
    for (const [x, y] of corners) {
      const sx = x * m.scale;
      const sy = y * m.scale;
      const rx = sx * cos - sy * sin + m.x * scaleX;
      const ry = sx * sin + sy * cos + m.y * scaleY;
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
    }
  }
  const bboxW = maxX - minX;
  const bboxH = maxY - minY;
  const shrink = Math.min(1, (w - margin * 2) / bboxW, (h - margin * 2) / bboxH);
  drawW *= shrink;
  drawH *= shrink;
  // Anchor so the (shrunk) motion bounding box is centered in the canvas.
  const anchorX = w / 2 - ((minX + maxX) / 2) * shrink;
  const anchorY = h / 2 - ((minY + maxY) / 2) * shrink;
  const m = motionAt(settings, t);
  ctx.translate(anchorX + m.x * scaleX * shrink, anchorY + m.y * scaleY * shrink);
  ctx.rotate(m.rotate);
  ctx.scale(m.scale, m.scale);
  ctx.drawImage(img, -drawW / 2, -drawH, drawW, drawH);
  return canvas;
}

function canvasPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error("PNG 產生失敗"));
        return;
      }
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, "image/png");
  });
}

export interface ExportOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("匯出已取消", "AbortError");
}

/** Yield to the main thread so progress/cancel stay responsive (LT-07). */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Build a real APNG (extension .png) from a source image URL. */
export async function buildApng(
  imageUrl: string,
  w: number,
  h: number,
  settings: AnimSettings,
  options: ExportOptions = {},
): Promise<Blob> {
  throwIfAborted(options.signal);
  const img = await imageFromUrl(imageUrl);
  const frames: PngParts[] = [];
  for (let i = 0; i < settings.frames; i++) {
    throwIfAborted(options.signal);
    const t = i / settings.frames;
    const canvas = drawFrame(img, w, h, settings, t);
    frames.push(parsePng(await canvasPngBytes(canvas)));
    options.onProgress?.(i + 1, settings.frames);
    await yieldToMain();
  }
  const first = frames[0];
  if (!first) throw new Error("沒有畫格");
  const parts: Uint8Array[] = [];
  parts.push(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
  parts.push(chunk("IHDR", first.ihdr));
  parts.push(chunk("acTL", concat([u32be(settings.frames), u32be(settings.loops)])));
  let seq = 0;
  const fcTL = () => {
    const data = concat([
      u32be(seq++),
      u32be(w),
      u32be(h),
      u32be(0),
      u32be(0),
      u16be(settings.seconds), // delay numerator
      u16be(settings.frames), // delay denominator -> seconds/frames each
      new Uint8Array([0, 0]), // dispose: none, blend: source
    ]);
    return chunk("fcTL", data);
  };
  parts.push(fcTL());
  parts.push(chunk("IDAT", first.idat));
  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i];
    if (!frame) continue;
    parts.push(fcTL());
    parts.push(chunk("fdAT", concat([u32be(seq++), frame.idat])));
  }
  parts.push(chunk("IEND", new Uint8Array(0)));
  const bytes = concat(parts);
  return new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" });
}

/** Static PNG fitted into w×h transparent canvas (tab image). */
export async function buildStaticPng(
  imageUrl: string,
  w: number,
  h: number,
  options: ExportOptions = {},
): Promise<Blob> {
  throwIfAborted(options.signal);
  const img = await imageFromUrl(imageUrl);
  throwIfAborted(options.signal);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法建立畫布");
  const pad = Math.round(Math.min(w, h) * 0.04);
  const fit = Math.min((w - pad * 2) / img.naturalWidth, (h - pad * 2) / img.naturalHeight);
  const drawW = img.naturalWidth * fit;
  const drawH = img.naturalHeight * fit;
  ctx.drawImage(img, (w - drawW) / 2, (h - drawH) / 2, drawW, drawH);
  const bytes = await canvasPngBytes(canvas);
  return new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" });
}

/** Static LINE sticker PNG: fitted inside 370×320 with ~10px margin,
 * even width/height, transparency preserved, never upscaled. */
export async function buildStaticStickerPng(
  imageUrl: string,
  options: ExportOptions = {},
): Promise<{ blob: Blob; width: number; height: number }> {
  throwIfAborted(options.signal);
  const img = await imageFromUrl(imageUrl);
  throwIfAborted(options.signal);
  const margin = 10;
  const scale = Math.min(
    (370 - margin * 2) / img.naturalWidth,
    (320 - margin * 2) / img.naturalHeight,
    1,
  );
  const drawW = Math.max(1, Math.floor(img.naturalWidth * scale));
  const drawH = Math.max(1, Math.floor(img.naturalHeight * scale));
  const even = (v: number, max: number) => Math.min(max, v % 2 === 0 ? v : v + 1);
  const width = even(drawW + margin * 2, 370);
  const height = even(drawH + margin * 2, 320);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法建立畫布");
  ctx.drawImage(img, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
  const bytes = await canvasPngBytes(canvas);
  return { blob: new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" }), width, height };
}

// --- ZIP (stored entries; PNG data is already compressed) ---

export interface ZipEntry {
  name: string;
  blob: Blob;
}

const u16le = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
const u32le = (v: number) =>
  new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);

/** Incremental ZIP builder (W-LT3-04): entries are added one at a time
 * as Blob parts with streamed CRC, so the caller can generate, add and
 * release each file without retaining the whole set. */
export class ZipBuilder {
  private parts: BlobPart[] = [];
  private centralParts: Uint8Array[] = [];
  private offset = 0;
  private count = 0;
  private dosTime: number;
  private dosDate: number;

  constructor() {
    const now = new Date();
    this.dosTime =
      ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    this.dosDate =
      (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0xf) << 5) | (now.getDate() & 0x1f);
  }

  async add(name: string, blob: Blob, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const nameBytes = ascii(name);
    const crc = await crc32OfBlob(blob, signal);
    const dataLength = blob.size;
    const local = concat([
      u32le(0x04034b50),
      u16le(20),
      u16le(0x0800), // UTF-8 filename flag
      u16le(0), // stored
      u16le(this.dosTime),
      u16le(this.dosDate),
      u32le(crc),
      u32le(dataLength),
      u32le(dataLength),
      u16le(nameBytes.length),
      u16le(0),
      nameBytes,
    ]);
    this.parts.push(local.buffer as ArrayBuffer, blob);
    this.centralParts.push(
      concat([
        u32le(0x02014b50),
        u16le(20),
        u16le(20),
        u16le(0x0800),
        u16le(0),
        u16le(this.dosTime),
        u16le(this.dosDate),
        u32le(crc),
        u32le(dataLength),
        u32le(dataLength),
        u16le(nameBytes.length),
        u16le(0),
        u16le(0),
        u16le(0),
        u16le(0),
        u32le(0),
        u32le(this.offset),
        nameBytes,
      ]),
    );
    this.offset += local.length + dataLength;
    this.count += 1;
    await yieldToMain();
  }

  finish(): Blob {
    const central = concat(this.centralParts);
    const end = concat([
      u32le(0x06054b50),
      u16le(0),
      u16le(0),
      u16le(this.count),
      u16le(this.count),
      u32le(central.length),
      u32le(this.offset),
      u16le(0),
    ]);
    return new Blob([...this.parts, central.buffer as ArrayBuffer, end.buffer as ArrayBuffer], {
      type: "application/zip",
    });
  }
}

export async function buildZip(entries: ZipEntry[], options: ExportOptions = {}): Promise<Blob> {
  const builder = new ZipBuilder();
  let index = 0;
  for (const entry of entries) {
    await builder.add(entry.name, entry.blob, options.signal);
    index += 1;
    options.onProgress?.(index, entries.length);
  }
  return builder.finish();
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Read dimensions and the sniffed format from the file header (PNG
 * IHDR / JPEG SOF / WebP) before decoding, so oversized images are
 * rejected without allocating a full bitmap (W-LT4-03). The format is
 * sniffed from magic bytes, not the declared type, so the EXIF
 * width/height-swap allowance can be limited to real JPEGs exactly as
 * the server does (W-LT7-01).
 *
 * W-LT7-03: a JPEG is read once, whole, and its segments are scanned
 * in memory — at most two reads total (header sniff + whole file),
 * never a slice read per segment, so a crafted file with thousands of
 * segments cannot force thousands of async slice reads. W-LT8-02:
 * the whole-file read bound is exactly the 12MB upload cap
 * (MAX_UPLOAD_BYTES, shared with the upload path); a larger file is
 * refused before any read, so no path ever reads more than the cap.
 * Large-EXIF legal files are unaffected: EXIF segments are
 * skipped by offset in memory. Padding 0xFF bytes and standalone
 * markers (TEM/RSTn/SOI) are handled; the walk is capped at 4096
 * segments as a sanity bound (W-LT6-03). */
export type HeaderFormat = "png" | "jpeg" | "webp";
export interface HeaderDimensions {
  width: number;
  height: number;
  format: HeaderFormat;
}

const HEADER_SNIFF_BYTES = 262144;
/** Single source of truth for the upload size cap (12MB); the header
 * scan's whole-file read is bounded by the same value (W-LT8-02). */
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

function scanJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2;
  for (let guard = 0; guard < 4096 && offset < bytes.length; guard++) {
    if (bytes[offset] !== 0xff) return null;
    // Skip padding 0xFF bytes; the marker is the first non-FF byte.
    let pos = offset + 1;
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) return null;
    const marker = bytes[pos] ?? 0;
    if (marker === 0x00) return null;
    if (marker === 0xd9 || marker === 0xda) return null; // EOI/SOS before SOF
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset = pos + 1; // standalone marker, no length field
      continue;
    }
    if (pos + 3 >= bytes.length) return null;
    const length = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (pos + 7 >= bytes.length) return null;
      return {
        height: ((bytes[pos + 4] ?? 0) << 8) | (bytes[pos + 5] ?? 0),
        width: ((bytes[pos + 6] ?? 0) << 8) | (bytes[pos + 7] ?? 0),
      };
    }
    offset = pos + 1 + length;
  }
  return null;
}

export async function headerDimensions(file: Blob): Promise<HeaderDimensions | null> {
  // Over-cap files are rejected by the upload path before this runs;
  // refuse here too, before reading anything, as defense in depth.
  if (file.size > MAX_UPLOAD_BYTES) return null;
  const buf = new Uint8Array(
    await file.slice(0, Math.min(file.size, HEADER_SNIFF_BYTES)).arrayBuffer(),
  );
  const u32be = (o: number) =>
    ((buf[o] ?? 0) * 0x1000000) +
    ((buf[o + 1] ?? 0) << 16) +
    ((buf[o + 2] ?? 0) << 8) +
    (buf[o + 3] ?? 0);
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  ) {
    return { width: u32be(16), height: u32be(20), format: "png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    // One whole-file read (bounded) instead of per-segment slices.
    const bytes =
      file.size <= buf.length ? buf : new Uint8Array(await file.arrayBuffer());
    const dims = scanJpegDimensions(bytes);
    return dims ? { ...dims, format: "jpeg" } : null;
  }
  if (
    buf.length >= 30 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    const fourcc = String.fromCharCode(buf[12] ?? 0, buf[13] ?? 0, buf[14] ?? 0, buf[15] ?? 0);
    if (fourcc === "VP8X") {
      const w = (buf[24] ?? 0) | ((buf[25] ?? 0) << 8) | ((buf[26] ?? 0) << 16);
      const h = (buf[27] ?? 0) | ((buf[28] ?? 0) << 8) | ((buf[29] ?? 0) << 16);
      return { width: w + 1, height: h + 1, format: "webp" };
    }
    if (fourcc === "VP8L" && buf[20] === 0x2f) {
      const bits =
        (buf[21] ?? 0) | ((buf[22] ?? 0) << 8) | ((buf[23] ?? 0) << 16) | ((buf[24] ?? 0) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, format: "webp" };
    }
    if (fourcc === "VP8 ") {
      return {
        width: ((buf[26] ?? 0) | ((buf[27] ?? 0) << 8)) & 0x3fff,
        height: ((buf[28] ?? 0) | ((buf[29] ?? 0) << 8)) & 0x3fff,
        format: "webp",
      };
    }
  }
  return null;
}

/** W-LT10-02: a stored export calibration (ms per encoded frame) is
 * only trusted inside a physically plausible range; tampered or
 * corrupt localStorage values (near-zero, huge, non-numeric) are
 * ignored so the estimate falls back to the conservative first-run
 * band instead of producing a distorted prediction. */
export const CALIBRATION_MIN_MS_PER_FRAME = 5;
// Upper bound is generous (1s/frame) so a genuinely very slow device
// still records its calibration instead of staying on the conservative
// first-run band forever (W-LT11-02); anything beyond is treated as
// tampered/corrupt and ignored.
export const CALIBRATION_MAX_MS_PER_FRAME = 1000;
export function parseCalibratedMsPerFrame(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  if (value < CALIBRATION_MIN_MS_PER_FRAME || value > CALIBRATION_MAX_MS_PER_FRAME) {
    return null;
  }
  return value;
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MB`;
}
