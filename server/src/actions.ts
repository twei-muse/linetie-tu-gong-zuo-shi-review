import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import * as schema from "./schema";

const DEFAULT_PHRASES = [
  "早安", "謝謝", "收到", "哈哈", "加油", "晚安", "好喔", "真的嗎",
  "辛苦了", "沒問題", "等我一下", "太棒了", "想你了", "肚子餓", "衝啊", "拜拜",
  "好想睡", "救命啊", "愛你喔", "生氣了", "好好吃", "出發囉", "恭喜", "晚點聊",
];

const statusEnum = z.enum(["planning", "drawing", "animating", "ready", "submitted", "published"]);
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

function parseChecks(raw: string): Checks {
  try {
    return checksSchema.parse(JSON.parse(raw));
  } catch {
    return checksSchema.parse({});
  }
}
function parseSubmission(raw: string): Submission {
  try {
    return submissionSchema.parse(JSON.parse(raw));
  } catch {
    return submissionSchema.parse({});
  }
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
  status: statusEnum,
  mainSlot: z.number().nullable(),
  tabSlot: z.number().nullable(),
  submission: submissionSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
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
  updatedAt: z.string(),
});

type ProjectRow = typeof schema.projects.$inferSelect;
type StickerRow = typeof schema.stickers.$inferSelect;

function projectOut(row: ProjectRow): z.infer<typeof projectShape> {
  return {
    id: row.id,
    title: row.title,
    character: row.character,
    style: row.style,
    stickerCount: row.stickerCount,
    status: row.status,
    mainSlot: row.mainSlot,
    tabSlot: row.tabSlot,
    submission: parseSubmission(row.submission),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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
  } catch {
    await ctx
      .db<typeof schema>()
      .insert(schema.pendingBlobDeletes)
      .values({ blobKey: key })
      .onConflictDoNothing()
      .catch(() => undefined);
  }
}

async function processPendingBlobDeletes(ctx: Ctx) {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.pendingBlobDeletes).limit(20).catch(() => []);
  for (const row of rows) {
    try {
      await ctx.blobs.delete(row.blobKey);
      await db.delete(schema.pendingBlobDeletes).where(eq(schema.pendingBlobDeletes.id, row.id));
    } catch {
      // Still failing; leave the row for the next write to retry.
    }
  }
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

function actualDimensions(bytes: Uint8Array, mime: ImageMime): { width: number; height: number } | null {
  if (mime === "image/png") {
    // IHDR is the first chunk: width/height at bytes 16..24.
    if (bytes.length < 24) return null;
    return { width: readU32be(bytes, 16), height: readU32be(bytes, 20) };
  }
  if (mime === "image/jpeg") {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return null;
      const marker = bytes[offset + 1] ?? 0;
      const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
      // SOF0..SOF15 except DHT/JPG/DAC carry the frame size.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return {
          height: ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0),
          width: ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0),
        };
      }
      if (length < 2) return null;
      offset += 2 + length;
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

const MAX_IMAGE_PIXELS = 25_000_000;

export const Actions = {
  listProjects: defineAction({
    description: "Lists sticker projects newest-updated first with image and checklist progress.",
    request: z.object({}),
    response: z.object({
      canWrite: z.boolean(),
      projects: z.array(
        projectShape.extend({
          imagesDone: z.number(),
          checksDone: z.number(),
          checksTotal: z.number(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      // LT-12: progress aggregated in SQL instead of loading every sticker.
      const checkSum = (key: string) =>
        sql<number>`coalesce(sum(coalesce(json_extract(${schema.stickers.checks}, ${"$." + key}), 0)), 0)`;
      const rows = await db
        .select({
          id: schema.projects.id,
          title: schema.projects.title,
          character: schema.projects.character,
          style: schema.projects.style,
          stickerCount: schema.projects.stickerCount,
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
      project: projectShape.nullable(),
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
        project: projectOut(row),
        stickers: await Promise.all(rows.map((r) => stickerOut(ctx, r))),
      };
    },
  }),

  createProject: defineAction({
    description: "Creates a sticker project and its 8/16/24 slots prefilled with editable everyday phrases.",
    request: z.object({
      title: z.string().trim().min(1, "請輸入專案標題").max(80),
      character: z.string().max(500).default(""),
      style: z.string().max(500).default(""),
      stickerCount: z.union([z.literal(8), z.literal(16), z.literal(24)]).default(16),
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
    description: "Updates project title, character, style, status, main/tab source slots and submission checklist.",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "請輸入專案標題").max(80),
      character: z.string().max(500),
      style: z.string().max(500),
      status: statusEnum,
      mainSlot: z.number().int().min(1).max(24).nullable(),
      tabSlot: z.number().int().min(1).max(24).nullable(),
      submission: submissionSchema,
      expectedUpdatedAt: z.string().optional(),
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
          status: args.status,
          mainSlot: args.mainSlot,
          tabSlot: args.tabSlot,
          submission: JSON.stringify(args.submission),
          updatedAt: nextTimestamp(existing.updatedAt),
        })
        .where(
          expected && !Number.isNaN(expected.getTime())
            ? and(eq(schema.projects.id, args.id), eq(schema.projects.updatedAt, expected))
            : eq(schema.projects.id, args.id),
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
        const tailKeys = tail.map((s) => s.imageBlobKey).filter((k): k is string => Boolean(k));
        // DB first (atomic), blobs after commit.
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
        for (const key of tailKeys) await deleteBlobTracked(ctx, key);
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
      const keys = rows.map((s) => s.imageBlobKey).filter((k): k is string => Boolean(k));
      // LT-02: rows deleted atomically first; blobs after commit, tracked
      // in pending_blob_deletes if a delete fails.
      await db.batch([
        db.delete(schema.stickers).where(eq(schema.stickers.projectId, args.id)),
        db.delete(schema.projects).where(eq(schema.projects.id, args.id)),
      ]);
      for (const key of keys) await deleteBlobTracked(ctx, key);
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
      expectedUpdatedAt: z.string().optional(),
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
      const expected = args.expectedUpdatedAt ? new Date(args.expectedUpdatedAt) : null;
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
            updatedAt: nextTimestamp(existing.updatedAt),
          })
          .where(
            expected && !Number.isNaN(expected.getTime())
              ? and(eq(schema.stickers.id, args.id), eq(schema.stickers.updatedAt, expected))
              : eq(schema.stickers.id, args.id),
          )
          .returning(),
        db
          .update(schema.projects)
          .set({ updatedAt: new Date() })
          .where(eq(schema.projects.id, existing.projectId))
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
      if (args.width * args.height > MAX_IMAGE_PIXELS) {
        throw new Error("圖片像素太大（上限 2500 萬像素），請縮小後再上傳");
      }
      // LT-05: strict base64, magic bytes must match the declared type,
      // and the real dimensions in the file must match the claimed ones.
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
      if (dims.width !== args.width || dims.height !== args.height) {
        throw new Error(`圖片實際尺寸 ${dims.width}×${dims.height} 與上傳資訊不符，請重新上傳`);
      }
      if (dims.width * dims.height > MAX_IMAGE_PIXELS) {
        throw new Error("圖片像素太大（上限 2500 萬像素），請縮小後再上傳");
      }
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
              imageWidth: dims.width,
              imageHeight: dims.height,
              imageSize: bytes.length,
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
            .where(eq(schema.projects.id, row.projectId))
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
      // DB now points at the new blob; only then delete the old one.
      if (row.imageBlobKey) await deleteBlobTracked(ctx, row.imageBlobKey);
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
      if (!row.imageBlobKey) return { ok: true };
      const oldKey = row.imageBlobKey;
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
            updatedAt: nextTimestamp(row.updatedAt),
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
          .where(eq(schema.projects.id, row.projectId))
          .returning(),
      ]);
      if (!updated[0]) throw new Error("這一格的圖片剛被其他人更換，請重新整理後再操作");
      await deleteBlobTracked(ctx, oldKey);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
