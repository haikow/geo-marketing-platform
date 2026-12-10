// 确认、发布计划、单账号任务、回执与任务流水（PRD MVP-08/09/14，状态规则见 PRD 4.4）。

import { planStatuses, publishModes, taskStatuses } from "@geo-platform/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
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
import { channelAccountTable } from "./catalog.ts";
import { contentTable, contentVersionTable } from "./content.ts";

export const planStatusEnum = pgEnum("publish_plan_status", [...planStatuses]);
export const publishModeEnum = pgEnum("publish_mode", [...publishModes]);
export const scheduleTypeEnum = pgEnum("schedule_type", ["now", "at"]);
export const taskStatusEnum = pgEnum("publish_task_status", [...taskStatuses]);
export const receiptStatusEnum = pgEnum("receipt_status", ["valid", "corrected", "void"]);

/** 确认记录：AI 确认、风险核验、计划确认分别留痕，并绑定具体版本。 */
export const confirmationTable = pgTable("confirmation", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** ai / risk / plan */
  objectType: text("object_type").notNull(),
  /** 被确认的版本或计划 */
  objectId: uuid("object_id").notNull(),
  versionId: uuid("version_id")
    .notNull()
    .references(() => contentVersionTable.id),
  /** 不可变快照：实际文案、素材与发布设置 */
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
  checklist: jsonb("checklist").$type<Record<string, unknown>>().notNull(),
  /** passed / returned */
  result: text("result").notNull(),
  operatorId: text("operator_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const publishPlanTable = pgTable(
  "publish_plan",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contentId: uuid("content_id")
      .notNull()
      .references(() => contentTable.id),
    versionId: uuid("version_id")
      .notNull()
      .references(() => contentVersionTable.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => channelAccountTable.id),
    placement: text("placement").notNull().default("feed"),
    trafficType: text("traffic_type").notNull().default("organic"),
    storySemiAuto: boolean("story_semi_auto").notNull().default(false),
    publishMode: publishModeEnum("publish_mode").notNull(),
    scheduleType: scheduleTypeEnum("schedule_type").notNull(),
    /** 当地日期与时间，原样保存；UTC 同时保存。 */
    localDate: text("local_date"),
    localTime: text("local_time"),
    timezone: text("timezone").notNull(),
    /** 立即办理也记录时点 */
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    status: planStatusEnum("status").notNull().default("confirmed"),
    confirmationId: uuid("confirmation_id")
      .notNull()
      .references(() => confirmationTable.id),
    /** 确认发布的幂等键：同一个请求重复提交只会建立一个计划 */
    requestId: uuid("request_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("publish_plan_request_uq").on(t.requestId)],
);

export const publishTaskTable = pgTable(
  "publish_task",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 展示用业务编号 PUB-1003 */
    serial: integer("serial").generatedAlwaysAsIdentity(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => publishPlanTable.id, { onDelete: "cascade" }),
    contentId: uuid("content_id")
      .notNull()
      .references(() => contentTable.id),
    versionId: uuid("version_id")
      .notNull()
      .references(() => contentVersionTable.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => channelAccountTable.id),
    placement: text("placement").notNull().default("feed"),
    trafficType: text("traffic_type").notNull().default("organic"),
    storySemiAuto: boolean("story_semi_auto").notNull().default(false),
    approvalStatus: text("approval_status").notNull().default("approved"),
    approvalNote: text("approval_note").notNull().default(""),
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    publishMode: publishModeEnum("publish_mode").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    status: taskStatusEnum("status").notNull().default("pending"),
    /** 重试沿用业务请求，尝试号递增 */
    attemptNo: integer("attempt_no").notNull().default(1),
    supersedesTaskId: uuid("supersedes_task_id"),
    pauseReason: text("pause_reason"),
    /** permission / asset_expired / missed_window / api_error / other */
    failureKind: text("failure_kind"),
    failureReason: text("failure_reason"),
    /** 仅明确未发且可重试的错误为 true */
    retryable: boolean("retryable").notNull().default(false),
    /** 执行租约：超时后可被恢复，未知结果不自动重发 */
    leaseOwner: text("lease_owner"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** App 推广的任务：确认发布那一刻锁定的推广入口配置与主链接配置版本。之后改配置不影响这个任务。 */
    promotionBindingId: uuid("promotion_binding_id"),
    masterLinkVersionId: uuid("master_link_version_id"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (t) => [
    // 版本 + 账号 + 版位 + 场次（计划）识别重复请求，允许同账号不同版位（如 Story 与 Reels）并存。
    uniqueIndex("publish_task_version_account_plan_uq").on(t.versionId, t.accountId, t.placement, t.planId),
    index("publish_task_content_idx").on(t.contentId),
    index("publish_task_status_schedule_idx").on(t.status, t.scheduledAt),
  ],
);

export const receiptTable = pgTable(
  "receipt",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => publishTaskTable.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => channelAccountTable.id),
    /** 可解析时的平台帖子 ID */
    postId: text("post_id"),
    postUrl: text("post_url").notNull(),
    /** 去重键：帖子 ID；没有时使用经核验的规范 URL */
    dedupKey: text("dedup_key").notNull(),
    actualAt: timestamp("actual_at", { withTimezone: true }).notNull(),
    /** 人工员工或服务身份 */
    operatorId: text("operator_id").notNull(),
    status: receiptStatusEnum("status").notNull().default("valid"),
    correctionOfId: uuid("correction_of_id"),
    reason: text("reason").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // 同一账号同一帖子只保留一条有效回执；更正后旧回执置为 corrected。
    uniqueIndex("receipt_account_dedup_uq").on(t.accountId, t.dedupKey).where(sql`${t.status} = 'valid'`),
    index("receipt_task_idx").on(t.taskId),
  ],
);

/** 任务状态流水：追加写入，记录操作者、前后状态、原因及请求 ID。 */
export const taskEventTable = pgTable(
  "task_event",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => publishTaskTable.id, { onDelete: "cascade" }),
    fromStatus: taskStatusEnum("from_status"),
    toStatus: taskStatusEnum("to_status"),
    event: text("event").notNull(),
    actorId: text("actor_id"),
    actorVia: text("actor_via").notNull(),
    reason: text("reason").notNull().default(""),
    requestId: text("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("task_event_task_idx").on(t.taskId, t.id)],
);
