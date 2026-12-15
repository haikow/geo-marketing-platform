// 爆款库与达人库：采集工具导出的帖子、个人拆解、达人主档与建联记录（PRD GEO-AIG-007 KOL 外联的延伸）。
// 爆款帖子只作选题与仿写的参考，不是可发布的授权素材，所以和 asset 分开存放，发布前检查也不会碰到它。

import type { ViralCommentInsightOutput } from "@geo-platform/shared";
import {
  boolean,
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

export const creatorTable = pgTable(
  "creator",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(),
    username: text("username").notNull(),
    /** 小写的账号名：同一个达人在库里只存一份（Instagram 的账号名不区分大小写） */
    handleKey: text("handle_key").notNull(),
    displayName: text("display_name").notNull().default(""),
    profileUrl: text("profile_url"),
    /** 平台上的用户 ID，采集到的帖子带作者 ID 时填上 */
    externalId: text("external_id"),
    followers: integer("followers"),
    /** 领域、风格这类说明 */
    bio: text("bio").notNull().default(""),
    tags: text("tags").array().notNull().default([]),
    /** 联系方式只由员工手工登记，只有负责人和管理员能看 */
    contact: text("contact").notNull().default(""),
    /** candidate / contacted / replied / collaborating / declined */
    status: text("status").notNull().default("candidate"),
    /** 负责人；还没人认领时为空，谁先登记谁负责 */
    ownerId: text("owner_id"),
    /** 下次跟进的日子（上海自然日，YYYY-MM-DD） */
    nextFollowUpDate: text("next_follow_up_date"),
    lastContactAt: timestamp("last_contact_at", { withTimezone: true }),
    note: text("note").notNull().default(""),
    /** 审核台不通过时的结构化拒因（low_metrics / unstable_traffic / brand_account / style_mismatch / inactive / other） */
    rejectionReason: text("rejection_reason"),
    /** 审核台保存的个性化外联破冰草稿（只有负责人和管理员可见可改） */
    outreachDraft: text("outreach_draft").notNull().default(""),
    /** instahub 由爆款作者沉淀；manual 手工登记 */
    source: text("source").notNull(),
    createdBy: text("created_by").notNull(),
    /** 手工登记的幂等键：同一个请求重复提交只登记一位；由爆款沉淀的为空 */
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("creator_platform_handle_uq").on(t.platform, t.handleKey),
    uniqueIndex("creator_request_uq").on(t.requestId),
    index("creator_status_idx").on(t.status),
    index("creator_owner_idx").on(t.ownerId),
  ],
);

export const viralPostTable = pgTable(
  "viral_post",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(),
    /** 平台上的帖子 ID，统一按字符串存：采集工具里数字和字符串两种写法都有 */
    externalId: text("external_id").notNull(),
    permalink: text("permalink"),
    shortcode: text("shortcode"),
    /** IMAGE / VIDEO / CAROUSEL / TEXT */
    postType: text("post_type").notNull(),
    /** 平台自己的分类，如 reels */
    productType: text("product_type").notNull().default(""),
    ownerExternalId: text("owner_external_id"),
    ownerUsername: text("owner_username").notNull(),
    creatorId: uuid("creator_id").references(() => creatorTable.id, { onDelete: "set null" }),
    caption: text("caption").notNull().default(""),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    videoDurationMs: integer("video_duration_ms"),
    width: integer("width"),
    height: integer("height"),
    /** 互动数；采集工具取不到的记成 null（不是 0） */
    likeCount: integer("like_count"),
    commentCount: integer("comment_count"),
    repostCount: integer("repost_count"),
    shareCount: integer("share_count"),
    saveCount: integer("save_count"),
    playCount: integer("play_count"),
    /** 互动总分：采集工具按它自己的权重算的，只给排上名的帖子 */
    score: doublePrecision("score"),
    /** 在采集工具爆款榜单里的名次；没上榜为空 */
    hotRank: integer("hot_rank"),
    /** 是在浏览哪些目标时采到的，如 #travel、search:街拍 */
    sources: text("sources").array().notNull().default([]),
    /** 归档后不出现在默认的列表里 */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** 采集工具记下的采集时间（手机本地时间，原样保存） */
    capturedAtText: text("captured_at_text").notNull().default(""),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastImportedAt: timestamp("last_imported_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("viral_post_platform_external_uq").on(t.platform, t.externalId),
    index("viral_post_creator_idx").on(t.creatorId),
    index("viral_post_owner_idx").on(t.platform, t.ownerUsername),
  ],
);

export const viralMediaTable = pgTable(
  "viral_media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => viralPostTable.id, { onDelete: "cascade" }),
    /** image / video；视频帖的第一张图是封面 */
    kind: text("kind").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull(),
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
  },
  (t) => [uniqueIndex("viral_media_key_uq").on(t.storageKey), index("viral_media_post_idx").on(t.postId)],
);

/** 采集工具（instaHub out/comments.jsonl）导出的真实评论：过滤掉帖子自身的正文回声，供展示高赞/强相关评论与 Hydrogen 拆解参考。 */
export const viralCommentTable = pgTable(
  "viral_comment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => viralPostTable.id, { onDelete: "cascade" }),
    /** 平台上的评论 ID（无 ID 时为基于媒体+作者+正文的稳定摘要），同一帖子内唯一 */
    externalId: text("external_id").notNull(),
    /** 父评论外部 ID：回复串与作者答疑追问通过它关联 */
    parentExternalId: text("parent_external_id"),
    authorExternalId: text("author_external_id"),
    authorUsername: text("author_username").notNull().default(""),
    /** 是否为原帖作者本人的回复或补充评论 */
    isAuthorReply: boolean("is_author_reply").notNull().default(false),
    /** 采集接口带出的评论者属地（如小红书/TikTok 的地区字段），没有则为空 */
    ipLocation: text("ip_location"),
    text: text("text").notNull(),
    /** 点赞数与回复数；接口未返回（-1）时存 null */
    likeCount: integer("like_count"),
    replyCount: integer("reply_count"),
    commentedAt: timestamp("commented_at", { withTimezone: true }),
    /** 采集时原文是否命中平台搜索关键词高亮（如 #关键词[搜索高亮]#） */
    highlightMatched: boolean("highlight_matched").notNull().default(false),
    capturedAtText: text("captured_at_text").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("viral_comment_post_external_uq").on(t.postId, t.externalId),
    index("viral_comment_post_likes_idx").on(t.postId, t.likeCount),
  ],
);

/** 一次导入的处理结果。同一个 requestId 只处理一次，重试时直接返回这一份。 */
export const viralImportBatchTable = pgTable(
  "viral_import_batch",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requestId: uuid("request_id").notNull(),
    source: text("source").notNull(),
    sourceDir: text("source_dir").notNull(),
    actorId: text("actor_id"),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("viral_import_batch_request_uq").on(t.requestId)],
);

/** 拆解：每位员工对一条爆款自己的笔记，互相看不到。 */
export const viralBreakdownTable = pgTable(
  "viral_breakdown",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    postId: uuid("post_id")
      .notNull()
      .references(() => viralPostTable.id, { onDelete: "cascade" }),
    ownerId: text("owner_id").notNull(),
    hook: text("hook").notNull().default(""),
    structure: text("structure").notNull().default(""),
    rhythm: text("rhythm").notNull().default(""),
    visual: text("visual").notNull().default(""),
    bgm: text("bgm").notNull().default(""),
    note: text("note").notNull().default(""),
    /** Hydrogen 或本人整理的我方产品改编建议 */
    suggestion: text("suggestion").notNull().default(""),
    /** 可直接带入“AI 创建”的原创切入角度列表 */
    suggestedAngles: jsonb("suggested_angles").$type<string[]>().notNull().default([]),
    /** 最近一次调用 Hydrogen 辅助拆解的模型名称；纯手工填写为空 */
    analyzedByModel: text("analyzed_by_model"),
    /** 本人针对该帖评论区下达指令后由 Hydrogen 生成的评论洞察报告（按人隔离保存） */
    commentInsight: jsonb("comment_insight").$type<
      (ViralCommentInsightOutput & { instruction: string; model: string; analyzedAt: string }) | null
    >(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("viral_breakdown_owner_uq").on(t.postId, t.ownerId)],
);

/** 建联记录：员工实际做了什么、对方怎么回的。按发生时间排成时间线。 */
export const creatorEventTable = pgTable(
  "creator_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => creatorTable.id, { onDelete: "cascade" }),
    requestId: uuid("request_id"),
    /** outreach / reply / follow_up / declined / note */
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    happenedAt: timestamp("happened_at", { withTimezone: true }).notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("creator_event_request_uq").on(t.requestId),
    index("creator_event_creator_idx").on(t.creatorId, t.happenedAt),
  ],
);
