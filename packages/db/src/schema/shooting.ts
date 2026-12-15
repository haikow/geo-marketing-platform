// 剪同款拍摄单（shooting_order / shooting_shot）与单镜头授权切片素材库（asset_clip）。
// 合规铁律：外部爆款视频只提供镜头时长节奏与对照预览，不参与任何成片拼接；
// 每个镜头槽位绑定的 boundAssetId / boundClipId 均指向 asset 表中已获有效授权的我方实拍或产品素材。

import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { assetTable, productTable } from "./catalog.ts";
import { contentTable } from "./content.ts";
import { viralPostTable } from "./viral.ts";

/** 单镜头授权切片（2~8 秒硬件实拍镜头或从长视频自动切分出的片段，按标签+语义文本做相似度推荐复用）。 */
export const assetClipTable = pgTable(
  "asset_clip",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assetTable.id, { onDelete: "cascade" }),
    /** 切片归属人；为空代表公司公共预置切片 */
    ownerId: text("owner_id"),
    title: text("title").notNull(),
    sceneDesc: text("scene_desc").notNull().default(""),
    /** hook / pain_point / product_demo / proof / cta */
    role: text("role").notNull().default("product_demo"),
    tags: text("tags").array().notNull().default([]),
    startSec: doublePrecision("start_sec").notNull().default(0),
    endSec: doublePrecision("end_sec").notNull().default(3),
    durationSec: doublePrecision("duration_sec").notNull().default(3),
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("asset_clip_owner_idx").on(t.ownerId),
    index("asset_clip_asset_idx").on(t.assetId),
    uniqueIndex("asset_clip_request_uq").on(t.requestId),
  ],
);

/** 剪同款拍摄单主表：拆解参考爆款帖的秒级分镜节奏，汇总道具清单，并保存 FFmpeg 双版合成产物。 */
export const shootingOrderTable = pgTable(
  "shooting_order",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: text("owner_id").notNull(),
    viralPostId: uuid("viral_post_id").references(() => viralPostTable.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => productTable.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    focusNote: text("focus_note").notNull().default(""),
    propsChecklist: jsonb("props_checklist").$type<string[]>().notNull().default([]),
    bgmNote: text("bgm_note").notNull().default(""),
    /** draft / shooting / ready / synthesized */
    status: text("status").notNull().default("draft"),
    totalDurationSec: doublePrecision("total_duration_sec").notNull().default(0),
    /** 1:1 原款节奏复刻版合成出的授权视频素材 ID */
    originalAssetId: uuid("original_asset_id").references(() => assetTable.id, { onDelete: "set null" }),
    /** Remix 混剪变体版合成出的授权视频素材 ID */
    remixAssetId: uuid("remix_asset_id").references(() => assetTable.id, { onDelete: "set null" }),
    /** 关联生成的待确认短视频稿件 ID（可选） */
    contentId: uuid("content_id").references(() => contentTable.id, { onDelete: "set null" }),
    requestId: uuid("request_id"),
    synthesizeRequestId: uuid("synthesize_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("shooting_order_owner_idx").on(t.ownerId, t.createdAt),
    index("shooting_order_viral_idx").on(t.viralPostId),
    uniqueIndex("shooting_order_request_uq").on(t.requestId),
  ],
);

/** 拍摄单中的单个镜头槽位（按 shotNo 顺序排列）。 */
export const shootingShotTable = pgTable(
  "shooting_shot",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => shootingOrderTable.id, { onDelete: "cascade" }),
    shotNo: integer("shot_no").notNull(),
    startSec: doublePrecision("start_sec").notNull(),
    endSec: doublePrecision("end_sec").notNull(),
    minShootSec: doublePrecision("min_shoot_sec").notNull(),
    /** hook / pain_point / product_demo / proof / cta */
    role: text("role").notNull().default("product_demo"),
    /** 原爆款视频该时间段拍了什么 */
    referenceDesc: text("reference_desc").notNull().default(""),
    /** 结合我方硬件产品的具体替换拍法 */
    shootInstruction: text("shoot_instruction").notNull().default(""),
    /** 该镜头的屏幕花字/口播字幕 */
    subtitleText: text("subtitle_text").notNull().default(""),
    /** 已选用切片素材库中的哪一条切片 */
    boundClipId: uuid("bound_clip_id").references(() => assetClipTable.id, { onDelete: "set null" }),
    /** 已绑定的授权素材 ID（选用切片时自动同步指向切片的 assetId，现场扫码上传实拍也直接绑定这里） */
    boundAssetId: uuid("bound_asset_id").references(() => assetTable.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("shooting_shot_order_no_uq").on(t.orderId, t.shotNo),
    index("shooting_shot_order_idx").on(t.orderId),
  ],
);
