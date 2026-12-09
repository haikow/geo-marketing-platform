// App 推广（V4.11.5 全平台推广链接、Shlink 对接、双端分流与多源同步 + 保留 V4.10.4 落地页可选模式）。
// 平台记录链路上真实发生的访问、跳转与 Shlink 同步访问；首次下载、完成安装以官方报表为准，两者不混算。
import { sql } from "drizzle-orm";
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
import { contentTable } from "./content.ts";

/** post：独立帖子/内容主链接；shared_home：共用主页入口（只算到活动）。 */
export const promotionEntryEnum = pgEnum("promotion_entry", ["post", "shared_home"]);

/**
 * 推广平台字典（PRD 3.5.5.1 #3）：预置 7 个主流平台 + 管理员可新增自定义平台。
 * 链接生成与第一方追踪不依赖社媒 API 授权；停用仅禁止新分发，保留历史识别与合法跳转。
 */
export const promotionPlatformTable = pgTable(
  "promotion_platform",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    displayName: text("display_name").notNull(),
    sourceCode: text("source_code").notNull(),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(100),
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("promotion_platform_code_uq").on(t.sourceCode),
    uniqueIndex("promotion_platform_request_uq").on(t.requestId),
  ],
);

/**
 * 唯一主推广链接（PRD 3.5.5.1 #2/#6）：同一项目、App、活动、独立内容只对应一个主链接与 tracking_id，
 * 并由 Shlink 托管短链路径与动态设备/渠道重定向规则。
 */
export const promotionMasterLinkTable = pgTable(
  "promotion_master_link",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serial: integer("serial").generatedAlwaysAsIdentity(),
    promotionCode: text("promotion_code").notNull(),
    trackingId: text("tracking_id").notNull(),
    slug: text("slug").notNull(),
    projectId: text("project_id").notNull().default("AIGUTTA"),
    appId: text("app_id").notNull().default("GUTTA_APP"),
    activityId: text("activity_id").notNull(),
    scopeKey: text("scope_key").notNull(),
    contentId: uuid("content_id").references(() => contentTable.id, { onDelete: "cascade" }),
    videoId: text("video_id"),
    entryType: promotionEntryEnum("entry_type").notNull().default("post"),
    activeVersionNo: integer("active_version_no").notNull().default(1),
    /** Shlink 同步后的短码、域名和完整短链地址 */
    shlinkShortCode: text("shlink_short_code"),
    shlinkDomain: text("shlink_domain"),
    shlinkShortUrl: text("shlink_short_url"),
    shlinkSyncedAt: timestamp("shlink_synced_at", { withTimezone: true }),
    shlinkSyncError: text("shlink_sync_error"),
    /** 发前双端试跳核验状态：pending_test / verified */
    verificationStatus: text("verification_status").notNull().default("pending_test"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    verifiedBy: text("verified_by"),
    verificationNote: text("verification_note").notNull().default(""),
    testedDevices: jsonb("tested_devices").$type<string[]>().notNull().default([]),
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    uniqueIndex("promotion_master_link_request_uq").on(t.requestId),
    uniqueIndex("promotion_master_link_tracking_uq").on(t.trackingId),
    uniqueIndex("promotion_master_link_slug_uq").on(t.slug),
    uniqueIndex("promotion_master_link_scope_uq").on(t.projectId, t.appId, t.activityId, t.scopeKey),
    index("promotion_master_link_content_idx").on(t.contentId),
  ],
);

/**
 * 主链接的双店目标版本历史（PRD 3.5.5.1 #8/#9）：切换 Apple 普通页/活动目标或修改双店链接时
 * 新增版本，不新建主链接、不覆盖历史配置或回填旧归因。
 */
export const promotionMasterLinkVersionTable = pgTable(
  "promotion_master_link_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    masterLinkId: uuid("master_link_id")
      .notNull()
      .references(() => promotionMasterLinkTable.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    iosStoreUrl: text("ios_store_url"),
    androidStoreUrl: text("android_store_url"),
    iosFallbackMode: text("ios_fallback_mode").notNull().default("campaign"),
    iosAttributionScope: text("ios_attribution_scope").notNull().default("content"),
    androidAttributionScope: text("android_attribution_scope").notNull().default("content"),
    configSnapshot: jsonb("config_snapshot").$type<Record<string, unknown>>().notNull(),
    reason: text("reason").notNull().default(""),
    effectiveAt: timestamp("effective_at", { withTimezone: true }).defaultNow().notNull(),
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("promotion_link_version_no_uq").on(t.masterLinkId, t.versionNo),
    uniqueIndex("promotion_link_version_request_uq").on(t.requestId),
  ],
);

/**
 * 内容 × 平台独立官方活动目标映射（PRD 3.5.5.1 #5）：仅在官方参数与披露条件核验后启用渠道级目标。
 */
export const promotionChannelTargetTable = pgTable(
  "promotion_channel_target",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    masterLinkId: uuid("master_link_id")
      .notNull()
      .references(() => promotionMasterLinkTable.id, { onDelete: "cascade" }),
    sourceCode: text("source_code").notNull(),
    iosUrl: text("ios_url"),
    androidUrl: text("android_url"),
    iosCampaignToken: text("ios_campaign_token"),
    androidUtmSource: text("android_utm_source"),
    androidUtmCampaign: text("android_utm_campaign"),
    verified: boolean("verified").notNull().default(false),
    requestId: uuid("request_id"),
    updatedBy: text("updated_by").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("promotion_channel_target_uq").on(t.masterLinkId, t.sourceCode),
    uniqueIndex("promotion_channel_target_request_uq").on(t.requestId),
  ],
);

/**
 * 某篇稿件的推广入口配置。重新绑定会新建一份并停用旧的；
 * 已发布任务引用的那一份保持不动，所以改配置不影响历史任务。
 */
export const promotionBindingTable = pgTable(
  "promotion_binding",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 TRK-1003 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => contentTable.id, { onDelete: "cascade" }),
    entryType: promotionEntryEnum("entry_type").notNull(),
    /** 独立帖子入口：随帖子链接传递的推广编号。共用主页入口：活动编号，多篇帖子共用。 */
    entryCode: text("entry_code").notNull(),
    /** 关联的唯一主推广链接及其生效版本 */
    masterLinkId: uuid("master_link_id").references(() => promotionMasterLinkTable.id),
    masterLinkVersionId: uuid("master_link_version_id"),
    /** 绑定那一刻的接入配置快照：落地页、双店地址、活动编号 */
    config: jsonb("config").$type<Record<string, unknown>>().notNull(),
    active: boolean("active").notNull().default(true),
    /** 发起这次绑定的业务请求；重复提交时据此返回同一条 */
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("promotion_binding_request_uq").on(t.requestId),
    uniqueIndex("promotion_binding_code_uq").on(t.entryCode).where(sql`${t.entryType} = 'post'`),
    // 一篇稿件同一时间只有一份生效的配置。
    uniqueIndex("promotion_binding_active_uq").on(t.contentId).where(sql`${t.active} = true`),
    index("promotion_binding_content_idx").on(t.contentId),
  ],
);

export const promotionEventKindEnum = pgEnum("promotion_event_kind", [
  "entry_visit",
  "landing_arrival",
  "store_click",
  "smart_visit",
]);

export const storePlatformEnum = pgEnum("store_platform", ["ios", "android"]);

/**
 * 推广链路上的一次真实动作：智能短链有效访问（smart_visit，来自 Shlink 同步或自有 /r 路由）、
 * 落地页模式入口访问（entry_visit）、落地页到达（landing_arrival）、商店按钮点击（store_click）。
 */
export const promotionEventTable = pgTable(
  "promotion_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 ACT-1001 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    /** 推广编号或活动编号（tracking_id） */
    entryCode: text("entry_code").notNull(),
    masterLinkId: uuid("master_link_id"),
    publishInstanceId: uuid("publish_instance_id"),
    kind: promotionEventKindEnum("kind").notNull(),
    /** 只有商店跳转分端：ios / android。用文字而不是枚举，去重键里要能补空串。 */
    platform: text("platform"),
    /** 动作编号：跳转按按钮动作去重，到达按访问会话去重，入口/智能访问按事件或 Shlink 访问 ID 去重 */
    actionKey: text("action_key").notNull(),
    /** 页面生成的访问凭据或匿名会话键，用来单独统计去重会话 */
    sessionKey: text("session_key"),
    /** 渠道标识（已核验存在于平台字典中才写入，缺失/无效保持 null 并记入未识别渠道异常） */
    sourceCode: text("source_code"),
    rawSourceParam: text("raw_source_param"),
    pubParam: text("pub_param"),
    sourceDetectionMethod: text("source_detection_method").notNull().default("legacy"),
    referrerHost: text("referrer_host"),
    /** 访问时的设备系统：ios / android / other / unknown */
    os: text("os"),
    /** 实际跳转目标：ios / android / dual_store_page / landing_page */
    targetStore: text("target_store"),
    redirectStatus: integer("redirect_status"),
    testFlag: boolean("test_flag").notNull().default(false),
    configVersion: integer("config_version"),
    collectorSource: text("collector_source").notNull().default("first_party"),
    externalVisitId: text("external_visit_id"),
    geoCountry: text("geo_country"),
    geoCity: text("geo_city"),
    counted: boolean("counted").notNull().default(true),
    excludeReason: text("exclude_reason"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // 只有计入的记录受唯一约束：同一动作的重试可以照常写入，标成不计入。
    uniqueIndex("promotion_event_action_uq")
      .on(t.entryCode, t.kind, sql`coalesce(${t.platform}, '')`, t.actionKey)
      .where(sql`${t.counted} = true`),
    uniqueIndex("promotion_event_ext_visit_uq")
      .on(t.externalVisitId)
      .where(sql`${t.externalVisitId} is not null`),
    index("promotion_event_entry_idx").on(t.entryCode, t.kind, t.occurredAt),
    index("promotion_event_source_idx").on(t.sourceCode, t.occurredAt),
  ],
);

/** verified 已核验 / pending 待回传 / insufficient 样本不足 / no_access 未接入或无权限 / failed 取数失败 */
export const storeReportStatusEnum = pgEnum("store_report_status", [
  "verified",
  "pending",
  "insufficient",
  "no_access",
  "failed",
]);

/**
 * 官方商店数据。同一业务键（活动、平台、归属层级、推广编号、渠道标识、窗口）只保留一份有效结果：
 * 重复报告更新旧的并留历史，换任务、填报人或批次都不会新增下载量。
 */
export const storeReportTable = pgTable(
  "store_report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serial: integer("serial").generatedAlwaysAsIdentity(),
    campaignCode: text("campaign_code").notNull(),
    platform: storePlatformEnum("platform").notNull(),
    /** campaign：活动级；post：内容/独立入口级；channel：内容×平台级 */
    attribution: text("attribution").notNull(),
    /** attribution 为 post 或 channel 时必填 */
    entryCode: text("entry_code"),
    /** attribution 为 channel 时填写渠道标识 */
    sourceCode: text("source_code"),
    windowStart: date("window_start", { mode: "string" }).notNull(),
    windowEnd: date("window_end", { mode: "string" }).notNull(),
    /** 官方报告自己的窗口时区，原样保留 */
    windowTimezone: text("window_timezone").notNull(),
    /** 没有回传的值为空，不填 0；只有官方确认的零才是 0 */
    metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull(),
    status: storeReportStatusEnum("status").notNull(),
    /** App Store Connect / Play Console */
    source: text("source").notNull(),
    evidenceUrl: text("evidence_url"),
    note: text("note").notNull().default(""),
    active: boolean("active").notNull().default(true),
    verifiedBy: text("verified_by").notNull(),
    /** 发起这次登记的业务请求；重复提交时据此返回同一份 */
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("store_report_request_uq").on(t.requestId),
    uniqueIndex("store_report_active_uq")
      .on(
        t.campaignCode,
        t.platform,
        t.attribution,
        sql`coalesce(${t.entryCode}, '')`,
        sql`coalesce(${t.sourceCode}, '')`,
        t.windowStart,
        t.windowEnd,
        t.windowTimezone,
      )
      .where(sql`${t.active} = true`),
    index("store_report_entry_idx").on(t.attribution, t.entryCode),
  ],
);

/**
 * 外部指标快照（P0 Meta Ads 只读、社媒原生指标、App 内分析）：按唯一 canonical_key 幂等覆盖并留档。
 */
export const promotionExternalMetricTable = pgTable(
  "promotion_external_metric",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serial: integer("serial").generatedAlwaysAsIdentity(),
    source: text("source").notNull(),
    scopeType: text("scope_type").notNull(),
    scopeKey: text("scope_key").notNull(),
    canonicalKey: text("canonical_key").notNull(),
    windowStart: date("window_start", { mode: "string" }).notNull(),
    windowEnd: date("window_end", { mode: "string" }).notNull(),
    windowTimezone: text("window_timezone").notNull(),
    status: storeReportStatusEnum("status").notNull().default("verified"),
    currency: text("currency"),
    metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull(),
    trackingId: text("tracking_id"),
    adId: text("ad_id"),
    paidType: text("paid_type").notNull().default("unknown"),
    evidenceUrl: text("evidence_url"),
    note: text("note").notNull().default(""),
    active: boolean("active").notNull().default(true),
    verifiedBy: text("verified_by").notNull(),
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("promotion_ext_metric_request_uq").on(t.requestId),
    uniqueIndex("promotion_ext_metric_active_uq").on(t.canonicalKey).where(sql`${t.active} = true`),
    index("promotion_ext_metric_window_idx").on(t.source, t.windowStart, t.windowEnd),
  ],
);

/** P0 各数据源同步状态与游标（辅助信息区展示）。 */
export const promotionSyncStateTable = pgTable("promotion_sync_state", {
  connectorKey: text("connector_key").primaryKey(),
  displayName: text("display_name").notNull(),
  mode: text("mode").notNull().default("auto"),
  status: text("status").notNull().default("not_connected"),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  latestBusinessDate: text("latest_business_date"),
  nextPlannedAt: timestamp("next_planned_at", { withTimezone: true }),
  cursor: text("cursor"),
  errorMessage: text("error_message"),
  coverageNote: text("coverage_note").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});
