import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  character: text("character").notNull().default(""),
  style: text("style").notNull().default(""),
  stickerCount: integer("sticker_count").notNull().default(16),
  status: text("status", {
    enum: ["planning", "drawing", "animating", "ready", "submitted", "published"],
  })
    .notNull()
    .default("planning"),
  mainSlot: integer("main_slot"),
  tabSlot: integer("tab_slot"),
  submission: text("submission").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const stickers = sqliteTable("stickers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull(),
  slot: integer("slot").notNull(),
  phrase: text("phrase").notNull().default(""),
  expression: text("expression").notNull().default(""),
  animType: text("anim_type", {
    enum: ["bounce", "sway", "pulse", "slide", "spin"],
  })
    .notNull()
    .default("bounce"),
  intensity: integer("intensity").notNull().default(5),
  frames: integer("frames").notNull().default(8),
  seconds: integer("seconds").notNull().default(2),
  loops: integer("loops").notNull().default(1),
  note: text("note").notNull().default(""),
  checks: text("checks").notNull().default("{}"),
  imageBlobKey: text("image_blob_key"),
  imageName: text("image_name"),
  imageMime: text("image_mime"),
  imageWidth: integer("image_width"),
  imageHeight: integer("image_height"),
  imageSize: integer("image_size"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
