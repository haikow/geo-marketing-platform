// SEO 搜索证据、AI 问题与采样、优化建议（PRD MVP-11/12）。P0 全部人工登记。
import {
  boolean,
  date,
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

export const seoEvidenceKindEnum = pgEnum("seo_evidence_kind", [
  "search_console",
  "manual_observation",
  "page_check",
]);

/** 重点查询与官网 URL。站长平均位置与人工搜索观察分开保存，不混算。 */
export const seoQueryTable = pgTable(
  "seo_query",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 SEO-1004 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id),
    queryText: text("query_text").notNull(),
    isBrandTerm: boolean("is_brand_term").notNull().default(false),
    market: text("market").notNull().default("US"),
    language: text("language").notNull().default("en-US"),
    siteUrl: text("site_url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("seo_query_owner_idx").on(t.ownerId)],
);

export const seoEvidenceTable = pgTable(
  "seo_evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    queryId: uuid("query_id")
      .notNull()
      .references(() => seoQueryTable.id, { onDelete: "cascade" }),
    kind: seoEvidenceKindEnum("kind").notNull(),
    /** 来源；未授权站长数据时为“未接入”，不填零 */
    source: text("source").notNull(),
    /** 来源自身的报告窗口，原样保留日期与时区语义 */
    windowStart: date("window_start", { mode: "string" }),
    windowEnd: date("window_end", { mode: "string" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    /** 展现、点击、平均位置或人工观察到的结果 */
    metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull(),
    screenshotUrl: text("screenshot_url"),
    note: text("note").notNull().default(""),
    /** recorded / pending_recheck（数据未更新，待复测）/ rechecked */
    status: text("status").notNull().default("recorded"),
    recheckOfId: uuid("recheck_of_id"),
    /** 登记这份证据的业务请求；重复提交时据此返回同一条 */
    requestId: uuid("request_id"),
    /** 标了“数据未更新 / 待复测”时的原因和下次复查日期 */
    recheckReason: text("recheck_reason"),
    nextRecheckDate: date("next_recheck_date", { mode: "string" }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("seo_evidence_query_idx").on(t.queryId, t.checkedAt),
    uniqueIndex("seo_evidence_request_uq").on(t.requestId),
  ],
);

/** AI 问题集。改题另建版本，换入口另建基线。 */
export const geoQuestionTable = pgTable("geo_question", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** 展示用业务编号 GEO-1004 */
  serial: integer("serial").generatedAlwaysAsIdentity(),
  ownerId: text("owner_id")
    .notNull()
    .references(() => authUser.id),
  /** 与问题版本互相引用，不做外键 */
  currentVersionId: uuid("current_version_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const geoQuestionVersionTable = pgTable(
  "geo_question_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    questionId: uuid("question_id")
      .notNull()
      .references(() => geoQuestionTable.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    text: text("text").notNull(),
    /** 如 non_brand_selection */
    intent: text("intent").notNull().default(""),
    isBrandTerm: boolean("is_brand_term").notNull().default(false),
    market: text("market").notNull().default("US"),
    language: text("language").notNull().default("en-US"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("geo_question_version_no_uq").on(t.questionId, t.versionNo)],
);

export const sampleStatusEnum = pgEnum("geo_sample_status", [
  "valid",
  "not_triggered",
  "failed",
  "not_executed",
]);

export const markEnum = pgEnum("geo_mark", ["yes", "no", "unknown"]);

/** 一次真实联网回答的采样槽。同槽只纳入一个核验结果。 */
export const geoSampleTable = pgTable(
  "geo_sample",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id),
    questionVersionId: uuid("question_version_id")
      .notNull()
      .references(() => geoQuestionVersionTable.id),
    batchId: uuid("batch_id").notNull(),
    repeatNo: integer("repeat_no").notNull().default(1),
    /** web / app / api，不同入口不混算 */
    entry: text("entry").notNull(),
    /** 地区、语言、联网开关、模型等采样条件 */
    conditions: jsonb("conditions").$type<Record<string, unknown>>().notNull(),
    /** baseline / recheck，以及把前后样本串起来的条件组 */
    phase: text("phase").notNull(),
    groupKey: text("group_key").notNull(),
    plannedAt: timestamp("planned_at", { withTimezone: true }),
    sampledAt: timestamp("sampled_at", { withTimezone: true }),
    status: sampleStatusEnum("status").notNull(),
    answerText: text("answer_text"),
    /** 实际引用的链接；没有就如实为空，不编造 */
    citations: jsonb("citations").$type<string[]>().notNull().default([]),
    rawEvidenceUrl: text("raw_evidence_url"),
    /** 人工标注：单纯提及不计推荐 */
    mentioned: markEnum("mentioned").notNull().default("unknown"),
    recommended: markEnum("recommended").notNull().default("unknown"),
    verifiedBy: text("verified_by"),
    /** 登记这次采样的业务请求；重复提交时据此返回同一条 */
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("geo_sample_slot_uq").on(t.questionVersionId, t.batchId, t.repeatNo),
    uniqueIndex("geo_sample_request_uq").on(t.requestId),
    index("geo_sample_group_idx").on(t.groupKey, t.phase),
  ],
);

/** SEO/GEO 优化建议备注，关联实际执行证据。不建独立任务。一条基线只有一份，再保存就更新它。 */
export const geoNoteTable = pgTable(
  "geo_note",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id),
    /** seo / geo */
    scope: text("scope").notNull(),
    /** 指向基线：证据 ID 或采样条件组 */
    baselineRef: text("baseline_ref").notNull(),
    note: text("note").notNull(),
    /** 关联的稿件或原帖 */
    linkedContentId: uuid("linked_content_id"),
    linkedPostUrl: text("linked_post_url"),
    executionEvidence: text("execution_evidence").notNull().default(""),
    /** 复查结果；SEO 数据未更新时写明待复测原因与复查安排 */
    recheckNote: text("recheck_note").notNull().default(""),
    /** 最近一次保存这份建议的业务请求；重复提交时据此返回同一条 */
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [uniqueIndex("geo_note_baseline_uq").on(t.scope, t.baselineRef)],
);
