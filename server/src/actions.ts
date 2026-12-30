import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gt } from "drizzle-orm";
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
  };
}

async function touchProject(ctx: Ctx, projectId: number) {
  await ctx
    .db<typeof schema>()
    .update(schema.projects)
    .set({ updatedAt: new Date() })
    .where(eq(schema.projects.id, projectId));
}

function slotValues(projectId: number, slot: number) {
  return {
    projectId,
    slot,
    phrase: DEFAULT_PHRASES[slot - 1] ?? "",
    updatedAt: new Date(),
  };
}

export const Actions = {
  listProjects: defineAction({
    description: "Lists sticker projects newest-updated first with image and checklist progress.",
    request: z.object({}),
    response: z.object({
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
      const rows = await db.select().from(schema.projects).orderBy(desc(schema.projects.updatedAt));
      const allStickers = await db.select().from(schema.stickers);
      return {
        projects: rows.map((row) => {
          const mine = allStickers.filter((s) => s.projectId === row.id);
          const checksDone = mine.reduce((sum, s) => {
            const c = parseChecks(s.checks);
            return sum + [c.phraseFinal, c.drawn, c.textChecked, c.animated, c.specChecked].filter(Boolean).length;
          }, 0);
          return {
            ...projectOut(row),
            imagesDone: mine.filter((s) => s.imageBlobKey).length,
            checksDone,
            checksTotal: mine.length * 5,
          };
        }),
      };
    },
  }),

  getProject: defineAction({
    description: "Returns one project with all its sticker slots and image URLs.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      project: projectShape.nullable(),
      stickers: z.array(stickerShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.projects).where(eq(schema.projects.id, args.id));
      if (!row) return { project: null, stickers: [] };
      const rows = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.projectId, args.id))
        .orderBy(asc(schema.stickers.slot));
      return { project: projectOut(row), stickers: await Promise.all(rows.map((r) => stickerOut(ctx, r))) };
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
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.projects)
        .values({
          title: args.title,
          character: args.character,
          style: args.style,
          stickerCount: args.stickerCount,
          status: args.status,
        })
        .returning();
      if (!row) throw new Error("建立專案失敗");
      await db
        .insert(schema.stickers)
        .values(Array.from({ length: args.stickerCount }, (_, i) => slotValues(row.id, i + 1)));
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
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.projects)
        .set({
          title: args.title,
          character: args.character,
          style: args.style,
          status: args.status,
          mainSlot: args.mainSlot,
          tabSlot: args.tabSlot,
          submission: JSON.stringify(args.submission),
          updatedAt: new Date(),
        })
        .where(eq(schema.projects.id, args.id));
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
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.projects).where(eq(schema.projects.id, args.id));
      if (!row) throw new Error("找不到專案");
      if (args.stickerCount > row.stickerCount) {
        await db.insert(schema.stickers).values(
          Array.from({ length: args.stickerCount - row.stickerCount }, (_, i) =>
            slotValues(args.id, row.stickerCount + i + 1),
          ),
        );
      } else if (args.stickerCount < row.stickerCount) {
        const tail = await db
          .select()
          .from(schema.stickers)
          .where(eq(schema.stickers.projectId, args.id));
        for (const s of tail.filter((t) => t.slot > args.stickerCount && t.imageBlobKey)) {
          if (s.imageBlobKey) await ctx.blobs.delete(s.imageBlobKey).catch(() => undefined);
        }
        await db
          .delete(schema.stickers)
          .where(and(eq(schema.stickers.projectId, args.id), gt(schema.stickers.slot, args.stickerCount)));
      }
      await db
        .update(schema.projects)
        .set({
          stickerCount: args.stickerCount,
          mainSlot: row.mainSlot && row.mainSlot <= args.stickerCount ? row.mainSlot : null,
          tabSlot: row.tabSlot && row.tabSlot <= args.stickerCount ? row.tabSlot : null,
          updatedAt: new Date(),
        })
        .where(eq(schema.projects.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteProject: defineAction({
    description: "Deletes a project, all its sticker slots and uploaded images permanently.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.projectId, args.id));
      for (const s of rows) {
        if (s.imageBlobKey) await ctx.blobs.delete(s.imageBlobKey).catch(() => undefined);
      }
      await db.delete(schema.stickers).where(eq(schema.stickers.projectId, args.id));
      await db.delete(schema.projects).where(eq(schema.projects.id, args.id));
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
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (args.seconds * args.loops > 4) {
        throw new Error("播放秒數 × 循環次數不能超過 4 秒");
      }
      const db = ctx.db<typeof schema>();
      const [row] = await db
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
          updatedAt: new Date(),
        })
        .where(eq(schema.stickers.id, args.id))
        .returning();
      if (row) await touchProject(ctx, row.projectId);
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
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.id, args.stickerId));
      if (!row) throw new Error("找不到貼圖格");
      const binary = atob(args.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      if (bytes.length > 12 * 1024 * 1024) throw new Error("圖片檔案太大，請壓縮後再上傳（上限 12MB）");
      const ext = args.mimeType === "image/png" ? "png" : args.mimeType === "image/webp" ? "webp" : "jpg";
      const key = `stickers/${row.projectId}/${row.slot}-${Date.now()}.${ext}`;
      await ctx.blobs.put(key, bytes, { contentType: args.mimeType });
      if (row.imageBlobKey) await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
      await db
        .update(schema.stickers)
        .set({
          imageBlobKey: key,
          imageName: args.name,
          imageMime: args.mimeType,
          imageWidth: args.width,
          imageHeight: args.height,
          imageSize: bytes.length,
          updatedAt: new Date(),
        })
        .where(eq(schema.stickers.id, args.stickerId));
      await touchProject(ctx, row.projectId);
      ctx.invalidateQueries();
      return { ok: true, size: bytes.length };
    },
  }),

  removeImage: defineAction({
    description: "Removes the uploaded image from one sticker slot.",
    request: z.object({ stickerId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.stickers)
        .where(eq(schema.stickers.id, args.stickerId));
      if (!row) throw new Error("找不到貼圖格");
      if (row.imageBlobKey) await ctx.blobs.delete(row.imageBlobKey).catch(() => undefined);
      await db
        .update(schema.stickers)
        .set({
          imageBlobKey: null,
          imageName: null,
          imageMime: null,
          imageWidth: null,
          imageHeight: null,
          imageSize: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.stickers.id, args.stickerId));
      await touchProject(ctx, row.projectId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
