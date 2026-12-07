// 审计、bot 令牌与受控后台配置（PRD MVP-10/13）。

import type { Scope } from "@geo-platform/shared";
import { bigint, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { authUser } from "./auth.ts";

/** 操作入口。审计里区分“本人操作”和“某人经 bot 操作”。 */
export const actorVias = ["web", "api", "mcp", "worker", "system"] as const;
export type ActorVia = (typeof actorVias)[number];

/** 审计流水：追加写入。凭证与不必要的个人信息不入日志。 */
export const auditLogTable = pgTable(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    /** 系统动作（如定时调度）没有操作人 */
    actorId: text("actor_id"),
    actorVia: text("actor_via").notNull(),
    objectType: text("object_type").notNull(),
    objectId: text("object_id").notNull(),
    action: text("action").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    reason: text("reason").notNull().default(""),
    requestId: text("request_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("audit_log_object_idx").on(t.objectType, t.objectId, t.id),
    index("audit_log_actor_idx").on(t.actorId, t.createdAt),
  ],
);

/**
 * 给 Grok bot 之类的 AI 客户端用的令牌。以某个员工身份行动，权限不超过该员工；
 * scope 单独授予，默认不含“确认发布”。
 */
export const apiTokenTable = pgTable(
  "api_token",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** 只存哈希，明文只在创建时返回一次 */
    tokenHash: text("token_hash").notNull().unique(),
    /** 明文前缀，便于在列表里辨认 */
    prefix: text("prefix").notNull(),
    scopes: text("scopes").array().$type<Scope[]>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("api_token_owner_idx").on(t.ownerId)],
);

/**
 * 登录连续失败计数（PRD 2.1“连续失败需限频”）。按登录名统计，登录成功清零。
 * 不存在的登录名同样计数，外部看不出账号是否存在。
 */
export const loginThrottleTable = pgTable("login_throttle", {
  username: text("username").primaryKey(),
  failures: integer("failures").notNull(),
  /** 本轮连续失败的第一次发生时间；超过窗口后从头再数 */
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
});

/** 受控后台配置的键值表。每次更新留痕。 */
export const appSettingTable = pgTable("app_setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});
