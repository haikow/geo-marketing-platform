// App 推广（交互原型 P0 · App 推广记录与双店结果）：推广入口绑定、链路动作记录、官方商店数据。
// 平台只记录链路上真实发生的动作；首次下载、完成安装以官方报表为准，两者不混算。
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

/** post：独立帖子入口（每篇帖子一个推广编号）；shared_home：共用主页入口（只算到活动）。 */
export const promotionEntryEnum = pgEnum("promotion_entry", ["post", "shared_home"]);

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
]);

export const storePlatformEnum = pgEnum("store_platform", ["ios", "android"]);

/**
 * 推广链路上的一次真实动作：帖子入口被访问、落地页真实加载、商店按钮被点击。
 * 同一按钮动作的重试只计一次：计入的记录按动作编号唯一，重试照常留档但标成“排除”。
 * 去重会话另列。
 */
export const promotionEventTable = pgTable(
  "promotion_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 ACT-1001 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    /** 推广编号或活动编号 */
    entryCode: text("entry_code").notNull(),
    kind: promotionEventKindEnum("kind").notNull(),
    /** 只有商店跳转分端：ios / android。用文字而不是枚举，去重键里要能补空串。 */
    platform: text("platform"),
    /** 动作编号：跳转按按钮动作去重，到达按访问会话去重，入口访问每次一个新编号 */
    actionKey: text("action_key").notNull(),
    /** 页面生成的访问凭据，用来单独统计去重会话 */
    sessionKey: text("session_key"),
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
    index("promotion_event_entry_idx").on(t.entryCode, t.kind, t.occurredAt),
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
 * 官方商店数据。同一业务键（活动、平台、归属层级、推广编号、窗口）只保留一份有效结果：
 * 重复报告更新旧的并留历史，换任务、填报人或批次都不会新增下载量。
 */
export const storeReportTable = pgTable(
  "store_report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serial: integer("serial").generatedAlwaysAsIdentity(),
    campaignCode: text("campaign_code").notNull(),
    platform: storePlatformEnum("platform").notNull(),
    /** campaign：活动级，共用入口只能确认到活动；post：可归到单篇帖子 */
    attribution: text("attribution").notNull(),
    /** attribution 为 post 时必填 */
    entryCode: text("entry_code"),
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
        t.windowStart,
        t.windowEnd,
        t.windowTimezone,
      )
      .where(sql`${t.active} = true`),
    index("store_report_entry_idx").on(t.attribution, t.entryCode),
  ],
);
