// 预置产品资料、素材与渠道账号（PRD MVP-03）。员工只读，更新走受控后台配置。

import { ASSET_PURPOSE } from "@geo-platform/shared";
import {
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const brandTable = pgTable("brand", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const productStatusEnum = pgEnum("product_status", ["active", "disabled"]);

export const productTable = pgTable("product", {
  id: uuid("id").primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brandTable.id),
  /** 型号 */
  model: text("model").notNull(),
  name: text("name").notNull(),
  /** P0 固定美国 en-US */
  market: text("market").notNull().default("US"),
  language: text("language").notNull().default("en-US"),
  /** 当前生效的产品事实版本；未生效的版本不可引用为事实。 */
  currentFactVersionId: uuid("current_fact_version_id"),
  status: productStatusEnum("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .$onUpdate(() => new Date())
    .notNull(),
});

export const factVersionStatusEnum = pgEnum("fact_version_status", ["draft", "effective", "retired"]);

export const factVersionTable = pgTable(
  "product_fact_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => productTable.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    /** 事实条目列表：[{ key, text }]，按稳定 key 引用 */
    facts: text("facts").array().notNull(),
    /** 来源必须可回查 */
    sourceUrl: text("source_url").notNull(),
    sourceNote: text("source_note").notNull().default(""),
    effectiveAt: timestamp("effective_at", { withTimezone: true }),
    status: factVersionStatusEnum("status").notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("product_fact_version_product_no_uq").on(t.productId, t.versionNo)],
);

export const keywordTable = pgTable("keyword", {
  id: uuid("id").primaryKey().defaultRandom(),
  productId: uuid("product_id")
    .notNull()
    .references(() => productTable.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  /** 如 non_brand_selection / scenario / brand */
  intent: text("intent").notNull().default(""),
  /** topic（选题用）或 search（搜索监测用） */
  usage: text("usage").notNull().default("topic"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const knowledgeKindEnum = pgEnum("knowledge_kind", ["faq", "contact", "site", "promise"]);

export const knowledgeTable = pgTable("knowledge", {
  id: uuid("id").primaryKey().defaultRandom(),
  productId: uuid("product_id")
    .notNull()
    .references(() => productTable.id, { onDelete: "cascade" }),
  kind: knowledgeKindEnum("kind").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull().default(""),
  url: text("url"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const licenseTypeEnum = pgEnum("license_type", ["long_term", "dated"]);
export const assetStatusEnum = pgEnum("asset_status", ["active", "disabled"]);

export const assetTable = pgTable(
  "asset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    serial: integer("serial").generatedAlwaysAsIdentity(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brandTable.id),
    productId: uuid("product_id").references(() => productTable.id),
    /** P0 仅图片 */
    kind: text("kind").notNull().default("image"),
    /** 上传人；素材库预置素材为空 */
    ownerId: text("owner_id"),
    storageKey: text("storage_key").notNull(),
    url: text("url").notNull(),
    mimeType: text("mime_type").notNull(),
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    /** 登记的用途（PRD 3.4.3）。P0 只有社媒图文一种，预置素材也是。 */
    purpose: text("purpose").notNull().default(ASSET_PURPOSE),
    /** 许可来源必须登记 */
    licenseSource: text("license_source").notNull(),
    licenseType: licenseTypeEnum("license_type").notNull(),
    /** dated 许证必须有有效期 */
    licenseValidUntil: timestamp("license_valid_until", { withTimezone: true }),
    status: assetStatusEnum("status").notNull().default("active"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** 上传的幂等键：同一个请求重复提交只存一份；素材库预置素材为空 */
    requestId: uuid("request_id"),
  },
  (t) => [
    index("asset_owner_id_idx").on(t.ownerId),
    index("asset_product_id_idx").on(t.productId),
    uniqueIndex("asset_request_uq").on(t.requestId),
  ],
);

export const apiStatusEnum = pgEnum("channel_api_status", ["pending", "admitted", "rejected"]);

export const channelAccountTable = pgTable("channel_account", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** instagram / facebook */
  platform: text("platform").notNull(),
  handle: text("handle").notNull(),
  displayName: text("display_name").notNull(),
  market: text("market").notNull().default("US"),
  language: text("language").notNull().default("en-US"),
  timezone: text("timezone").notNull().default("America/New_York"),
  /** API 准入结论：未准入不允许选择自动发帖 */
  apiStatus: apiStatusEnum("api_status").notNull().default("pending"),
  /** 是否有人工发帖资格 */
  manualEnabled: boolean("manual_enabled").notNull().default(true),
  /** 原生后台入口 */
  nativeUrl: text("native_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
