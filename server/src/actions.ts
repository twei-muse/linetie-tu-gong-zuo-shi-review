import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import * as schema from "./schema";

const DEFAULT_PHRASES = [
  "早安", "謝謝", "收到", "哈哈", "加油", "晚安", "好喔", "真的嗎",
  "辛苦了", "沒問題", "等我一下", "太棒了", "想你了", "肚子餓", "衝啊", "拜拜",
  "好想睡", "救命啊", "愛你喔", "生氣了", "好好吃", "出發囉", "恭喜", "晚點聊",
];

const statusEnum = z.enum(["planning", "drawing", "animating", "ready", "submitted", "published"]);
const kindEnum = z.enum(["static", "animated"]);
const animEnum = z.enum(["bounce", "sway", "pulse", "slide", "spin"]);
const checksSchema = z.object({
  phraseFinal: z.boolean().default(false),
  drawn: z.boolean().default(false),
  textChecked: z.boolean().default(false),
  animated: z.boolean().default(false),
  specChecked: z.boolean().default(false),
});
const submissionSchema = z.object({
  allImages: z.boolean().default(false),
  textChecked: z.boolean().default(false),
  mainTab: z.boolean().default(false),
  aiDeclared: z.boolean().default(false),
  titleReady: z.boolean().default(false),
  priceReady: z.boolean().default(false),
});

type Checks = z.infer<typeof checksSchema>;
type Submission = z.infer<typeof submissionSchema>;

// W-LT6-02/W-LT7-02: malformed JSON and valid-but-non-object JSON
// (number, string, array) fall back to all defaults; an object with a
// wrong-typed field defaults only that field, keeping correctly typed
// sibling fields instead of zeroing the whole checklist. Migrations
// 0007/0008 also repair such rows in place.
function parseBooleanFields<T extends Record<string, boolean>>(
  raw: string,
  defaults: T,
): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...defaults };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ...defaults };
  }
  const record = parsed as Record<string, unknown>;
  const out = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const value = record[key as string];
    if (typeof value === "boolean") out[key] = value as T[keyof T];
  }
  return out;
}
function parseChecks(raw: string): Checks {
  return parseBooleanFields(raw, checksSchema.parse({}));
}
function parseSubmission(raw: string): Submission {
  return parseBooleanFields(raw, submissionSchema.parse({}));
}

// LT-01: writes are owner/edit only. A peer (or a peer's Muse acting on
// their behalf) needs the "edit" role; "view"/"use" peers and callers
// with no verified viewer are rejected before any data is touched. The
// owner side is the authenticated local daemon viewer (the owner's own
// page/agent) or an owner Cloudflare viewer.
function canWrite(ctx: Ctx): boolean {
  const v = ctx.viewer;
  if (!v) return false;
  if (v.source === "peer") return v.role === "edit";
  if (v.source === "local" && v.onBehalfOf) return v.onBehalfOf.role === "edit";
  if (v.source === "local") return v.authenticated;
  return v.isOwner;
}
function assertCanWrite(ctx: Ctx) {
  if (!canWrite(ctx)) throw new Error("唯讀權限不能修改貼圖專案");
}

const projectShape = z.object({
  id: z.number(),
  title: z.string(),
  character: z.string(),
  style: z.string(),
  stickerCount: z.number(),
  kind: kindEnum,
  status: statusEnum,
  mainSlot: z.number().nullable(),
  tabSlot: z.number().nullable(),
  submission: submissionSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const projectDetailShape = projectShape.extend({
  referenceUrl: z.string().nullable(),
  referenceName: z.string().nullable(),
  referenceDescription: z.string(),
});

const stickerShape = z.object({
  id: z.number(),
  projectId: z.number(),
  slot: z.number(),
  phrase: z.string(),
  expression: z.string(),
  animType: animEnum,
  intensity: z.number(),
  frames: z.number(),
  seconds: z.number(),
  loops: z.number(),
  note: z.string(),
  checks: checksSchema,
  imageUrl: z.string().nullable(),
  imageName: z.string().nullable(),
  imageMime: z.string().nullable(),
  imageWidth: z.number().nullable(),
  imageHeight: z.number().nullable(),
  imageSize: z.number().nullable(),
  hasPreviousImage: z.boolean(),
  updatedAt: z.string(),
});

type ProjectRow = typeof schema.projects.$inferSelect;
type StickerRow = typeof schema.stickers.$inferSelect;

function projectOut(
  row: Pick<
    ProjectRow,
    | "id" | "title" | "character" | "style" | "stickerCount" | "kind" | "status"
    | "mainSlot" | "tabSlot" | "submission" | "createdAt" | "updatedAt"
  >,
): z.infer<typeof projectShape> {
  return {
    id: row.id,
    title: row.title,
    character: row.character,
    style: row.style,
    stickerCount: row.stickerCount,
    kind: row.kind,
    status: row.status,
    mainSlot: row.mainSlot,
    tabSlot: row.tabSlot,
    submission: parseSubmission(row.submission),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function projectDetailOut(
  ctx: Ctx,
  row: ProjectRow,
): Promise<z.infer<typeof projectDetailShape>> {
  return {
    ...projectOut(row),
    referenceUrl: row.referenceBlobKey ? await ctx.blobs.getUrl(row.referenceBlobKey) : null,
    referenceName: row.referenceName,
    referenceDescription: row.referenceDescription,
  };
}

async function stickerOut(ctx: Ctx, row: StickerRow): Promise<z.infer<typeof stickerShape>> {
  return {
    id: row.id,
    projectId: row.projectId,
    slot: row.slot,
    phrase: row.phrase,
    expression: row.expression,
    animType: row.animType,
    intensity: row.intensity,
    frames: row.frames,
    seconds: row.seconds,
    loops: row.loops,
    note: row.note,
    checks: parseChecks(row.checks),
    imageUrl: row.imageBlobKey ? await ctx.blobs.getUrl(row.imageBlobKey) : null,
    imageName: row.imageName,
    imageMime: row.imageMime,
    imageWidth: row.imageWidth,
    imageHeight: row.imageHeight,
    imageSize: row.imageSize,
    hasPreviousImage: Boolean(row.prevImageBlobKey),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function nextTimestamp(prev?: Date): Date {
  const now = Date.now();
  return new Date(prev && now <= prev.getTime() ? prev.getTime() + 1 : now);
}

// LT-02: blob deletion happens only after the DB switch committed. If the
// delete itself fails, the key is recorded in pending_blob_deletes and
// retried on the next write, so orphans are tracked instead of lost.
async function deleteBlobTracked(ctx: Ctx, key: string) {
  try {
    await ctx.blobs.delete(key);
    await ctx
      .db<typeof schema>()
      .delete(schema.pendingBlobDeletes)
      .where(eq(schema.pendingBlobDeletes.blobKey, key))
      .catch(() => undefined);
  } catch {
    try {
      await ctx
        .db<typeof schema>()
        .insert(schema.pendingBlobDeletes)
        .values({ blobKey: key })
        .onConflictDoNothing();
    } catch {
      // W-LT2-01: never swallow a double failure silently.
      throw new Error(
        "主操作已完成，但 1 個舊圖片清理失敗且無法記錄待清理，可能留下孤兒檔案，稍後操作會自動再掃描清理",
      );
    }
  }
}

/** W-LT2-01 sweep: after a delete/shrink, any blob under the project
 * prefix that no remaining sticker references (e.g. a concurrent upload
 * that switched in after the key snapshot) is recorded for cleanup.
 * processPendingBlobDeletes rechecks references before deleting, so a
 * blob that becomes referenced in the meantime is never removed. */
async function sweepProjectBlobs(ctx: Ctx, projectId: number) {
  const db = ctx.db<typeof schema>();
  const remaining = await db
    .select({ key: schema.stickers.imageBlobKey, prevKey: schema.stickers.prevImageBlobKey })
    .from(schema.stickers)
    .where(eq(schema.stickers.projectId, projectId));
  const referenced = new Set(
    remaining.flatMap((r) => [r.key, r.prevKey]).filter(Boolean),
  );
  const [projectRow] = await db
    .select({ key: schema.projects.referenceBlobKey })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId));
  if (projectRow?.key) referenced.add(projectRow.key);
  // W-LT3-01: list/insert failures are surfaced, never swallowed, so an
  // untracked orphan cannot hide behind a successful-looking delete.
  let listed;
  try {
    listed = await ctx.blobs.list(`stickers/${projectId}/`);
  } catch {
    throw new Error("主操作已完成，但舊圖片掃描失敗，可能留下孤兒檔案，稍後操作會自動再掃描清理");
  }
  const failed: string[] = [];
  for (const item of listed) {
    if (!referenced.has(item.key)) {
      try {
        await db
          .insert(schema.pendingBlobDeletes)
          .values({ blobKey: item.key })
          .onConflictDoNothing();
      } catch {
        failed.push(item.key);
      }
    }
  }
  if (failed.length > 0) {
    throw new Error(`主操作已完成，但 ${failed.length} 個舊圖片清理記錄失敗，可能留下孤兒檔案，稍後操作會自動再掃描清理`);
  }
}

async function processPendingBlobDeletes(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  // Grace period: a sweep candidate may belong to an upload still in
  // flight; only delete records older than one minute. Uploads also
  // re-verify/re-put their blob after the DB switch, so even a cleanup
  // that lands mid-upload cannot leave a dangling reference.
  const cutoff = new Date(Date.now() - 60_000);
  const rows = await db
    .select()
    .from(schema.pendingBlobDeletes)
    .where(lt(schema.pendingBlobDeletes.createdAt, cutoff))
    .limit(20);
  for (const row of rows) {
    // Never delete a blob a sticker currently references (it may have
    // become live again after being recorded as a sweep candidate).
    const [ref] = await db
      .select({ id: schema.stickers.id })
      .from(schema.stickers)
      .where(or(eq(schema.stickers.imageBlobKey, row.blobKey), eq(schema.stickers.prevImageBlobKey, row.blobKey)));
    const [refProject] = ref
      ? [undefined]
      : await db
          .select({ id: schema.projects.id })
          .from(schema.projects)
          .where(eq(schema.projects.referenceBlobKey, row.blobKey));
    if (ref || refProject) {
      await db.delete(schema.pendingBlobDeletes).where(eq(schema.pendingBlobDeletes.id, row.id));
      continue;
    }
    // Last-moment checks: if the blob was (re)written recently it may
    // belong to an upload still switching; refresh the record instead.
    const head = await ctx.blobs.head(row.blobKey).catch(() => undefined);
    if (head && Date.now() - head.createdAtMs < 60_000) {
      await db
        .update(schema.pendingBlobDeletes)
        .set({ createdAt: new Date() })
        .where(eq(schema.pendingBlobDeletes.id, row.id));
      continue;
    }
    const [refAgain] = await db
      .select({ id: schema.stickers.id })
      .from(schema.stickers)
      .where(or(eq(schema.stickers.imageBlobKey, row.blobKey), eq(schema.stickers.prevImageBlobKey, row.blobKey)));
    const [refProjectAgain] = refAgain
      ? [undefined]
      : await db
          .select({ id: schema.projects.id })
          .from(schema.projects)
          .where(eq(schema.projects.referenceBlobKey, row.blobKey));
    if (refAgain || refProjectAgain) {
      await db.delete(schema.pendingBlobDeletes).where(eq(schema.pendingBlobDeletes.id, row.id));
      continue;
    }
    try {
      await ctx.blobs.delete(row.blobKey);
      await db.delete(schema.pendingBlobDeletes).where(eq(schema.pendingBlobDeletes.id, row.id));
    } catch {
      // Still failing; the row stays as the tracked retry record and is
      // retried on the next write/read instead of being swallowed.
    }
  }
  const remaining = await db.select({ id: schema.pendingBlobDeletes.id }).from(schema.pendingBlobDeletes);
  return remaining.length;
}

function slotValues(projectId: number, slot: number) {
  return {
    projectId,
    slot,
    phrase: DEFAULT_PHRASES[slot - 1] ?? "",
    updatedAt: new Date(),
  };
}

// LT-05: verify the actual bytes, not the client-declared type.
type ImageMime = "image/png" | "image/jpeg" | "image/webp";

function sniffMime(bytes: Uint8Array): ImageMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return null;
}

function readU32be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  );
}

/** W-LT6-03: locate a JPEG marker at `offset`, skipping padding 0xFF
 * bytes before the marker byte. Returns the marker and the position of
 * the marker byte, or null if there is no marker there. Segment length
 * fields start at pos+1; the next segment starts at pos+1+length. */
function jpegMarkerAt(
  bytes: Uint8Array,
  offset: number,
): { marker: number; pos: number } | null {
  if (bytes[offset] !== 0xff) return null;
  let pos = offset + 1;
  while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
  if (pos >= bytes.length) return null;
  const marker = bytes[pos] ?? 0;
  if (marker === 0x00) return null; // stuffed byte, only valid in entropy data
  return { marker, pos };
}

function jpegIsStandalone(marker: number): boolean {
  // TEM, RST0-7 and SOI carry no length field.
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);
}

function actualDimensions(bytes: Uint8Array, mime: ImageMime): { width: number; height: number } | null {
  if (mime === "image/png") {
    // IHDR is the first chunk: width/height at bytes 16..24.
    if (bytes.length < 24) return null;
    return { width: readU32be(bytes, 16), height: readU32be(bytes, 20) };
  }
  if (mime === "image/jpeg") {
    let offset = 2;
    // W-LT6-03: padding-FF aware, standalone markers skipped, segment
    // walk capped at 4096 as a sanity bound (offset always advances).
    for (let guard = 0; guard < 4096 && offset < bytes.length; guard++) {
      const found = jpegMarkerAt(bytes, offset);
      if (!found) return null;
      const { marker, pos } = found;
      if (marker === 0xd9 || marker === 0xda) return null; // EOI/SOS before SOF
      if (jpegIsStandalone(marker)) {
        offset = pos + 1;
        continue;
      }
      if (pos + 3 >= bytes.length) return null;
      const length = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0);
      if (length < 2) return null;
      // SOF0..SOF15 except DHT/JPG/DAC carry the frame size.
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
  // WebP
  const fourcc = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
  if (fourcc === "VP8X" && bytes.length >= 30) {
    const w = (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
    const h = (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
    return { width: w + 1, height: h + 1 };
  }
  if (fourcc === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
    const bits =
      (bytes[21] ?? 0) | ((bytes[22] ?? 0) << 8) | ((bytes[23] ?? 0) << 16) | ((bytes[24] ?? 0) << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (fourcc === "VP8 " && bytes.length >= 30) {
    const w = ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff;
    const h = ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff;
    return { width: w, height: h };
  }
  return null;
}


// W-LT2-05: structural validation beyond the header. PNG chunks are
// CRC-checked and the IDAT stream is actually inflated and size-checked;
// JPEG must contain SOF+SOS+EOI; WebP RIFF/chunk sizes must be consistent.
// A forged header with a corrupt body is rejected here, not at export.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function validateImageStructure(
  bytes: Uint8Array,
  mime: ImageMime,
  dims: { width: number; height: number },
): Promise<void> {
  const fail = (): never => {
    throw new Error("圖片內容損壞或不完整，請重新輸出原圖後再上傳");
  };
  if (mime === "image/png") {
    let offset = 8;
    let seenIhdr = false;
    let seenIend = false;
    let bitDepth = 8;
    let colorType = 6;
    let interlace = 0;
    let seenPlte = false;
    const idatParts: Uint8Array[] = [];
    while (offset + 12 <= bytes.length) {
      const length = readU32be(bytes, offset);
      const type = String.fromCharCode(
        bytes[offset + 4] ?? 0, bytes[offset + 5] ?? 0,
        bytes[offset + 6] ?? 0, bytes[offset + 7] ?? 0,
      );
      if (offset + 12 + length > bytes.length) fail();
      const crcExpected = readU32be(bytes, offset + 8 + length);
      if (crc32(bytes.slice(offset + 4, offset + 8 + length)) !== crcExpected) fail();
      if (!seenIhdr && type !== "IHDR") fail();
      if (type === "IHDR") {
        seenIhdr = true;
        bitDepth = bytes[offset + 16] ?? 8;
        colorType = bytes[offset + 17] ?? 6;
        interlace = bytes[offset + 20] ?? 0;
        if (![1, 2, 4, 8, 16].includes(bitDepth) || ![0, 2, 3, 4, 6].includes(colorType)) fail();
      }
      if (type === "PLTE") {
        seenPlte = true;
        if (length % 3 !== 0 || length / 3 > 2 ** bitDepth) fail();
      }
      if (type === "IDAT") {
        if (colorType === 3 && !seenPlte) fail();
        idatParts.push(bytes.slice(offset + 8, offset + 8 + length));
      }
      if (type === "IEND") {
        seenIend = true;
        break;
      }
      offset += 12 + length;
    }
    if (!seenIhdr || !seenIend || idatParts.length === 0) fail();
    const idat = new Uint8Array(idatParts.reduce((sum, part) => sum + part.length, 0));
    let pos = 0;
    for (const part of idatParts) {
      idat.set(part, pos);
      pos += part.length;
    }
    // W-LT3-03: stream the inflate and abort as soon as output exceeds
    // the exact expected size (Adam7 passes for interlaced), so a
    // high-ratio IDAT cannot expand unbounded in server memory. Chunks
    // are counted, not retained.
    const channels = colorType === 0 || colorType === 3 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : 4;
    const rowBytesFor = (w: number) => Math.ceil((w * channels * bitDepth) / 8);
    let expected: number;
    if (interlace === 0) {
      expected = dims.height * (1 + rowBytesFor(dims.width));
    } else {
      const passes: [number, number, number, number][] = [
        [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
        [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
      ];
      expected = 0;
      for (const [x0, y0, dx, dy] of passes) {
        const pw = dims.width > x0 ? Math.ceil((dims.width - x0) / dx) : 0;
        const ph = dims.height > y0 ? Math.ceil((dims.height - y0) / dy) : 0;
        if (pw > 0 && ph > 0) expected += ph * (1 + rowBytesFor(pw));
      }
    }
    const rowStrides: number[] = [];
    if (interlace === 0) {
      for (let i = 0; i < dims.height; i++) rowStrides.push(1 + rowBytesFor(dims.width));
    } else {
      const passes: [number, number, number, number][] = [
        [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
        [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
      ];
      for (const [x0, y0, dx, dy] of passes) {
        const pw = dims.width > x0 ? Math.ceil((dims.width - x0) / dx) : 0;
        const ph = dims.height > y0 ? Math.ceil((dims.height - y0) / dy) : 0;
        for (let i = 0; i < ph; i++) rowStrides.push(1 + rowBytesFor(pw));
      }
    }
    let inflatedLength = 0;
    let rowIndex = 0;
    let posInRow = 0;
    try {
      const stream = new Blob([idat.buffer as ArrayBuffer])
        .stream()
        .pipeThrough(new DecompressionStream("deflate"));
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          // Validate each row's filter byte (0..4) without retaining data.
          let i = 0;
          while (i < value.length && rowIndex < rowStrides.length) {
            if (posInRow === 0 && (value[i] ?? 0) > 4) fail();
            const stride = rowStrides[rowIndex] ?? 1;
            const take = Math.min(stride - posInRow, value.length - i);
            i += take;
            posInRow += take;
            if (posInRow >= stride) {
              rowIndex += 1;
              posInRow = 0;
            }
          }
        }
        inflatedLength += value?.length ?? 0;
        if (inflatedLength > expected) {
          await reader.cancel().catch(() => undefined);
          fail();
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("圖片內容損壞")) throw error;
      fail();
    }
    if (inflatedLength !== expected) fail();
    return;
  }
  if (mime === "image/jpeg") {
    if (bytes.length < 4 || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) fail();
    let offset = 2;
    let seenSof = false;
    let seenSos = false;
    // W-LT6-03: padding-FF aware segment walk, standalone markers
    // skipped, capped at 4096 segments as a sanity bound.
    for (let guard = 0; guard < 4096 && offset < bytes.length; guard++) {
      const { marker, pos } = jpegMarkerAt(bytes, offset) ?? fail();
      if (marker === 0xd9) break;
      if (jpegIsStandalone(marker)) {
        offset = pos + 1;
        continue;
      }
      if (pos + 3 >= bytes.length) fail();
      if (marker === 0xda) {
        seenSos = true;
        // Scan entropy-coded data: FF00 is a stuffed byte, FFD0-D7 are
        // restart markers, FFD9 ends the image. Any other marker or a
        // truncated scan means the file is corrupt.
        const sosLength = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0);
        if (sosLength < 2) fail();
        let scan = pos + 1 + sosLength;
        let entropyBytes = 0;
        let ended = false;
        while (scan < bytes.length) {
          if (bytes[scan] !== 0xff) {
            scan += 1;
            entropyBytes += 1;
            continue;
          }
          const next = bytes[scan + 1] ?? 0;
          if (next === 0x00) { scan += 2; entropyBytes += 1; continue; }
          if (next >= 0xd0 && next <= 0xd7) { scan += 2; continue; }
          if (next === 0xd9) { ended = true; break; }
          if (next === 0xff) { scan += 1; continue; }
          fail();
        }
        if (!ended || entropyBytes === 0) fail();
        break;
      }
      const length = ((bytes[pos + 1] ?? 0) << 8) | (bytes[pos + 2] ?? 0);
      if (length < 2 || pos + 1 + length > bytes.length) fail();
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        seenSof = true;
      }
      offset = pos + 1 + length;
    }
    if (!seenSof || !seenSos) fail();
    return;
  }
  // WebP: RIFF size must cover the file and the first chunk must fit.
  const riffSize =
    (bytes[4] ?? 0) | ((bytes[5] ?? 0) << 8) | ((bytes[6] ?? 0) << 16) | ((bytes[7] ?? 0) << 24);
  if (riffSize + 8 > bytes.length || riffSize < 12) fail();
  const chunkSize =
    (bytes[16] ?? 0) | ((bytes[17] ?? 0) << 8) | ((bytes[18] ?? 0) << 16) | ((bytes[19] ?? 0) << 24);
  if (20 + chunkSize > riffSize + 8) fail();
  const fourcc = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
  if (fourcc === "VP8 " && bytes.length >= 30) {
    // Frame tag: 3 bytes, first partition size in bits 5..23.
    const tag = (bytes[20] ?? 0) | ((bytes[21] ?? 0) << 8) | ((bytes[22] ?? 0) << 16);
    const partitionSize = tag >> 5;
    if (partitionSize === 0 || 23 + partitionSize > 20 + chunkSize) fail();
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) fail();
  }
  if (fourcc === "VP8L" && (bytes.length < 25 || bytes[20] !== 0x2f)) fail();
}

const MAX_IMAGE_PIXELS = 25_000_000;

interface UploadedImageArgs {
  dataBase64: string;
  mimeType: ImageMime;
  width: number;
  height: number;
}

/** Shared upload validation (sticker images and the project reference
 * photo): strict base64, magic bytes match the declared type, real
 * dimensions match the claimed ones (EXIF-rotated JPEG swap allowed,
 * W-LT6-01), pixel/size caps, structural validation. */
async function validateUploadedImage(
  args: UploadedImageArgs,
): Promise<{ bytes: Uint8Array; sniffed: ImageMime; dims: { width: number; height: number } }> {
  if (args.width * args.height > MAX_IMAGE_PIXELS) {
    throw new Error("圖片像素太大（上限 2500 萬像素），請縮小後再上傳");
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(args.dataBase64.replace(/\s/g, ""))) {
    throw new Error("圖片資料格式錯誤（不是有效的 base64），請重新上傳");
  }
  let binary: string;
  try {
    binary = atob(args.dataBase64);
  } catch {
    throw new Error("圖片資料格式錯誤（base64 解碼失敗），請重新上傳");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length > 12 * 1024 * 1024) throw new Error("圖片檔案太大，請壓縮後再上傳（上限 12MB）");
  const sniffed = sniffMime(bytes);
  if (!sniffed) throw new Error("檔案內容不是 PNG、JPG 或 WebP 圖片，請換一張圖");
  if (sniffed !== args.mimeType) {
    throw new Error("圖片實際格式與宣告不符，請重新上傳原圖");
  }
  const dims = actualDimensions(bytes, sniffed);
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    throw new Error("無法讀取圖片尺寸，檔案可能已損壞，請換一張圖");
  }
  const exactDims = dims.width === args.width && dims.height === args.height;
  const swappedDims =
    sniffed === "image/jpeg" && dims.width === args.height && dims.height === args.width;
  if (!exactDims && !swappedDims) {
    throw new Error(`圖片實際尺寸 ${dims.width}×${dims.height} 與上傳資訊不符，請重新上傳`);
  }
  if (dims.width * dims.height > MAX_IMAGE_PIXELS) {
    throw new Error("圖片像素太大（上限 2500 萬像素），請縮小後再上傳");
  }
  await validateImageStructure(bytes, sniffed, dims);
  return { bytes, sniffed, dims };
}

/** Prompt for one auto-generated sticker. The platform image generator
 * takes a text prompt only (no reference-image input), so the reference
 * photo is first turned into a detailed character description by vision
 * inference and that description anchors every slot. */
/** Chroma-key background color for generation: the generator cannot
 * make a transparent background, so it paints one flat solid key color
 * and the client removes it afterwards. Pick the first candidate whose
 * color family is not mentioned in the character/style/phrase text, so
 * the key color does not collide with the character itself. */
function pickKeyColor(text: string): { name: string; hex: string; avoid: string } {
  const candidates = [
    { name: "pure magenta", hex: "#FF00FF", avoid: "magenta, pink or purple-pink", words: ["洋紅", "粉紅", "桃紅", "粉色", "magenta", "pink"] },
    { name: "pure green", hex: "#00FF00", avoid: "bright green", words: ["綠", "green"] },
    { name: "pure blue", hex: "#0000FF", avoid: "pure blue", words: ["藍", "blue"] },
    { name: "pure yellow", hex: "#FFFF00", avoid: "bright yellow", words: ["黃", "yellow"] },
  ];
  const lower = text.toLowerCase();
  const found = candidates.find((c) => !c.words.some((w) => lower.includes(w)));
  return found ?? { name: "pure magenta", hex: "#FF00FF", avoid: "magenta, pink or purple-pink", words: [] };
}

function buildGenerationPrompt(
  project: ProjectRow,
  sticker: StickerRow,
): string {
  const character =
    project.referenceDescription.trim() ||
    project.character.trim() ||
    "a cute original mascot character";
  const style = project.style.trim() || "粗黑框線、平塗上色、表情誇張可愛";
  const phrase = sticker.phrase.trim();
  const expression = sticker.expression.trim() || "配合台詞的自然表情與動作";
  const key = pickKeyColor(
    `${character} ${project.character} ${style} ${expression} ${phrase}`,
  );
  return [
    "Draw one LINE animated-sticker style illustration (single static image).",
    `Character (keep exactly this appearance in every sticker): ${character}`,
    project.character.trim() && project.referenceDescription.trim()
      ? `Additional character notes: ${project.character.trim()}`
      : "",
    `Art style: ${style}. Thick clean outlines, flat colors, cute exaggerated expression, chibi proportions.`,
    `Pose and expression for this sticker: ${expression}.`,
    phrase
      ? `Include the Traditional Chinese text 「${phrase}」 as bold, clear, correctly written sticker lettering integrated into the image, large and easy to read. Every character must be exactly 「${phrase}」 with no extra text.`
      : "No text in the image.",
    "Composition: character and text fully inside the frame, centered, full body or upper body, generous margin on all sides for animation movement; nothing touches or is cut off by the image edges; landscape composition.",
    `Background: one single flat solid color only — ${key.name} (${key.hex}) filling the entire background edge to edge, completely uniform. No gradient, no shadow, no floor, no scenery, no vignette, no texture, no other objects in the background. This solid background will be removed afterwards to make the sticker transparent.`,
    `Do not use ${key.avoid} anywhere on the character, clothing, accessories, outlines or text lettering, so the background can be removed cleanly.`,
    "No watermark, no signature, no border frame, no extra characters, no extra text.",
  ]
    .filter(Boolean)
    .join("\n");
}

export const Actions = {
  listProjects: defineAction({
    description: "Lists sticker projects newest-updated first with image and checklist progress.",
    request: z.object({}),
    response: z.object({
      canWrite: z.boolean(),
      cleanupPending: z.number(),
      projects: z.array(
        projectShape.extend({
          imagesDone: z.number(),
          checksDone: z.number(),
          checksTotal: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      // Cleanup also runs on read for writable viewers, so pending blobs
      // do not wait for the next write. Failures stay tracked in
      // pending_blob_deletes and must not break listing.
      let cleanupPending = 0;
      if (canWrite(ctx)) {
        cleanupPending = await processPendingBlobDeletes(ctx).catch(async () => {
          const rows = await ctx
            .db<typeof schema>()
            .select({ id: schema.pendingBlobDeletes.id })
            .from(schema.pendingBlobDeletes)
            .catch(() => []);
          return rows.length;
        });
      }
      const db = ctx.db<typeof schema>();
      // LT-12: progress aggregated in SQL instead of loading every sticker.
      // W-LT6-02: guard with json_type = 'object' (CASE guarantees
      // json_type is never evaluated on malformed JSON), and count only
      // a literal JSON true, so legacy non-object checks (number/string)
      // or non-boolean values cannot skew or break the aggregate.
      const checkSum = (key: string) =>
        sql<number>`coalesce(sum(case when json_valid(${schema.stickers.checks}) = 0 then 0 when json_type(${schema.stickers.checks}) <> 'object' then 0 when json_type(${schema.stickers.checks}, ${"$." + key}) = 'true' then 1 else 0 end), 0)`;
      const rows = await db
        .select({
          id: schema.projects.id,
          title: schema.projects.title,
          character: schema.projects.character,
          style: schema.projects.style,
          stickerCount: schema.projects.stickerCount,
          kind: schema.projects.kind,
          status: schema.projects.status,
          mainSlot: schema.projects.mainSlot,
          tabSlot: schema.projects.tabSlot,
          submission: schema.projects.submission,
          createdAt: schema.projects.createdAt,
          updatedAt: schema.projects.updatedAt,
          slotRows: sql<number>`count(${schema.stickers.id})`,
          imagesDone: sql<number>`coalesce(sum(case when ${schema.stickers.imageBlobKey} is not null then 1 else 0 end), 0)`,
          checksA: checkSum("phraseFinal"),
          checksB: checkSum("drawn"),
          checksC: checkSum("textChecked"),
          checksD: checkSum("animated"),
          checksE: checkSum("specChecked"),
        })
        .from(schema.projects)
        .leftJoin(schema.stickers, eq(schema.stickers.projectId, schema.projects.id))
        .groupBy(schema.projects.id)
        .orderBy(desc(schema.projects.updatedAt));
      return {
        canWrite: canWrite(ctx),
        cleanupPending,
        projects: rows.map((row) => ({
          ...projectOut(row),
          imagesDone: Number(row.imagesDone),
          checksDone:
            Number(row.checksA) + Number(row.checksB) + Number(row.checksC) +
            Number(row.checksD) + Number(row.checksE),
          checksTotal: Number(row.slotRows) * 5,
        })),
      };
    },
  }),

  getProject: defineAction({
    description: "Returns one project with all its sticker slots and image URLs.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      canWrite: z.boolean(),
      project: projectDetailShape.nullable(),
      stickers: z.array(stickerShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.projects).where(eq(schema.projects.id, args.id));
      if (!row) return { canWrite: canWrite(ctx), project: null, stickers: [] };
      const rows = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.projectId, args.id))
        .orderBy(asc(schema.stickers.slot));
      return {
        canWrite: canWrite(ctx),
        project: await projectDetailOut(ctx, row),
        stickers: await Promise.all(rows.map((r) => stickerOut(ctx, r))),
      };
    },
  }),

  createProject: defineAction({
    description: "Creates a static or animated sticker project and its 8/16/24 slots prefilled with editable everyday phrases.",
    request: z.object({
      title: z.string().trim().min(1, "請輸入專案標題").max(80),
      character: z.string().max(500).default(""),
      style: z.string().max(500).default(""),
      stickerCount: z.union([z.literal(8), z.literal(16), z.literal(24)]).default(16),
      kind: kindEnum.default("static"),
      status: statusEnum.default("planning"),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      // LT-02: project + slots in one atomic batch; the slot insert reads
      // the new project id inside the same transaction, so a failure can
      // never leave a project without slots.
      const [inserted] = await db.batch([
        db
          .insert(schema.projects)
          .values({
            title: args.title,
            character: args.character,
            style: args.style,
            stickerCount: args.stickerCount,
            kind: args.kind,
            status: args.status,
          })
          .returning(),
        db.insert(schema.stickers).values(
          Array.from({ length: args.stickerCount }, (_, i) => ({
            ...slotValues(0, i + 1),
            projectId: sql<number>`(SELECT MAX(id) FROM projects)`,
          })),
        ),
      ]);
      const row = inserted[0];
      if (!row) throw new Error("建立專案失敗");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateProject: defineAction({
    description: "Updates project title, character, style, kind (static/animated), status, main/tab source slots and submission checklist.",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "請輸入專案標題").max(80),
      character: z.string().max(500),
      style: z.string().max(500),
      kind: kindEnum,
      status: statusEnum,
      mainSlot: z.number().int().min(1).max(24).nullable(),
      tabSlot: z.number().int().min(1).max(24).nullable(),
      submission: submissionSchema,
      expectedUpdatedAt: z.string().min(1, "缺少版本資訊，請重新整理後再儲存"),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.projects).where(eq(schema.projects.id, args.id));
      if (!existing) throw new Error("找不到專案，請重新整理後再試");
      // LT-06: main/tab must point at an existing slot that has an image.
      for (const [label, slot] of [["主圖", args.mainSlot], ["標籤圖", args.tabSlot]] as const) {
        if (slot === null) continue;
        if (slot > existing.stickerCount) {
          throw new Error(`${label}來源第 ${slot} 格超出專案張數 ${existing.stickerCount}`);
        }
        const [target] = await db
          .select()
          .from(schema.stickers)
          .where(and(eq(schema.stickers.projectId, args.id), eq(schema.stickers.slot, slot)));
        if (!target) throw new Error(`${label}來源第 ${slot} 格不存在`);
        if (!target.imageBlobKey) throw new Error(`${label}來源第 ${slot} 格還沒有圖片，請先上傳或改選其他格`);
      }
      const expected = args.expectedUpdatedAt ? new Date(args.expectedUpdatedAt) : null;
      const [row] = await db
        .update(schema.projects)
        .set({
          title: args.title,
          character: args.character,
          style: args.style,
          kind: args.kind,
          status: args.status,
          mainSlot: args.mainSlot,
          tabSlot: args.tabSlot,
          submission: JSON.stringify(args.submission),
          updatedAt: nextTimestamp(existing.updatedAt),
        })
        .where(
          and(
            eq(schema.projects.id, args.id),
            eq(schema.projects.updatedAt, expected && !Number.isNaN(expected.getTime()) ? expected : new Date(0)),
          ),
        )
        .returning();
      if (!row) throw new Error("專案已被其他人修改，請重新整理後再儲存，避免覆蓋對方的變更");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setProjectCount: defineAction({
    description: "Changes sticker count to 8/16/24, adding blank slots or removing tail slots and their images.",
    request: z.object({
      id: z.number().int().positive(),
      stickerCount: z.union([z.literal(8), z.literal(16), z.literal(24)]),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.projects).where(eq(schema.projects.id, args.id));
      if (!row) throw new Error("找不到專案，請重新整理後再試");
      const now = nextTimestamp(row.updatedAt);
      if (args.stickerCount >= row.stickerCount) {
        // LT-02: one atomic batch; onConflictDoNothing + the unique
        // (project_id, slot) constraint make retries/concurrency safe.
        await db.batch([
          db
            .insert(schema.stickers)
            .values(Array.from({ length: args.stickerCount }, (_, i) => slotValues(args.id, i + 1)))
            .onConflictDoNothing(),
          db
            .update(schema.projects)
            .set({ stickerCount: args.stickerCount, updatedAt: now })
            .where(eq(schema.projects.id, args.id)),
        ]);
      } else {
        const tail = await db
          .select()
          .from(schema.stickers)
          .where(and(eq(schema.stickers.projectId, args.id), gt(schema.stickers.slot, args.stickerCount)));
        const tailKeys = tail.flatMap((s) => [s.imageBlobKey, s.prevImageBlobKey]).filter((k): k is string => Boolean(k));
        // DB first (atomic, including pending-cleanup records for the
        // tail keys), blobs after commit, then a sweep for any blob a
        // concurrent upload switched in after the snapshot.
        await db.batch([
          db
            .delete(schema.stickers)
            .where(and(eq(schema.stickers.projectId, args.id), gt(schema.stickers.slot, args.stickerCount))),
          db
            .update(schema.projects)
            .set({
              stickerCount: args.stickerCount,
              mainSlot: row.mainSlot && row.mainSlot <= args.stickerCount ? row.mainSlot : null,
              tabSlot: row.tabSlot && row.tabSlot <= args.stickerCount ? row.tabSlot : null,
              updatedAt: now,
            })
            .where(eq(schema.projects.id, args.id)),
        ]);
        let pendingFailed = 0;
        for (const key of tailKeys) {
          try {
            await db
              .insert(schema.pendingBlobDeletes)
              .values({ blobKey: key })
              .onConflictDoNothing();
          } catch {
            pendingFailed += 1;
          }
        }
        if (pendingFailed > 0) {
          throw new Error(
            `主操作已完成，但 ${pendingFailed} 個舊圖片待清理記錄失敗，可能留下孤兒檔案，稍後操作會自動再掃描清理`,
          );
        }
        await sweepProjectBlobs(ctx, args.id);
        await processPendingBlobDeletes(ctx);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteProject: defineAction({
    description: "Deletes a project, all its sticker slots and uploaded images permanently.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.projects).where(eq(schema.projects.id, args.id));
      if (!existing) throw new Error("找不到專案，可能已被刪除");
      const rows = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.projectId, args.id));
      const keys = rows.flatMap((s) => [s.imageBlobKey, s.prevImageBlobKey]).filter((k): k is string => Boolean(k));
      // LT-02: rows deleted atomically first; blobs after commit, tracked
      // in pending_blob_deletes if a delete fails.
      await db.batch([
        db.delete(schema.stickers).where(eq(schema.stickers.projectId, args.id)),
        db.delete(schema.projects).where(eq(schema.projects.id, args.id)),
      ]);
      let pendingFailed = 0;
      for (const key of keys) {
        try {
          await db
            .insert(schema.pendingBlobDeletes)
            .values({ blobKey: key })
            .onConflictDoNothing();
        } catch {
          pendingFailed += 1;
        }
      }
      if (pendingFailed > 0) {
        throw new Error(
          `主操作已完成，但 ${pendingFailed} 個舊圖片待清理記錄失敗，可能留下孤兒檔案，稍後操作會自動再掃描清理`,
        );
      }
      await sweepProjectBlobs(ctx, args.id);
      await processPendingBlobDeletes(ctx);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  updateSticker: defineAction({
    description: "Updates one sticker slot: phrase, expression, animation settings, note and checklist.",
    request: z.object({
      id: z.number().int().positive(),
      phrase: z.string().max(40),
      expression: z.string().max(300),
      animType: animEnum,
      intensity: z.number().int().min(1).max(10),
      frames: z.number().int().min(5).max(20),
      seconds: z.number().int().min(1).max(4),
      loops: z.number().int().min(1).max(4),
      note: z.string().max(500),
      checks: checksSchema,
      expectedUpdatedAt: z.string().min(1, "缺少版本資訊，請重新整理後再儲存"),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      if (args.seconds * args.loops > 4) {
        throw new Error("播放秒數 × 循環次數不能超過 4 秒");
      }
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.stickers).where(eq(schema.stickers.id, args.id));
      if (!existing) throw new Error("找不到貼圖格，可能已被刪除");
      const expected = new Date(args.expectedUpdatedAt);
      const newUpdatedAt = nextTimestamp(existing.updatedAt);
      const [updated, touched] = await db.batch([
        db
          .update(schema.stickers)
          .set({
            phrase: args.phrase,
            expression: args.expression,
            animType: args.animType,
            intensity: args.intensity,
            frames: args.frames,
            seconds: args.seconds,
            loops: args.loops,
            note: args.note,
            checks: JSON.stringify(args.checks),
            updatedAt: newUpdatedAt,
          })
          .where(
            and(
              eq(schema.stickers.id, args.id),
              eq(schema.stickers.updatedAt, Number.isNaN(expected.getTime()) ? new Date(0) : expected),
            ),
          )
          .returning(),
        // W-LT2-03: touch only if the conditional update actually landed.
        db
          .update(schema.projects)
          .set({ updatedAt: new Date() })
          .where(
            and(
              eq(schema.projects.id, existing.projectId),
              sql`exists (select 1 from stickers where id = ${args.id} and updated_at = ${newUpdatedAt.getTime()})`,
            ),
          )
          .returning(),
      ]);
      void touched;
      if (!updated[0]) throw new Error("這一格已被其他人修改，請重新整理後再儲存，避免覆蓋對方的變更");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  uploadImage: defineAction({
    description: "Stores an uploaded sticker image (PNG/JPG/WebP, base64) in blob storage for one slot.",
    request: z.object({
      stickerId: z.number().int().positive(),
      dataBase64: z.string().min(1).max(16_000_000),
      mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
      name: z.string().max(200),
      width: z.number().int().positive().max(10000),
      height: z.number().int().positive().max(10000),
    }),
    response: z.object({ ok: z.boolean(), size: z.number() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.id, args.stickerId));
      if (!row) throw new Error("找不到貼圖格，可能已被刪除");
      const { bytes, sniffed } = await validateUploadedImage(args);
      const ext = sniffed === "image/png" ? "png" : sniffed === "image/webp" ? "webp" : "jpg";
      // LT-12: random key, not just Date.now().
      const key = `stickers/${row.projectId}/${row.slot}-${crypto.randomUUID()}.${ext}`;
      await ctx.blobs.put(key, bytes, { contentType: sniffed });
      try {
        // LT-02: conditional DB switch (only if the slot still points at
        // the image we read) in one batch with the project touch. On any
        // failure the new blob is removed and the old image stays live.
        const [updated] = await db.batch([
          db
            .update(schema.stickers)
            .set({
              imageBlobKey: key,
              imageName: args.name,
              imageMime: sniffed,
              // Oriented display dimensions (== SOF dims unless EXIF-rotated).
              imageWidth: args.width,
              imageHeight: args.height,
              imageSize: bytes.length,
              // Keep the replaced image as the restorable previous
              // version (background removal saves through here too).
              prevImageBlobKey: row.imageBlobKey,
              prevImageName: row.imageName,
              prevImageMime: row.imageMime,
              prevImageWidth: row.imageWidth,
              prevImageHeight: row.imageHeight,
              prevImageSize: row.imageSize,
              updatedAt: nextTimestamp(row.updatedAt),
            })
            .where(
              and(
                eq(schema.stickers.id, args.stickerId),
                row.imageBlobKey
                  ? eq(schema.stickers.imageBlobKey, row.imageBlobKey)
                  : isNull(schema.stickers.imageBlobKey),
              ),
            )
            .returning(),
          db
            .update(schema.projects)
            .set({ updatedAt: new Date() })
            .where(
              and(
                eq(schema.projects.id, row.projectId),
                sql`exists (select 1 from stickers where id = ${args.stickerId} and image_blob_key = ${key})`,
              ),
            )
            .returning(),
        ]);
        if (!updated[0]) {
          await deleteBlobTracked(ctx, key);
          throw new Error("這一格的圖片剛被其他人更換，請重新整理後再上傳");
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes("剛被其他人更換")) throw error;
        await deleteBlobTracked(ctx, key);
        throw error;
      }
      // W-LT3-01: if a cleanup sweep removed the new blob mid-upload,
      // re-put it so the DB reference can never dangle.
      let head: Awaited<ReturnType<typeof ctx.blobs.head>> | undefined;
      try {
        head = await ctx.blobs.head(key);
      } catch {
        head = await ctx.blobs.head(key).catch(() => undefined);
      }
      if (head === null) {
        await ctx.blobs.put(key, bytes, { contentType: sniffed });
      } else if (head === undefined) {
        throw new Error("圖片已上傳，但無法確認檔案狀態，請重新整理確認，必要時重新上傳");
      }
      // DB now points at the new blob and keeps the old one as the
      // previous version; only the version before that is deleted.
      if (row.prevImageBlobKey && row.prevImageBlobKey !== row.imageBlobKey) {
        await deleteBlobTracked(ctx, row.prevImageBlobKey);
      }
      ctx.invalidateQueries();
      return { ok: true, size: bytes.length };
    },
  }),

  removeImage: defineAction({
    description: "Removes the uploaded image from one sticker slot.",
    request: z.object({ stickerId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.id, args.stickerId));
      if (!row) throw new Error("找不到貼圖格，可能已被刪除");
      if (!row.imageBlobKey && !row.prevImageBlobKey) return { ok: true };
      if (!row.imageBlobKey) {
        // Only a previous version remains; clear it the same way.
        await db
          .update(schema.stickers)
          .set({
            prevImageBlobKey: null, prevImageName: null, prevImageMime: null,
            prevImageWidth: null, prevImageHeight: null, prevImageSize: null,
            updatedAt: nextTimestamp(row.updatedAt),
          })
          .where(eq(schema.stickers.id, args.stickerId));
        if (row.prevImageBlobKey) await deleteBlobTracked(ctx, row.prevImageBlobKey);
        ctx.invalidateQueries();
        return { ok: true };
      }
      const oldKey = row.imageBlobKey;
      const newUpdatedAt = nextTimestamp(row.updatedAt);
      // LT-02/LT-06: clear the slot and any main/tab pointer to it in one
      // atomic batch, then delete the blob.
      const [updated] = await db.batch([
        db
          .update(schema.stickers)
          .set({
            imageBlobKey: null,
            imageName: null,
            imageMime: null,
            imageWidth: null,
            imageHeight: null,
            imageSize: null,
            prevImageBlobKey: null,
            prevImageName: null,
            prevImageMime: null,
            prevImageWidth: null,
            prevImageHeight: null,
            prevImageSize: null,
            updatedAt: newUpdatedAt,
          })
          .where(and(eq(schema.stickers.id, args.stickerId), eq(schema.stickers.imageBlobKey, oldKey)))
          .returning(),
        db
          .update(schema.projects)
          .set({
            mainSlot: sql<number | null>`case when ${schema.projects.mainSlot} = ${row.slot} then null else ${schema.projects.mainSlot} end`,
            tabSlot: sql<number | null>`case when ${schema.projects.tabSlot} = ${row.slot} then null else ${schema.projects.tabSlot} end`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(schema.projects.id, row.projectId),
              sql`exists (select 1 from stickers where id = ${args.stickerId} and image_blob_key is null and updated_at = ${newUpdatedAt.getTime()})`,
            ),
          )
          .returning(),
      ]);
      if (!updated[0]) throw new Error("這一格的圖片剛被其他人更換，請重新整理後再操作");
      if (row.prevImageBlobKey && row.prevImageBlobKey !== oldKey) {
        await deleteBlobTracked(ctx, row.prevImageBlobKey);
      }
      await deleteBlobTracked(ctx, oldKey);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  uploadReference: defineAction({
    description:
      "Stores a project reference photo and, when an analysis JPEG is supplied, describes the character in it for auto-generation.",
    request: z.object({
      projectId: z.number().int().positive(),
      dataBase64: z.string().min(1).max(16_000_000),
      mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
      name: z.string().max(200),
      width: z.number().int().positive().max(10000),
      height: z.number().int().positive().max(10000),
      // Downscaled JPEG copy for vision analysis (inference takes
      // JPEG/PNG only); optional, analysis failure is non-fatal.
      analysisDataBase64: z.string().max(4_000_000).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      analyzed: z.boolean(),
      description: z.string(),
    }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [project] = await db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, args.projectId));
      if (!project) throw new Error("找不到專案，請重新整理後再試");
      const { bytes, sniffed } = await validateUploadedImage(args);
      // Vision-describe the character so generation can anchor on it.
      // The platform image generator has no reference-image input, so
      // this description is the bridge from photo to generated stickers.
      let description = project.referenceDescription;
      let analyzed = false;
      if (args.analysisDataBase64) {
        try {
          const result = await ctx.inference.complete(
            [
              "Describe the main character/subject in this reference photo in Traditional Chinese, for use as a consistent character specification when generating a set of cute stickers.",
              "Cover: what it is (species/type), body shape and proportions, fur/skin/hair colors and patterns with locations, face features (eyes, nose, ears, markings), distinctive accessories or clothing, and overall vibe.",
              "Be concrete and visual (colors, positions, shapes). Do not guess identity or name. 120-250 characters, one paragraph, no bullet list.",
            ].join("\n"),
            {
              schema: z.object({ description: z.string().min(10).max(800) }),
              images: [{ dataBase64: args.analysisDataBase64, mimeType: "image/jpeg" }],
              timeout_secs: 60,
            },
          );
          description = result.description.trim();
          analyzed = description.length > 0;
        } catch {
          analyzed = false;
        }
      }
      const ext = sniffed === "image/png" ? "png" : sniffed === "image/webp" ? "webp" : "jpg";
      const key = `stickers/${project.id}/reference-${crypto.randomUUID()}.${ext}`;
      await ctx.blobs.put(key, bytes, { contentType: sniffed });
      try {
        const [updated] = await db
          .update(schema.projects)
          .set({
            referenceBlobKey: key,
            referenceName: args.name,
            referenceMime: sniffed,
            referenceWidth: args.width,
            referenceHeight: args.height,
            referenceSize: bytes.length,
            referenceDescription: description,
            updatedAt: nextTimestamp(project.updatedAt),
          })
          .where(
            and(
              eq(schema.projects.id, args.projectId),
              project.referenceBlobKey
                ? eq(schema.projects.referenceBlobKey, project.referenceBlobKey)
                : isNull(schema.projects.referenceBlobKey),
            ),
          )
          .returning();
        if (!updated) {
          await deleteBlobTracked(ctx, key);
          throw new Error("參考照片剛被其他人更換，請重新整理後再上傳");
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes("剛被其他人更換")) throw error;
        await deleteBlobTracked(ctx, key);
        throw error;
      }
      if (project.referenceBlobKey) await deleteBlobTracked(ctx, project.referenceBlobKey);
      ctx.invalidateQueries();
      return { ok: true, analyzed, description };
    },
  }),

  removeReference: defineAction({
    description: "Removes the project reference photo (the character description is kept).",
    request: z.object({ projectId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [project] = await db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, args.projectId));
      if (!project) throw new Error("找不到專案，請重新整理後再試");
      if (!project.referenceBlobKey) return { ok: true };
      const oldKey = project.referenceBlobKey;
      const [updated] = await db
        .update(schema.projects)
        .set({
          referenceBlobKey: null,
          referenceName: null,
          referenceMime: null,
          referenceWidth: null,
          referenceHeight: null,
          referenceSize: null,
          updatedAt: nextTimestamp(project.updatedAt),
        })
        .where(
          and(
            eq(schema.projects.id, args.projectId),
            eq(schema.projects.referenceBlobKey, oldKey),
          ),
        )
        .returning();
      if (!updated) throw new Error("參考照片剛被其他人更換，請重新整理後再操作");
      await deleteBlobTracked(ctx, oldKey);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  updateReferenceDescription: defineAction({
    description: "Saves the editable character description used for auto-generation.",
    request: z.object({
      projectId: z.number().int().positive(),
      description: z.string().max(800),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      const db = ctx.db<typeof schema>();
      const [project] = await db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, args.projectId));
      if (!project) throw new Error("找不到專案，請重新整理後再試");
      await db
        .update(schema.projects)
        .set({
          referenceDescription: args.description,
          updatedAt: nextTimestamp(project.updatedAt),
        })
        .where(eq(schema.projects.id, args.projectId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  generateStickerImage: defineAction({
    description:
      "Auto-generates one sticker image from the reference-photo character description, project style and the slot phrase, and fills it into the slot.",
    request: z.object({ stickerId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      size: z.number(),
      blobKey: z.string(),
      imageUrl: z.string(),
    }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [sticker] = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.id, args.stickerId));
      if (!sticker) throw new Error("找不到貼圖格，可能已被刪除");
      const [project] = await db
        .select()
        .from(schema.projects)
        .where(eq(schema.projects.id, sticker.projectId));
      if (!project) throw new Error("找不到專案，請重新整理後再試");
      if (!project.referenceDescription.trim() && !project.character.trim()) {
        throw new Error("請先上傳參考照片（會自動分析角色特徵），或在專案設定填角色設定");
      }
      let generated;
      try {
        generated = await ctx.tool.generate_media(buildGenerationPrompt(project, sticker), {
          orientation: "landscape",
        });
      } catch (error) {
        throw new Error(
          `第 ${sticker.slot} 格生成失敗：${error instanceof Error ? error.message : "圖片生成服務暫時無法使用"}，請稍後重試這一格`,
        );
      }
      const checks = parseChecks(sticker.checks);
      const [updated] = await db.batch([
        db
          .update(schema.stickers)
          .set({
            imageBlobKey: generated.blobKey,
            imageName: `AI生成-第${sticker.slot}格.png`,
            imageMime: generated.contentType,
            imageWidth: null,
            imageHeight: null,
            imageSize: generated.bytes,
            prevImageBlobKey: sticker.imageBlobKey,
            prevImageName: sticker.imageName,
            prevImageMime: sticker.imageMime,
            prevImageWidth: sticker.imageWidth,
            prevImageHeight: sticker.imageHeight,
            prevImageSize: sticker.imageSize,
            checks: JSON.stringify({ ...checks, drawn: true, textChecked: false }),
            updatedAt: nextTimestamp(sticker.updatedAt),
          })
          .where(
            and(
              eq(schema.stickers.id, args.stickerId),
              sticker.imageBlobKey
                ? eq(schema.stickers.imageBlobKey, sticker.imageBlobKey)
                : isNull(schema.stickers.imageBlobKey),
            ),
          )
          .returning(),
        db
          .update(schema.projects)
          .set({ updatedAt: new Date() })
          .where(
            and(
              eq(schema.projects.id, sticker.projectId),
              sql`exists (select 1 from stickers where id = ${args.stickerId} and image_blob_key = ${generated.blobKey})`,
            ),
          )
          .returning(),
      ]);
      if (!updated[0]) {
        await deleteBlobTracked(ctx, generated.blobKey);
        throw new Error("這一格的圖片剛被其他人更換，生成結果已捨棄，請重新整理後再生成");
      }
      if (sticker.prevImageBlobKey && sticker.prevImageBlobKey !== sticker.imageBlobKey) {
        await deleteBlobTracked(ctx, sticker.prevImageBlobKey);
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        size: generated.bytes,
        blobKey: generated.blobKey,
        imageUrl: await ctx.blobs.getUrl(generated.blobKey),
      };
    },
  }),

  restorePreviousImage: defineAction({
    description:
      "Swaps a sticker slot's current image with its kept previous version (undoes background removal or a replace); swapping again redoes it.",
    request: z.object({ stickerId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      await processPendingBlobDeletes(ctx);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.id, args.stickerId));
      if (!row) throw new Error("找不到貼圖格，可能已被刪除");
      if (!row.prevImageBlobKey) throw new Error("這一格沒有可還原的上一版圖片");
      const newUpdatedAt = nextTimestamp(row.updatedAt);
      const [updated] = await db.batch([
        db
          .update(schema.stickers)
          .set({
            imageBlobKey: row.prevImageBlobKey,
            imageName: row.prevImageName,
            imageMime: row.prevImageMime,
            imageWidth: row.prevImageWidth,
            imageHeight: row.prevImageHeight,
            imageSize: row.prevImageSize,
            prevImageBlobKey: row.imageBlobKey,
            prevImageName: row.imageName,
            prevImageMime: row.imageMime,
            prevImageWidth: row.imageWidth,
            prevImageHeight: row.imageHeight,
            prevImageSize: row.imageSize,
            updatedAt: newUpdatedAt,
          })
          .where(
            and(
              eq(schema.stickers.id, args.stickerId),
              eq(schema.stickers.prevImageBlobKey, row.prevImageBlobKey),
              row.imageBlobKey
                ? eq(schema.stickers.imageBlobKey, row.imageBlobKey)
                : isNull(schema.stickers.imageBlobKey),
            ),
          )
          .returning(),
        db
          .update(schema.projects)
          .set({ updatedAt: new Date() })
          .where(
            and(
              eq(schema.projects.id, row.projectId),
              sql`exists (select 1 from stickers where id = ${args.stickerId} and updated_at = ${newUpdatedAt.getTime()})`,
            ),
          )
          .returning(),
      ]);
      if (!updated[0]) throw new Error("這一格的圖片剛被其他人更換，請重新整理後再操作");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordImageDimensions: defineAction({
    description:
      "Records the actual pixel dimensions of a generated sticker image (reported by the client after loading it).",
    request: z.object({
      stickerId: z.number().int().positive(),
      blobKey: z.string().min(1).max(500),
      width: z.number().int().positive().max(10000),
      height: z.number().int().positive().max(10000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      assertCanWrite(ctx);
      const db = ctx.db<typeof schema>();
      // Only fills dimensions for the exact blob the client measured;
      // a replaced image simply does not match and nothing changes.
      await db
        .update(schema.stickers)
        .set({ imageWidth: args.width, imageHeight: args.height })
        .where(
          and(
            eq(schema.stickers.id, args.stickerId),
            eq(schema.stickers.imageBlobKey, args.blobKey),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
