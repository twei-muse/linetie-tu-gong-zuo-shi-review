import { integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  character: text("character").notNull().default(""),
  style: text("style").notNull().default(""),
  stickerCount: integer("sticker_count").notNull().default(16),
  // Static (no animation) is the default kind; animated keeps APNG.
  kind: text("kind", { enum: ["static", "animated"] }).notNull().default("static"),
  status: text("status", {
    enum: ["planning", "drawing", "animating", "ready", "submitted", "published"],
  })
    .notNull()
    .default("planning"),
  mainSlot: integer("main_slot"),
  tabSlot: integer("tab_slot"),
  referenceBlobKey: text("reference_blob_key"),
  referenceName: text("reference_name"),
  referenceMime: text("reference_mime"),
  referenceWidth: integer("reference_width"),
  referenceHeight: integer("reference_height"),
  referenceSize: integer("reference_size"),
  referenceDescription: text("reference_description").notNull().default(""),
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
  projectId: integer("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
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
  // Previous image version, kept so background removal (or a replace /
  // regenerate) can be undone by swapping current <-> previous.
  prevImageBlobKey: text("prev_image_blob_key"),
  prevImageName: text("prev_image_name"),
  prevImageMime: text("prev_image_mime"),
  prevImageWidth: integer("prev_image_width"),
  prevImageHeight: integer("prev_image_height"),
  prevImageSize: integer("prev_image_size"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [unique("stickers_project_slot_unique").on(table.projectId, table.slot)]);

export const pendingBlobDeletes = sqliteTable("pending_blob_deletes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  blobKey: text("blob_key").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
