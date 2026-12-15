// 稿件、版本、AI 选题与生成任务（PRD MVP-04/05/06/07）。

import {
  type ContentAdviceOutput,
  type ContentFormat,
  type ContentHint,
  candidateStatuses,
  contentDisplayStatuses,
  generationStatuses,
  generationTypes,
  sourceTypes,
  type VideoScript,
  versionStatuses,
} from "@geo-platform/shared";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authUser } from "./auth.ts";
import { assetTable, productTable } from "./catalog.ts";

export const sourceTypeEnum = pgEnum("content_source_type", [...sourceTypes]);
export const contentDisplayStatusEnum = pgEnum("content_display_status", [...contentDisplayStatuses]);
export const versionStatusEnum = pgEnum("content_version_status", [...versionStatuses]);
export const candidateStatusEnum = pgEnum("candidate_status", [...candidateStatuses]);
export const generationTypeEnum = pgEnum("generation_type", [...generationTypes]);
export const generationStatusEnum = pgEnum("generation_status", [...generationStatuses]);

export const contentTable = pgTable(
  "content",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 CT-1004 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    /** P0 固定单项目 */
    projectId: text("project_id").notNull().default("AIGUTTA"),
    brandId: uuid("brand_id").notNull(),
    productId: uuid("product_id")
      .notNull()
      .references(() => productTable.id),
    /** 负责人。列表、计数、深链和写操作都按此隔离。 */
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id),
    /** 创建人不可改 */
    createdBy: text("created_by").notNull(),
    sourceType: sourceTypeEnum("source_type").notNull(),
    /** 当前拟发版本，同一时间仅一个。与 content_version 互相引用，不做外键。 */
    currentVersionId: uuid("current_version_id"),
    topicCandidateId: uuid("topic_candidate_id").references(() => topicCandidateTable.id),
    /** 按想法生成时员工写下的创作想法。编辑器据此显示提示条，并作为“修改想法”的起点 */
    creativeIdea: text("creative_idea"),
    /** 新建时的幂等键 */
    clientRequestId: uuid("client_request_id"),
    /**
     * 易读状态与提示，由 deriveContentDisplay 算出后物化到这里，供列表筛选与排序。
     * 任何影响版本或任务的写入结束时都必须重新计算，它是派生值，不单独修改。
     */
    displayStatus: contentDisplayStatusEnum("display_status").notNull().default("draft"),
    displayHint: text("display_hint").$type<ContentHint>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    index("content_owner_created_idx").on(t.ownerId, t.createdAt),
    // 同一负责人的同一请求只建一篇；client_request_id 为空的记录不参与去重。
    uniqueIndex("content_owner_request_uq").on(t.ownerId, t.clientRequestId),
  ],
);

export const contentVersionTable = pgTable(
  "content_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => contentTable.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    status: versionStatusEnum("status").notNull().default("draft"),
    /** AI 来源不因人工编辑而改变 */
    sourceType: sourceTypeEnum("source_type").notNull(),
    /** 创作主题 */
    topic: text("topic").notNull().default(""),
    title: text("title").notNull().default(""),
    body: text("body").notNull().default(""),
    hashtags: text("hashtags").array().notNull().default([]),
    /** 生成时引用的产品事实，供员工核对 */
    factRefs: jsonb("fact_refs").$type<Array<{ fact: string; usedAs: string }>>().notNull().default([]),
    /** 模型自述需要人工核验的内容 */
    toVerify: jsonb("to_verify").$type<string[]>().notNull().default([]),
    /** 内容形态：image_post 图文帖 / short_video 带分镜脚本的短视频 */
    contentFormat: text("content_format").$type<ContentFormat>().notNull().default("image_post"),
    /** 短视频分镜脚本（前 3 秒钩子、逐镜运镜与英文花字/口播、配乐节奏与结尾引导） */
    videoScript: jsonb("video_script").$type<VideoScript | null>(),
    /** Hydrogen 针对本版本的诊断优化建议与备选润色文案 */
    aiAdvice: jsonb("ai_advice").$type<
      (ContentAdviceOutput & { model: string; analyzedAt: string }) | null
    >(),
    generationJobId: uuid("generation_job_id"),
    /** 草稿的乐观并发计数：每次保存加一，保存时必须带上读取时的值 */
    revision: integer("revision").notNull().default(0),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("content_version_content_no_uq").on(t.contentId, t.versionNo),
    // 首页“待确认”计数要求每篇最多一个当前待确认 AI 版本。
    uniqueIndex("content_version_one_pending_uq")
      .on(t.contentId)
      .where(sql`${t.status} = 'pending_confirmation'`),
  ],
);

export const contentAssetTable = pgTable(
  "content_asset",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => contentVersionTable.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assetTable.id),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("content_asset_pair_uq").on(t.versionId, t.assetId)],
);

export const topicCandidateTable = pgTable(
  "topic_candidate",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serial: integer("serial").generatedAlwaysAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => productTable.id),
    topic: text("topic").notNull(),
    reason: text("reason").notNull(),
    keywords: text("keywords").array().notNull().default([]),
    /** 员工手工附上并核对过的证据 */
    evidence: jsonb("evidence")
      .$type<Array<{ kind: string; url: string | null; summary: string; verifiedBy: string }>>()
      .notNull()
      .default([]),
    /** 实际输入快照：生效产品事实版本、关键词、渠道约束 */
    inputSnapshot: jsonb("input_snapshot").$type<Record<string, unknown>>().notNull(),
    generationJobId: uuid("generation_job_id")
      .notNull()
      .references(() => generationJobTable.id),
    status: candidateStatusEnum("status").notNull().default("proposed"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("topic_candidate_owner_created_idx").on(t.ownerId, t.createdAt)],
);

export const generationJobTable = pgTable(
  "generation_job",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 GEN-1004 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    type: generationTypeEnum("type").notNull(),
    status: generationStatusEnum("status").notNull().default("queued"),
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id),
    /** 业务请求 ID。重试复用它并新增尝试，不重复建任务、不重复扣配额。 */
    requestId: uuid("request_id").notNull(),
    /** 实际输入快照 */
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    /** 成稿任务对应的选题。反向外键在 topic_candidate.generation_job_id，这里不做外键以免循环引用。 */
    topicCandidateId: uuid("topic_candidate_id"),
    /** 成功后建立的稿件。与 content 互相引用，不做外键。 */
    contentId: uuid("content_id"),
    model: text("model"),
    /** 提示模板版本，随任务留存 */
    promptVersion: text("prompt_version").notNull(),
    attempt: integer("attempt").notNull().default(0),
    result: jsonb("result").$type<Record<string, unknown>>(),
    error: jsonb("error").$type<{ code: string; message: string }>(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("generation_job_type_request_uq").on(t.type, t.requestId),
    index("generation_job_owner_created_idx").on(t.ownerId, t.createdAt),
  ],
);

export const llmUsageTable = pgTable(
  "llm_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    generationJobId: uuid("generation_job_id")
      .notNull()
      .references(() => generationJobTable.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    /** 供应商请求 ID，用于去重计量 */
    providerRequestId: text("provider_request_id"),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    durationMs: integer("duration_ms"),
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("llm_usage_job_idx").on(t.generationJobId)],
);
