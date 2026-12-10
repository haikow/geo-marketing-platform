// 主推广链接、全平台字典、渠道级官方目标、发前试跳核验与第一方 /r 智能分流（PRD 3.5.5）。

import { randomUUID } from "node:crypto";
import { authConfig } from "@geo-platform/config";
import {
  appSettingTable,
  channelAccountTable,
  contentTable,
  type Db,
  promotionBindingTable,
  promotionChannelTargetTable,
  promotionEventTable,
  promotionMasterLinkTable,
  promotionMasterLinkVersionTable,
  promotionPlatformTable,
  promotionSyncStateTable,
  publishTaskTable,
  receiptTable,
  type Tx,
  taskEventTable,
} from "@geo-platform/db";
import {
  type AppPromotionConfig,
  type AttributionScope,
  appPromotionConfigInput,
  businessDayWindow,
  createPromotionPlatformInput,
  DEFAULT_ALLOWED_STORE_HOSTS,
  DomainError,
  dualStoreChoiceInput,
  ensureMasterLinkInput,
  formatCode,
  type IosFallbackMode,
  updateMasterLinkTargetsInput,
  updatePromotionPlatformInput,
  upsertChannelTargetInput,
  verifyMasterLinkInput,
} from "@geo-platform/shared";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { type Actor, assertOwned, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { SETTING_KEYS } from "../catalog.ts";
import { lockOwner } from "../owner-lock.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";
import {
  assertSafeStoreUrl,
  buildDerivedPlatformLinks,
  type DerivedPlatformLink,
  type DeviceOs,
  detectBotReason,
  detectOsFromUserAgent,
  extractRefererHost,
  isSafeStoreUrl,
} from "./redirect.ts";

/** PRD 3.5.5.1 #3 预置的推广平台字典（不依赖任何平台 OAuth 或原生 API）。 */
export const BUILTIN_PLATFORMS = [
  { sourceCode: "instagram", displayName: "Instagram", sortOrder: 10 },
  { sourceCode: "facebook", displayName: "Facebook", sortOrder: 20 },
  { sourceCode: "x", displayName: "X", sortOrder: 30 },
  { sourceCode: "tiktok", displayName: "TikTok", sortOrder: 40 },
  { sourceCode: "youtube", displayName: "YouTube", sortOrder: 50 },
  { sourceCode: "reddit", displayName: "Reddit", sortOrder: 60 },
  { sourceCode: "discord", displayName: "Discord", sortOrder: 70 },
] as const;

export interface PromotionPlatformView {
  id: string;
  displayName: string;
  sourceCode: string;
  isBuiltin: boolean;
  enabled: boolean;
  sortOrder: number;
  createdAt: Date;
}

export interface ChannelTargetView {
  id: string;
  sourceCode: string;
  iosUrl: string | null;
  androidUrl: string | null;
  iosCampaignToken: string | null;
  androidUtmSource: string | null;
  androidUtmCampaign: string | null;
  verified: boolean;
  updatedAt: Date;
}

export interface MasterLinkVersionView {
  id: string;
  versionNo: number;
  iosStoreUrl: string | null;
  androidStoreUrl: string | null;
  iosFallbackMode: IosFallbackMode;
  iosAttributionScope: AttributionScope;
  androidAttributionScope: Exclude<AttributionScope, "plain_store_clicks_only">;
  reason: string;
  effectiveAt: Date;
}

export interface MasterLinkView {
  id: string;
  promotionCode: string;
  trackingId: string;
  slug: string;
  projectId: string;
  appId: string;
  activityId: string;
  contentId: string | null;
  videoId: string | null;
  entryType: "post" | "shared_home";
  /** 内部主链接（页面仅管理，不提供无尾缀正式分发复制入口） */
  masterUrl: string;
  verificationStatus: "pending_test" | "verified";
  verifiedAt: Date | null;
  verificationNote: string;
  testedDevices: string[];
  activeVersion: MasterLinkVersionView;
  channelTargets: ChannelTargetView[];
  /** 所有已启用平台的带 ?src= 专属推广地址 */
  derivedLinks: DerivedPlatformLink[];
  createdAt: Date;
}

export interface PromotionMappingRow {
  promotionId: string;
  promotionCode: string;
  trackingId: string;
  masterLinkId: string;
  slug: string;
  masterUrl: string;
  projectId: string;
  appId: string;
  activityId: string;
  contentId: string | null;
  videoId: string | null;
  activeVersionNo: number;
  iosStoreUrl: string | null;
  androidStoreUrl: string | null;
  iosFallbackMode: IosFallbackMode;
  iosAttributionScope: AttributionScope;
  androidAttributionScope: string;
  verificationStatus: string;
  platformSourceCode: string;
  platformDisplayName: string;
  platformEnabled: boolean;
  derivedUrl: string;
  channelIosUrl: string | null;
  channelAndroidUrl: string | null;
  channelTargetVerified: boolean;
  publishInstances: {
    taskId: string;
    taskCode: string;
    status: string;
    postUrl: string | null;
    actualAt: Date | null;
  }[];
}

function webOriginFallback(): string {
  try {
    return new URL(authConfig().BETTER_AUTH_URL).origin;
  } catch {
    return "http://localhost:3000";
  }
}

/**
 * 解析自研第一方短链主地址：优先取 App 推广配置中的自有短链域名（/r/<slug>），
 * 未配置自有短域名时回退到站点地址 /r/<slug>。
 */
export function resolveMasterUrl(link: { slug: string }, appConfig: AppPromotionConfig | null): string {
  const rawDomain = appConfig?.shortLinkDomain?.trim();
  if (rawDomain) {
    const normalized = /^https?:\/\//i.test(rawDomain)
      ? rawDomain.replace(/\/+$/, "")
      : `https://${rawDomain.replace(/\/+$/, "")}`;
    return `${normalized}/r/${link.slug}`;
  }
  return `${webOriginFallback()}/r/${link.slug}`;
}

export function allowedHostsFromConfig(config: AppPromotionConfig | null): string[] {
  const hosts = new Set<string>(DEFAULT_ALLOWED_STORE_HOSTS.map((h) => h.toLowerCase()));
  if (config) {
    for (const h of config.allowedStoreHosts) hosts.add(h.toLowerCase());
    for (const url of [config.iosStoreUrl, config.androidStoreUrl]) {
      if (url) {
        try {
          hosts.add(new URL(url).hostname.toLowerCase());
        } catch {
          // ignore malformed historical value
        }
      }
    }
  }
  return [...hosts];
}

/** 幂等补齐 P0 预置 7 个平台字典。 */
export async function ensureBuiltinPlatforms(tx: Tx): Promise<void> {
  for (const item of BUILTIN_PLATFORMS) {
    await tx
      .insert(promotionPlatformTable)
      .values({
        displayName: item.displayName,
        sourceCode: item.sourceCode,
        isBuiltin: true,
        enabled: true,
        sortOrder: item.sortOrder,
        createdBy: "system",
      })
      .onConflictDoNothing({ target: promotionPlatformTable.sourceCode });
  }
}

export async function listPromotionPlatforms(
  db: Db,
  includeDisabled = true,
): Promise<PromotionPlatformView[]> {
  return db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const rows = await tx
      .select()
      .from(promotionPlatformTable)
      .where(includeDisabled ? undefined : eq(promotionPlatformTable.enabled, true))
      .orderBy(asc(promotionPlatformTable.sortOrder), asc(promotionPlatformTable.createdAt));
    return rows.map((r) => ({
      id: r.id,
      displayName: r.displayName,
      sourceCode: r.sourceCode,
      isBuiltin: r.isBuiltin,
      enabled: r.enabled,
      sortOrder: r.sortOrder,
      createdAt: r.createdAt,
    }));
  });
}

export async function createPromotionPlatform(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<PromotionPlatformView> {
  requireScope(actor, "admin");
  const input = parseInput(createPromotionPlatformInput, raw);
  try {
    return await db.transaction(async (tx) => {
      await ensureBuiltinPlatforms(tx);
      const [replayed] = await tx
        .select()
        .from(promotionPlatformTable)
        .where(eq(promotionPlatformTable.requestId, input.requestId))
        .limit(1);
      if (replayed) {
        return {
          id: replayed.id,
          displayName: replayed.displayName,
          sourceCode: replayed.sourceCode,
          isBuiltin: replayed.isBuiltin,
          enabled: replayed.enabled,
          sortOrder: replayed.sortOrder,
          createdAt: replayed.createdAt,
        };
      }
      const [dup] = await tx
        .select({ id: promotionPlatformTable.id })
        .from(promotionPlatformTable)
        .where(eq(promotionPlatformTable.sourceCode, input.sourceCode))
        .limit(1);
      if (dup) {
        throw new DomainError("CONFLICT", `渠道标识 ${input.sourceCode} 已被占用，已发或历史标识不可复用`);
      }
      const [inserted] = await tx
        .insert(promotionPlatformTable)
        .values({
          displayName: input.displayName,
          sourceCode: input.sourceCode,
          isBuiltin: false,
          enabled: true,
          sortOrder: 200,
          requestId: input.requestId,
          createdBy: actor.userId,
        })
        .returning();
      if (!inserted) throw new DomainError("INTERNAL", "新增平台失败");
      await writeAudit(tx, {
        actor,
        objectType: "promotion_platform",
        objectId: inserted.id,
        action: "promotion.platform.create",
        requestId: input.requestId,
        metadata: { sourceCode: inserted.sourceCode, displayName: inserted.displayName },
      });
      return {
        id: inserted.id,
        displayName: inserted.displayName,
        sourceCode: inserted.sourceCode,
        isBuiltin: inserted.isBuiltin,
        enabled: inserted.enabled,
        sortOrder: inserted.sortOrder,
        createdAt: inserted.createdAt,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new DomainError("CONFLICT", `渠道标识 ${input.sourceCode} 已存在或请求重复`);
    }
    throw error;
  }
}

export async function updatePromotionPlatform(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<PromotionPlatformView> {
  requireScope(actor, "admin");
  const input = parseInput(updatePromotionPlatformInput, raw);
  return db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const [existing] = await tx
      .select()
      .from(promotionPlatformTable)
      .where(eq(promotionPlatformTable.id, input.platformId))
      .limit(1);
    if (!existing) throw new DomainError("NOT_FOUND", "推广平台不存在");
    const [updated] = await tx
      .update(promotionPlatformTable)
      .set({
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      })
      .where(eq(promotionPlatformTable.id, existing.id))
      .returning();
    if (!updated) throw new DomainError("INTERNAL", "更新推广平台失败");
    await writeAudit(tx, {
      actor,
      objectType: "promotion_platform",
      objectId: updated.id,
      action: "promotion.platform.update",
      metadata: {
        sourceCode: updated.sourceCode,
        displayName: updated.displayName,
        enabled: updated.enabled,
      },
    });
    return {
      id: updated.id,
      displayName: updated.displayName,
      sourceCode: updated.sourceCode,
      isBuiltin: updated.isBuiltin,
      enabled: updated.enabled,
      sortOrder: updated.sortOrder,
      createdAt: updated.createdAt,
    };
  });
}

async function readAppConfig(tx: Tx): Promise<AppPromotionConfig | null> {
  const [row] = await tx
    .select({ value: appSettingTable.value })
    .from(appSettingTable)
    .where(eq(appSettingTable.key, SETTING_KEYS.appPromotion));
  if (!row) return null;
  const parsed = appPromotionConfigInput.safeParse(row.value);
  return parsed.success ? parsed.data : null;
}

export async function buildMasterLinkView(tx: Tx, linkId: string): Promise<MasterLinkView> {
  await ensureBuiltinPlatforms(tx);
  const appConfig = await readAppConfig(tx);
  const [link] = await tx
    .select()
    .from(promotionMasterLinkTable)
    .where(eq(promotionMasterLinkTable.id, linkId))
    .limit(1);
  if (!link) throw new DomainError("NOT_FOUND", "主推广链接不存在");

  const [version] = await tx
    .select()
    .from(promotionMasterLinkVersionTable)
    .where(
      and(
        eq(promotionMasterLinkVersionTable.masterLinkId, link.id),
        eq(promotionMasterLinkVersionTable.versionNo, link.activeVersionNo),
      ),
    )
    .limit(1);
  if (!version) throw new DomainError("INTERNAL", "主推广链接缺少生效配置版本");

  const targets = await tx
    .select()
    .from(promotionChannelTargetTable)
    .where(eq(promotionChannelTargetTable.masterLinkId, link.id))
    .orderBy(asc(promotionChannelTargetTable.sourceCode));
  const platforms = await tx
    .select()
    .from(promotionPlatformTable)
    .where(eq(promotionPlatformTable.enabled, true))
    .orderBy(asc(promotionPlatformTable.sortOrder), asc(promotionPlatformTable.createdAt));

  const masterUrl = resolveMasterUrl(link, appConfig);

  const channelTargets: ChannelTargetView[] = targets.map((t) => ({
    id: t.id,
    sourceCode: t.sourceCode,
    iosUrl: t.iosUrl,
    androidUrl: t.androidUrl,
    iosCampaignToken: t.iosCampaignToken,
    androidUtmSource: t.androidUtmSource,
    androidUtmCampaign: t.androidUtmCampaign,
    verified: t.verified,
    updatedAt: t.updatedAt,
  }));

  const derivedLinks = buildDerivedPlatformLinks(
    masterUrl,
    platforms.map((p) => ({ id: p.id, displayName: p.displayName, sourceCode: p.sourceCode })),
    channelTargets,
  );

  return {
    id: link.id,
    promotionCode: link.promotionCode,
    trackingId: link.trackingId,
    slug: link.slug,
    projectId: link.projectId,
    appId: link.appId,
    activityId: link.activityId,
    contentId: link.contentId,
    videoId: link.videoId,
    entryType: link.entryType,
    masterUrl,
    verificationStatus: link.verificationStatus === "verified" ? "verified" : "pending_test",
    verifiedAt: link.verifiedAt,
    verificationNote: link.verificationNote,
    testedDevices: link.testedDevices,
    activeVersion: {
      id: version.id,
      versionNo: version.versionNo,
      iosStoreUrl: version.iosStoreUrl,
      androidStoreUrl: version.androidStoreUrl,
      iosFallbackMode:
        version.iosFallbackMode === "plain_store_clicks_only" ? "plain_store_clicks_only" : "campaign",
      iosAttributionScope: (version.iosAttributionScope as AttributionScope) || "content",
      androidAttributionScope:
        (version.androidAttributionScope as Exclude<AttributionScope, "plain_store_clicks_only">) ||
        "content",
      reason: version.reason,
      effectiveAt: version.effectiveAt,
    },
    channelTargets,
    derivedLinks,
    createdAt: link.createdAt,
  };
}

/** 在事务内创建或复用唯一主推广链接（PRD 3.5.5.1 #2/#6：同一项目/App/活动/内容唯一）。 */
export async function ensureMasterLinkInTx(
  tx: Tx,
  actor: Actor,
  params: {
    requestId: string;
    contentId: string;
    entryType: "post" | "shared_home";
    trackingIdHint?: string;
    slug?: string;
    iosStoreUrl?: string | null;
    androidStoreUrl?: string | null;
    iosFallbackMode?: IosFallbackMode;
    videoId?: string | null;
    activityId?: string | null;
    config: AppPromotionConfig;
  },
): Promise<{ linkId: string; versionId: string; trackingId: string; newlyCreated: boolean }> {
  const { config } = params;
  const projectId = config.projectId || "AIGUTTA";
  const appId = config.appId || "GUTTA_APP";
  const activityId = params.activityId || config.campaignCode;
  const scopeKey = params.entryType === "shared_home" ? "shared_home" : params.contentId;

  const [existing] = await tx
    .select()
    .from(promotionMasterLinkTable)
    .where(
      and(
        eq(promotionMasterLinkTable.projectId, projectId),
        eq(promotionMasterLinkTable.appId, appId),
        eq(promotionMasterLinkTable.activityId, activityId),
        eq(promotionMasterLinkTable.scopeKey, scopeKey),
      ),
    )
    .limit(1);

  if (existing) {
    const [ver] = await tx
      .select({ id: promotionMasterLinkVersionTable.id })
      .from(promotionMasterLinkVersionTable)
      .where(
        and(
          eq(promotionMasterLinkVersionTable.masterLinkId, existing.id),
          eq(promotionMasterLinkVersionTable.versionNo, existing.activeVersionNo),
        ),
      )
      .limit(1);
    return {
      linkId: existing.id,
      versionId: ver?.id ?? "",
      trackingId: existing.trackingId,
      newlyCreated: false,
    };
  }

  const allowedHosts = allowedHostsFromConfig(config);
  const iosUrl = params.iosStoreUrl ?? config.iosStoreUrl;
  const androidUrl = params.androidStoreUrl ?? config.androidStoreUrl;
  if (iosUrl) assertSafeStoreUrl(iosUrl, allowedHosts, "App Store 推广链接");
  if (androidUrl) assertSafeStoreUrl(androidUrl, allowedHosts, "Google Play 推广链接");

  const tempSlug = `tmp-${randomUUID().slice(0, 12)}`;
  const [inserted] = await tx
    .insert(promotionMasterLinkTable)
    .values({
      promotionCode: tempSlug,
      trackingId: params.trackingIdHint ?? tempSlug,
      slug: params.slug ?? tempSlug,
      projectId,
      appId,
      activityId,
      scopeKey,
      // 共用主页入口由活动下多篇内容共享，不绑在单篇稿件外键上，避免删单稿级联影响共用链接
      contentId: params.entryType === "shared_home" ? null : params.contentId,
      videoId: params.videoId ?? null,
      entryType: params.entryType,
      activeVersionNo: 1,
      requestId: params.requestId,
      createdBy: actor.userId,
    })
    .returning();
  if (!inserted) throw new DomainError("INTERNAL", "主推广链接创建失败");

  const promotionCode = formatCode("PRM", inserted.serial);
  const trackingId =
    params.trackingIdHint ??
    (params.entryType === "shared_home" ? activityId : formatCode("TRK", inserted.serial));
  const slug = (params.slug ?? trackingId).toLowerCase();

  await tx
    .update(promotionMasterLinkTable)
    .set({ promotionCode, trackingId, slug })
    .where(eq(promotionMasterLinkTable.id, inserted.id));

  const iosFallbackMode = params.iosFallbackMode ?? config.iosFallbackMode ?? "campaign";
  const iosAttributionScope: AttributionScope =
    iosFallbackMode === "plain_store_clicks_only"
      ? "plain_store_clicks_only"
      : params.entryType === "shared_home"
        ? "shared_campaign"
        : "content";
  const androidAttributionScope = params.entryType === "shared_home" ? "shared_campaign" : "content";

  const [version] = await tx
    .insert(promotionMasterLinkVersionTable)
    .values({
      masterLinkId: inserted.id,
      versionNo: 1,
      iosStoreUrl: iosUrl,
      androidStoreUrl: androidUrl,
      iosFallbackMode,
      iosAttributionScope,
      androidAttributionScope,
      configSnapshot: config as unknown as Record<string, unknown>,
      reason: "初始绑定双店推广目标",
      createdBy: actor.userId,
      requestId: params.requestId,
    })
    .returning({ id: promotionMasterLinkVersionTable.id });
  if (!version) throw new DomainError("INTERNAL", "主推广链接版本写入失败");

  await writeAudit(tx, {
    actor,
    objectType: "promotion_master_link",
    objectId: inserted.id,
    action: "promotion.master_link.create",
    requestId: params.requestId,
    metadata: { promotionCode, trackingId, slug, projectId, appId, activityId },
  });

  return { linkId: inserted.id, versionId: version.id, trackingId, newlyCreated: true };
}

/** 对外接口：为稿件创建或复用唯一主推广链接，并为所有已启用平台派生专属短链。 */
export async function ensureMasterLink(db: Db, actor: Actor, raw: unknown): Promise<MasterLinkView> {
  requireScope(actor, "content:write");
  const input = parseInput(ensureMasterLinkInput, raw);
  const linkId = await db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const [replayed] = await tx
      .select({ id: promotionMasterLinkTable.id })
      .from(promotionMasterLinkTable)
      .where(
        and(
          eq(promotionMasterLinkTable.requestId, input.requestId),
          eq(promotionMasterLinkTable.createdBy, actor.userId),
        ),
      )
      .limit(1);
    if (replayed) {
      return replayed.id;
    }

    const [content] = await tx
      .select({ ownerId: contentTable.ownerId, currentVersionId: contentTable.currentVersionId })
      .from(contentTable)
      .where(eq(contentTable.id, input.contentId));
    if (!content) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    assertOwned(actor, content.ownerId);
    if (!content.currentVersionId) {
      throw new DomainError("VALIDATION", "稿件还没有保存过，请先保存再创建推广主链接");
    }

    const config = await readAppConfig(tx);
    if (!config) {
      throw new DomainError("CONFLICT", "App 推广配置尚未初始化，请先由管理员完成配置");
    }
    if (
      !input.iosStoreUrl &&
      !input.androidStoreUrl &&
      !config.iosStoreUrl &&
      !config.androidStoreUrl &&
      (input.mode !== "landing" || !config.landingUrl)
    ) {
      throw new DomainError("CONFLICT", "尚未配置 App Store 或 Google Play 推广链接，无法生成主链接");
    }
    if (input.mode === "landing" && !config.landingUrl) {
      throw new DomainError("CONFLICT", "落地页模式要求先在受控后台配置已接入的落地页地址");
    }

    const ensured = await ensureMasterLinkInTx(tx, actor, {
      requestId: input.requestId,
      contentId: input.contentId,
      entryType: input.entryType,
      slug: input.slug,
      iosStoreUrl: input.iosStoreUrl,
      androidStoreUrl: input.androidStoreUrl,
      iosFallbackMode: input.iosFallbackMode,
      videoId: input.videoId,
      activityId: input.activityId,
      config,
    });

    // 同步当前稿件生效的推广入口绑定，使“生成/复用主链接”后确认发布能直接锁定主链接与版本
    const effectiveBindingConfig: Record<string, unknown> = {
      ...config,
      iosStoreUrl: input.iosStoreUrl ?? config.iosStoreUrl,
      androidStoreUrl: input.androidStoreUrl ?? config.androidStoreUrl,
      iosFallbackMode: input.iosFallbackMode ?? config.iosFallbackMode,
      promotionMode: input.mode,
    };
    const [activeBinding] = await tx
      .select({
        id: promotionBindingTable.id,
        entryType: promotionBindingTable.entryType,
        masterLinkId: promotionBindingTable.masterLinkId,
      })
      .from(promotionBindingTable)
      .where(
        and(eq(promotionBindingTable.contentId, input.contentId), eq(promotionBindingTable.active, true)),
      )
      .limit(1);

    if (
      activeBinding &&
      activeBinding.masterLinkId === ensured.linkId &&
      activeBinding.entryType === input.entryType
    ) {
      await tx
        .update(promotionBindingTable)
        .set({
          masterLinkVersionId: ensured.versionId,
          config: effectiveBindingConfig,
        })
        .where(eq(promotionBindingTable.id, activeBinding.id));
    } else {
      if (activeBinding) {
        await tx
          .update(promotionBindingTable)
          .set({ active: false })
          .where(eq(promotionBindingTable.id, activeBinding.id));
      }
      await tx.insert(promotionBindingTable).values({
        contentId: input.contentId,
        entryType: input.entryType,
        entryCode: ensured.trackingId,
        masterLinkId: ensured.linkId,
        masterLinkVersionId: ensured.versionId,
        config: effectiveBindingConfig,
        active: true,
        createdBy: actor.userId,
      });
    }

    return ensured.linkId;
  });

  return db.transaction((tx) => buildMasterLinkView(tx, linkId));
}

export async function getMasterLinkForContent(
  db: Db,
  actor: Actor,
  contentId: string,
): Promise<MasterLinkView | null> {
  requireScope(actor, "content:read");
  return db.transaction(async (tx) => {
    const [content] = await tx
      .select({ ownerId: contentTable.ownerId })
      .from(contentTable)
      .where(eq(contentTable.id, contentId));
    if (!content) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    assertOwned(actor, content.ownerId);

    const [binding] = await tx
      .select({ masterLinkId: promotionBindingTable.masterLinkId })
      .from(promotionBindingTable)
      .where(and(eq(promotionBindingTable.contentId, contentId), eq(promotionBindingTable.active, true)))
      .limit(1);
    const linkId =
      binding?.masterLinkId ??
      (
        await tx
          .select({ id: promotionMasterLinkTable.id })
          .from(promotionMasterLinkTable)
          .where(eq(promotionMasterLinkTable.contentId, contentId))
          .orderBy(desc(promotionMasterLinkTable.createdAt))
          .limit(1)
      )[0]?.id;
    if (!linkId) return null;
    return buildMasterLinkView(tx, linkId);
  });
}

/** 更新主链接双店目标/Apple 降级模式：新建配置版本，不覆盖历史或回填归因（PRD 3.5.5.1 #8/#9）。 */
export async function updateMasterLinkTargets(db: Db, actor: Actor, raw: unknown): Promise<MasterLinkView> {
  requireScope(actor, "content:write");
  const input = parseInput(updateMasterLinkTargetsInput, raw);
  const linkId = await db.transaction(async (tx) => {
    await lockOwner(tx, actor.userId);
    const [replayed] = await tx
      .select({ masterLinkId: promotionMasterLinkVersionTable.masterLinkId })
      .from(promotionMasterLinkVersionTable)
      .where(
        and(
          eq(promotionMasterLinkVersionTable.requestId, input.requestId),
          eq(promotionMasterLinkVersionTable.createdBy, actor.userId),
        ),
      )
      .limit(1);
    const config = await readAppConfig(tx);
    if (replayed) return replayed.masterLinkId;

    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(eq(promotionMasterLinkTable.id, input.masterLinkId))
      .limit(1);
    if (!link) throw new DomainError("NOT_FOUND", "主推广链接不存在或无权访问");
    if (link.contentId) {
      const [content] = await tx
        .select({ ownerId: contentTable.ownerId })
        .from(contentTable)
        .where(eq(contentTable.id, link.contentId));
      if (!content) throw new DomainError("NOT_FOUND", "主推广链接不存在或无权访问");
      assertOwned(actor, content.ownerId);
    }

    const hosts = allowedHostsFromConfig(config);
    if (input.iosStoreUrl) assertSafeStoreUrl(input.iosStoreUrl, hosts, "App Store 推广链接");
    if (input.androidStoreUrl) assertSafeStoreUrl(input.androidStoreUrl, hosts, "Google Play 推广链接");

    const nextVersionNo = link.activeVersionNo + 1;
    const iosAttributionScope: AttributionScope =
      input.iosFallbackMode === "plain_store_clicks_only"
        ? "plain_store_clicks_only"
        : input.iosAttributionScope;

    const [ver] = await tx
      .insert(promotionMasterLinkVersionTable)
      .values({
        masterLinkId: link.id,
        versionNo: nextVersionNo,
        iosStoreUrl: input.iosStoreUrl,
        androidStoreUrl: input.androidStoreUrl,
        iosFallbackMode: input.iosFallbackMode,
        iosAttributionScope,
        androidAttributionScope: input.androidAttributionScope,
        configSnapshot: (config ?? {}) as Record<string, unknown>,
        reason: input.reason,
        requestId: input.requestId,
        createdBy: actor.userId,
      })
      .returning({ id: promotionMasterLinkVersionTable.id });
    if (!ver) throw new DomainError("INTERNAL", "配置版本创建失败");

    await tx
      .update(promotionMasterLinkTable)
      .set({
        activeVersionNo: nextVersionNo,
        verificationStatus: "pending_test",
        testedDevices: [],
      })
      .where(eq(promotionMasterLinkTable.id, link.id));

    await tx
      .update(promotionBindingTable)
      .set({ masterLinkVersionId: ver.id })
      .where(and(eq(promotionBindingTable.masterLinkId, link.id), eq(promotionBindingTable.active, true)));

    // PRD 3.5.5.1 #9：主链接目标版本变化时，尚未开始执行的任务暂停待复核并标记需重新审批，已发布任务保留原配置快照不变
    if (link.contentId) {
      const pendingTasks = await tx
        .select({ id: publishTaskTable.id, status: publishTaskTable.status })
        .from(publishTaskTable)
        .where(
          and(
            eq(publishTaskTable.contentId, link.contentId),
            inArray(publishTaskTable.status, ["pending", "pending_manual"]),
          ),
        );
      for (const pt of pendingTasks) {
        await tx
          .update(publishTaskTable)
          .set({
            status: "paused",
            approvalStatus: "invalidated",
            pauseReason: `推广主链接配置已升级到 v${nextVersionNo}，请复核审批后恢复或重新确认`,
          })
          .where(eq(publishTaskTable.id, pt.id));
        await tx.insert(taskEventTable).values({
          taskId: pt.id,
          fromStatus: pt.status,
          toStatus: "paused",
          event: "pause",
          actorId: actor.userId,
          actorVia: actor.via,
          reason: `推广主链接配置升级到 v${nextVersionNo}`,
          requestId: input.requestId,
        });
      }
    }

    await writeAudit(tx, {
      actor,
      objectType: "promotion_master_link",
      objectId: link.id,
      action: "promotion.master_link.version_update",
      requestId: input.requestId,
      metadata: {
        versionNo: nextVersionNo,
        iosFallbackMode: input.iosFallbackMode,
        reason: input.reason,
      },
    });
    return link.id;
  });

  return db.transaction((tx) => buildMasterLinkView(tx, linkId));
}

/** 配置内容 × 平台独立官方活动目标（PRD 3.5.5.1 #5）。 */
export async function upsertChannelTarget(db: Db, actor: Actor, raw: unknown): Promise<MasterLinkView> {
  requireScope(actor, "content:write");
  const input = parseInput(upsertChannelTargetInput, raw);
  const linkId = await db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(eq(promotionMasterLinkTable.id, input.masterLinkId))
      .limit(1);
    if (!link) throw new DomainError("NOT_FOUND", "主推广链接不存在或无权访问");
    if (link.contentId) {
      const [content] = await tx
        .select({ ownerId: contentTable.ownerId })
        .from(contentTable)
        .where(eq(contentTable.id, link.contentId));
      if (!content) throw new DomainError("NOT_FOUND", "主推广链接不存在或无权访问");
      assertOwned(actor, content.ownerId);
    }

    const [platform] = await tx
      .select()
      .from(promotionPlatformTable)
      .where(eq(promotionPlatformTable.sourceCode, input.sourceCode))
      .limit(1);
    if (!platform) throw new DomainError("VALIDATION", `未知的渠道标识 ${input.sourceCode}`);

    const config = await readAppConfig(tx);
    const hosts = allowedHostsFromConfig(config);
    if (input.iosUrl) assertSafeStoreUrl(input.iosUrl, hosts, "渠道 iOS 官方活动链接");
    if (input.androidUrl) assertSafeStoreUrl(input.androidUrl, hosts, "渠道 Android 官方活动链接");

    await tx
      .insert(promotionChannelTargetTable)
      .values({
        masterLinkId: link.id,
        sourceCode: input.sourceCode,
        iosUrl: input.iosUrl,
        androidUrl: input.androidUrl,
        iosCampaignToken: input.iosCampaignToken ?? null,
        androidUtmSource: input.androidUtmSource ?? null,
        androidUtmCampaign: input.androidUtmCampaign ?? null,
        verified: input.verified,
        requestId: input.requestId,
        updatedBy: actor.userId,
      })
      .onConflictDoUpdate({
        target: [promotionChannelTargetTable.masterLinkId, promotionChannelTargetTable.sourceCode],
        set: {
          iosUrl: input.iosUrl,
          androidUrl: input.androidUrl,
          iosCampaignToken: input.iosCampaignToken ?? null,
          androidUtmSource: input.androidUtmSource ?? null,
          androidUtmCampaign: input.androidUtmCampaign ?? null,
          verified: input.verified,
          updatedBy: actor.userId,
          updatedAt: new Date(),
        },
      });

    await writeAudit(tx, {
      actor,
      objectType: "promotion_channel_target",
      objectId: link.id,
      action: "promotion.channel_target.upsert",
      requestId: input.requestId,
      metadata: { sourceCode: input.sourceCode, verified: input.verified },
    });
    return link.id;
  });

  return db.transaction((tx) => buildMasterLinkView(tx, linkId));
}

/** 登记发前双端试跳核验结论（PRD 3.5.5.1 #7）。 */
export async function verifyMasterLink(db: Db, actor: Actor, raw: unknown): Promise<MasterLinkView> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(verifyMasterLinkInput, raw);
  const linkId = await db.transaction(async (tx) => {
    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(eq(promotionMasterLinkTable.id, input.masterLinkId))
      .limit(1);
    if (!link) throw new DomainError("NOT_FOUND", "主推广链接不存在或无权访问");
    if (link.contentId) {
      const [content] = await tx
        .select({ ownerId: contentTable.ownerId })
        .from(contentTable)
        .where(eq(contentTable.id, link.contentId));
      if (!content) throw new DomainError("NOT_FOUND", "主推广链接不存在或无权访问");
      assertOwned(actor, content.ownerId);
    }
    await tx
      .update(promotionMasterLinkTable)
      .set({
        verificationStatus: "verified",
        verifiedAt: new Date(),
        verifiedBy: actor.userId,
        verificationNote: input.note,
        testedDevices: input.testedDevices,
      })
      .where(eq(promotionMasterLinkTable.id, link.id));

    await writeAudit(tx, {
      actor,
      objectType: "promotion_master_link",
      objectId: link.id,
      action: "promotion.master_link.verify",
      requestId: input.requestId,
      metadata: { testedDevices: input.testedDevices, note: input.note },
    });
    return link.id;
  });
  return db.transaction((tx) => buildMasterLinkView(tx, linkId));
}

async function resolveChannelAndPublishInstance(
  tx: Tx,
  masterLinkId: string,
  contentId: string | null,
  rawSrc: string | null,
  rawPub: string | null,
): Promise<{
  sourceCode: string | null;
  rawSourceParam: string | null;
  sourceDetectionMethod: "src_param" | "unrecognized_missing" | "unrecognized_invalid";
  publishInstanceId: string | null;
}> {
  const normalizedSrc = rawSrc?.trim().toLowerCase() || null;
  let sourceCode: string | null = null;
  let sourceDetectionMethod: "src_param" | "unrecognized_missing" | "unrecognized_invalid" =
    "unrecognized_missing";

  if (normalizedSrc) {
    // 历史已停用平台也要能识别（PRD 3.5.5.1 #3）
    const [platform] = await tx
      .select({ sourceCode: promotionPlatformTable.sourceCode })
      .from(promotionPlatformTable)
      .where(eq(promotionPlatformTable.sourceCode, normalizedSrc))
      .limit(1);
    if (platform) {
      sourceCode = platform.sourceCode;
      sourceDetectionMethod = "src_param";
    } else {
      sourceDetectionMethod = "unrecognized_invalid";
    }
  }

  let publishInstanceId: string | null = null;
  const pubTrimmed = rawPub?.trim();
  if (pubTrimmed && contentId) {
    const tasks = await tx
      .select({ id: publishTaskTable.id, serial: publishTaskTable.serial })
      .from(publishTaskTable)
      .where(eq(publishTaskTable.contentId, contentId));
    const matched = tasks.find((t) => t.id === pubTrimmed || formatCode("PUB", t.serial) === pubTrimmed);
    if (matched) publishInstanceId = matched.id;
  }

  void masterLinkId;
  return {
    sourceCode,
    rawSourceParam: normalizedSrc,
    sourceDetectionMethod,
    publishInstanceId,
  };
}

/**
 * 自研第一方智能推广链接路由（/r/[slug]）：按渠道尾缀与访客设备分流至双店或首方双店选择页。
 * 先选定安全目标，再记访问事件——统计写入失败绝不阻断合法跳转（PRD 3.5.5.2）。
 */
export async function resolveSmartRedirect(
  db: Db,
  input: {
    slug: string;
    src?: string | null;
    pub?: string | null;
    test?: boolean;
    userAgent?: string | null;
    referer?: string | null;
    webOrigin: string;
  },
): Promise<{
  location: string;
  os: DeviceOs;
  targetStore: "ios" | "android" | "dual_store_page";
  sourceCode: string | null;
  counted: boolean;
}> {
  const slugLower = input.slug.trim().toLowerCase();
  const resolved = await db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(
        or(
          eq(promotionMasterLinkTable.slug, slugLower),
          eq(promotionMasterLinkTable.trackingId, input.slug.trim()),
        ),
      )
      .limit(1);
    if (!link) throw new DomainError("NOT_FOUND", "推广短链不存在");

    const [version] = await tx
      .select()
      .from(promotionMasterLinkVersionTable)
      .where(
        and(
          eq(promotionMasterLinkVersionTable.masterLinkId, link.id),
          eq(promotionMasterLinkVersionTable.versionNo, link.activeVersionNo),
        ),
      )
      .limit(1);
    if (!version) throw new DomainError("INTERNAL", "推广链接缺少有效配置版本");

    const config = await readAppConfig(tx);
    const allowedHosts = allowedHostsFromConfig(config);
    const channelInfo = await resolveChannelAndPublishInstance(
      tx,
      link.id,
      link.contentId,
      input.src ?? null,
      input.pub ?? null,
    );
    const [channelTarget] = channelInfo.sourceCode
      ? await tx
          .select()
          .from(promotionChannelTargetTable)
          .where(
            and(
              eq(promotionChannelTargetTable.masterLinkId, link.id),
              eq(promotionChannelTargetTable.sourceCode, channelInfo.sourceCode),
              eq(promotionChannelTargetTable.verified, true),
            ),
          )
          .limit(1)
      : [undefined];

    return { link, version, allowedHosts, channelInfo, channelTarget };
  });

  const os = detectOsFromUserAgent(input.userAgent);
  const botReason = detectBotReason(input.userAgent);
  const testFlag = input.test === true;
  const referrerHost = extractRefererHost(input.referer);

  let targetStore: "ios" | "android" | "dual_store_page" = "dual_store_page";
  let location = "";

  if (os === "ios") {
    const candidate = resolved.channelTarget?.iosUrl ?? resolved.version.iosStoreUrl;
    if (isSafeStoreUrl(candidate, resolved.allowedHosts)) {
      targetStore = "ios";
      location = candidate;
    }
  } else if (os === "android") {
    const candidate = resolved.channelTarget?.androidUrl ?? resolved.version.androidStoreUrl;
    if (isSafeStoreUrl(candidate, resolved.allowedHosts)) {
      targetStore = "android";
      location = candidate;
    }
  }

  if (!location) {
    targetStore = "dual_store_page";
    const fallback = new URL(`/promo/${encodeURIComponent(resolved.link.trackingId)}`, input.webOrigin);
    if (resolved.channelInfo.sourceCode) fallback.searchParams.set("src", resolved.channelInfo.sourceCode);
    if (resolved.channelInfo.publishInstanceId) {
      fallback.searchParams.set("pub", resolved.channelInfo.publishInstanceId);
    }
    if (testFlag) fallback.searchParams.set("test", "1");
    fallback.searchParams.set("os", os);
    location = fallback.toString();
  }

  const counted = !testFlag && botReason === null;
  const excludeReason = testFlag ? "发前测试流量" : botReason;
  const occurredAt = new Date();

  // 事件入库与跳转解耦：记账异常不阻断用户跳转商店（PRD 3.5.5.2）。
  try {
    const [inserted] = await db
      .insert(promotionEventTable)
      .values({
        entryCode: resolved.link.trackingId,
        masterLinkId: resolved.link.id,
        publishInstanceId: resolved.channelInfo.publishInstanceId,
        kind: "smart_visit",
        platform: targetStore === "ios" || targetStore === "android" ? targetStore : null,
        actionKey: randomUUID(),
        sessionKey: null,
        sourceCode: resolved.channelInfo.sourceCode,
        rawSourceParam: resolved.channelInfo.rawSourceParam,
        pubParam: input.pub?.trim() || null,
        sourceDetectionMethod: resolved.channelInfo.sourceDetectionMethod,
        referrerHost,
        os,
        targetStore,
        redirectStatus: 302,
        testFlag,
        configVersion: resolved.version.versionNo,
        collectorSource: "first_party",
        counted,
        excludeReason,
        occurredAt,
      })
      .returning({ id: promotionEventTable.id });

    if (targetStore === "dual_store_page" && inserted?.id) {
      const withVid = new URL(location);
      withVid.searchParams.set("vid", inserted.id);
      location = withVid.toString();
    }

    if (counted) {
      await upsertSyncState(db, "first_party_links", {
        displayName: "自研智能推广链接服务 (/r)",
        mode: "auto",
        status: "verified",
        lastSuccessAt: occurredAt,
        latestBusinessDate: businessDayWindow(occurredAt).day,
        errorMessage: null,
        coverageNote: "第一方有效访问事件主源",
      });
    }
  } catch {
    // 跳转优先于采集失败；记录异常不阻断重定向
  }

  return {
    location,
    os,
    targetStore,
    sourceCode: resolved.channelInfo.sourceCode,
    counted,
  };
}

/**
 * 双店选择页（/promo/[trackingId]）上的用户手动选店跳转（PRD 3.5.5.2 #6 & 4.5.3）：
 * 保留原始访问设备 OS（other / unknown），仅更新或补充实际目标端跳转，绝不重复累计有效推广访问次数。
 */
export async function resolveDualStoreChoice(
  db: Db,
  raw: unknown,
  meta: { userAgent?: string | null; referer?: string | null } = {},
): Promise<{ location: string; targetStore: "ios" | "android" }> {
  const input = parseInput(dualStoreChoiceInput, raw);
  const resolved = await db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const config = await readAppConfig(tx);
    const allowedHosts = allowedHostsFromConfig(config);
    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(
        or(
          eq(promotionMasterLinkTable.trackingId, input.code),
          eq(promotionMasterLinkTable.slug, input.code.toLowerCase()),
        ),
      )
      .limit(1);
    if (!link) throw new DomainError("NOT_FOUND", "推广链接不存在");

    const [version] = await tx
      .select()
      .from(promotionMasterLinkVersionTable)
      .where(
        and(
          eq(promotionMasterLinkVersionTable.masterLinkId, link.id),
          eq(promotionMasterLinkVersionTable.versionNo, link.activeVersionNo),
        ),
      )
      .limit(1);
    if (!version) throw new DomainError("INTERNAL", "推广链接缺少有效配置版本");

    const channelInfo = await resolveChannelAndPublishInstance(
      tx,
      link.id,
      link.contentId,
      input.src ?? null,
      input.pub ?? null,
    );
    const [channelTarget] = channelInfo.sourceCode
      ? await tx
          .select()
          .from(promotionChannelTargetTable)
          .where(
            and(
              eq(promotionChannelTargetTable.masterLinkId, link.id),
              eq(promotionChannelTargetTable.sourceCode, channelInfo.sourceCode),
              eq(promotionChannelTargetTable.verified, true),
            ),
          )
          .limit(1)
      : [undefined];

    const candidate =
      input.targetStore === "ios"
        ? (channelTarget?.iosUrl ?? version.iosStoreUrl)
        : (channelTarget?.androidUrl ?? version.androidStoreUrl);
    if (!isSafeStoreUrl(candidate, allowedHosts)) {
      throw new DomainError(
        "CONFLICT",
        `${input.targetStore === "ios" ? "App Store" : "Google Play"} 官方推广链接尚未配置或未通过域名白名单校验`,
      );
    }
    return { link, version, channelInfo, candidate };
  });

  try {
    let updatedExisting = false;
    if (input.visitEventId) {
      const updated = await db
        .update(promotionEventTable)
        .set({
          targetStore: input.targetStore,
          platform: input.targetStore,
        })
        .where(
          and(
            eq(promotionEventTable.id, input.visitEventId),
            eq(promotionEventTable.entryCode, resolved.link.trackingId),
            eq(promotionEventTable.kind, "smart_visit"),
          ),
        )
        .returning({ id: promotionEventTable.id });
      updatedExisting = updated.length > 0;
    }

    if (!updatedExisting) {
      const os = detectOsFromUserAgent(meta.userAgent);
      const botReason = detectBotReason(meta.userAgent);
      const counted = !input.test && botReason === null;
      await db.insert(promotionEventTable).values({
        entryCode: resolved.link.trackingId,
        masterLinkId: resolved.link.id,
        publishInstanceId: resolved.channelInfo.publishInstanceId,
        kind: "store_click",
        platform: input.targetStore,
        actionKey: randomUUID(),
        sessionKey: null,
        sourceCode: resolved.channelInfo.sourceCode,
        rawSourceParam: resolved.channelInfo.rawSourceParam,
        pubParam: input.pub?.trim() || null,
        sourceDetectionMethod: resolved.channelInfo.sourceDetectionMethod,
        referrerHost: extractRefererHost(meta.referer),
        os,
        targetStore: input.targetStore,
        redirectStatus: 302,
        testFlag: input.test,
        configVersion: resolved.version.versionNo,
        collectorSource: "dual_store_choice",
        counted,
        excludeReason: input.test ? "发前测试流量" : botReason,
        occurredAt: new Date(),
      });
    }
  } catch {
    // 选店记账异常不阻断用户前往官方商店
  }

  return {
    location: resolved.candidate,
    targetStore: input.targetStore,
  };
}

/** 公开双店选择页的数据加载（不暴露内部敏感信息）。 */
export async function getDualStoreFallbackPageData(
  db: Db,
  code: string,
  src?: string | null,
): Promise<{
  trackingId: string;
  slug: string;
  appName: string;
  campaignCode: string;
  iosStoreUrl: string | null;
  androidStoreUrl: string | null;
} | null> {
  return db.transaction(async (tx) => {
    const config = await readAppConfig(tx);
    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(
        or(
          eq(promotionMasterLinkTable.trackingId, code),
          eq(promotionMasterLinkTable.slug, code.toLowerCase()),
        ),
      )
      .limit(1);
    if (!link) return null;
    const [version] = await tx
      .select()
      .from(promotionMasterLinkVersionTable)
      .where(
        and(
          eq(promotionMasterLinkVersionTable.masterLinkId, link.id),
          eq(promotionMasterLinkVersionTable.versionNo, link.activeVersionNo),
        ),
      )
      .limit(1);
    const normalizedSrc = src?.trim().toLowerCase() || null;
    const [channelTarget] = normalizedSrc
      ? await tx
          .select()
          .from(promotionChannelTargetTable)
          .where(
            and(
              eq(promotionChannelTargetTable.masterLinkId, link.id),
              eq(promotionChannelTargetTable.sourceCode, normalizedSrc),
              eq(promotionChannelTargetTable.verified, true),
            ),
          )
          .limit(1)
      : [undefined];
    const hosts = allowedHostsFromConfig(config);
    const iosCandidate = channelTarget?.iosUrl ?? version?.iosStoreUrl ?? null;
    const androidCandidate = channelTarget?.androidUrl ?? version?.androidStoreUrl ?? null;
    return {
      trackingId: link.trackingId,
      slug: link.slug,
      appName: config?.appName ?? link.appId,
      campaignCode: link.activityId,
      iosStoreUrl: isSafeStoreUrl(iosCandidate, hosts) ? iosCandidate : null,
      androidStoreUrl: isSafeStoreUrl(androidCandidate, hosts) ? androidCandidate : null,
    };
  });
}

async function upsertSyncState(
  db: Db,
  connectorKey: string,
  patch: {
    displayName: string;
    mode: "auto" | "csv" | "manual";
    status: "verified" | "pending_auth" | "not_connected" | "partial" | "failed";
    lastSuccessAt?: Date | null;
    latestBusinessDate?: string | null;
    cursor?: string | null;
    errorMessage?: string | null;
    coverageNote?: string;
  },
): Promise<void> {
  await db
    .insert(promotionSyncStateTable)
    .values({
      connectorKey,
      displayName: patch.displayName,
      mode: patch.mode,
      status: patch.status,
      lastSuccessAt: patch.lastSuccessAt ?? null,
      latestBusinessDate: patch.latestBusinessDate ?? null,
      cursor: patch.cursor ?? null,
      errorMessage: patch.errorMessage ?? null,
      coverageNote: patch.coverageNote ?? "",
    })
    .onConflictDoUpdate({
      target: promotionSyncStateTable.connectorKey,
      set: {
        displayName: patch.displayName,
        mode: patch.mode,
        status: patch.status,
        ...(patch.lastSuccessAt !== undefined ? { lastSuccessAt: patch.lastSuccessAt } : {}),
        ...(patch.latestBusinessDate !== undefined ? { latestBusinessDate: patch.latestBusinessDate } : {}),
        ...(patch.cursor !== undefined ? { cursor: patch.cursor } : {}),
        errorMessage: patch.errorMessage ?? null,
        ...(patch.coverageNote !== undefined ? { coverageNote: patch.coverageNote } : {}),
      },
    });
}

/** 推广映射对照表（PRD 3.5.5.1 可查询、可导出）。按当前操作者隔离本人内容（admin/汇总授权例外）。 */
export async function listPromotionMappings(db: Db, actor: Actor): Promise<PromotionMappingRow[]> {
  requireScope(actor, "publish:confirm");
  return db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const appConfig = await readAppConfig(tx);
    const links = await tx
      .select()
      .from(promotionMasterLinkTable)
      .orderBy(desc(promotionMasterLinkTable.createdAt));
    if (links.length === 0) return [];

    const platforms = await tx
      .select()
      .from(promotionPlatformTable)
      .orderBy(asc(promotionPlatformTable.sortOrder), asc(promotionPlatformTable.createdAt));
    const linkIds = links.map((l) => l.id);
    const versions = await tx
      .select()
      .from(promotionMasterLinkVersionTable)
      .where(inArray(promotionMasterLinkVersionTable.masterLinkId, linkIds));
    const channelTargets = await tx
      .select()
      .from(promotionChannelTargetTable)
      .where(inArray(promotionChannelTargetTable.masterLinkId, linkIds));
    const contentIds = links.map((l) => l.contentId).filter((id): id is string => id !== null);
    const tasks =
      contentIds.length > 0
        ? await tx
            .select({
              id: publishTaskTable.id,
              serial: publishTaskTable.serial,
              contentId: publishTaskTable.contentId,
              status: publishTaskTable.status,
              platform: channelAccountTable.platform,
            })
            .from(publishTaskTable)
            .innerJoin(channelAccountTable, eq(channelAccountTable.id, publishTaskTable.accountId))
            .where(inArray(publishTaskTable.contentId, contentIds))
        : [];
    const taskIds = tasks.map((t) => t.id);
    const receipts =
      taskIds.length > 0
        ? await tx
            .select({
              taskId: receiptTable.taskId,
              postUrl: receiptTable.postUrl,
              actualAt: receiptTable.actualAt,
            })
            .from(receiptTable)
            .where(and(inArray(receiptTable.taskId, taskIds), eq(receiptTable.status, "valid")))
        : [];
    const receiptByTask = new Map(receipts.map((r) => [r.taskId, r]));
    const contents =
      contentIds.length > 0
        ? await tx
            .select({ id: contentTable.id, ownerId: contentTable.ownerId })
            .from(contentTable)
            .where(inArray(contentTable.id, contentIds))
        : [];
    const ownerByContent = new Map(contents.map((c) => [c.id, c.ownerId]));

    const rows: PromotionMappingRow[] = [];
    for (const link of links) {
      if (
        actor.userId !== "system" &&
        !actor.scopes.includes("admin") &&
        link.contentId &&
        ownerByContent.get(link.contentId) !== actor.userId
      ) {
        continue;
      }
      const ver = versions.find((v) => v.masterLinkId === link.id && v.versionNo === link.activeVersionNo);
      const masterUrl = resolveMasterUrl(link, appConfig);
      const linkTargets = channelTargets.filter((t) => t.masterLinkId === link.id);
      for (const p of platforms) {
        const ct = linkTargets.find((t) => t.sourceCode === p.sourceCode);
        const derived = new URL(masterUrl);
        derived.searchParams.set("src", p.sourceCode);
        const linkTasks = tasks
          .filter((t) => t.contentId === link.contentId && t.platform.toLowerCase() === p.sourceCode)
          .map((t) => {
            const rec = receiptByTask.get(t.id);
            return {
              taskId: t.id,
              taskCode: formatCode("PUB", t.serial),
              status: t.status,
              postUrl: rec?.postUrl ?? null,
              actualAt: rec?.actualAt ?? null,
            };
          });
        rows.push({
          promotionId: link.id,
          promotionCode: link.promotionCode,
          trackingId: link.trackingId,
          masterLinkId: link.id,
          slug: link.slug,
          masterUrl,
          projectId: link.projectId,
          appId: link.appId,
          activityId: link.activityId,
          contentId: link.contentId,
          videoId: link.videoId,
          activeVersionNo: link.activeVersionNo,
          iosStoreUrl: ver?.iosStoreUrl ?? null,
          androidStoreUrl: ver?.androidStoreUrl ?? null,
          iosFallbackMode:
            ver?.iosFallbackMode === "plain_store_clicks_only" ? "plain_store_clicks_only" : "campaign",
          iosAttributionScope: (ver?.iosAttributionScope as AttributionScope) ?? "content",
          androidAttributionScope: ver?.androidAttributionScope ?? "content",
          verificationStatus: link.verificationStatus,
          platformSourceCode: p.sourceCode,
          platformDisplayName: p.displayName,
          platformEnabled: p.enabled,
          derivedUrl: derived.toString(),
          channelIosUrl: ct?.iosUrl ?? null,
          channelAndroidUrl: ct?.androidUrl ?? null,
          channelTargetVerified: ct?.verified ?? false,
          publishInstances: linkTasks,
        });
      }
    }
    return rows;
  });
}

export function serializeMappingsCsv(rows: readonly PromotionMappingRow[]): string {
  const header = [
    "promotion_code",
    "tracking_id",
    "slug",
    "master_url",
    "project_id",
    "app_id",
    "activity_id",
    "content_id",
    "video_id",
    "version",
    "platform_source_code",
    "platform_name",
    "platform_enabled",
    "derived_url",
    "ios_store_url",
    "android_store_url",
    "ios_fallback_mode",
    "ios_attribution_scope",
    "android_attribution_scope",
    "channel_ios_url",
    "channel_android_url",
    "channel_target_verified",
    "verification_status",
  ];
  const esc = (val: unknown) => {
    const str = val === null || val === undefined ? "" : String(val);
    return /[",\n\r]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
  };
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.promotionCode,
        r.trackingId,
        r.slug,
        r.masterUrl,
        r.projectId,
        r.appId,
        r.activityId,
        r.contentId,
        r.videoId,
        r.activeVersionNo,
        r.platformSourceCode,
        r.platformDisplayName,
        r.platformEnabled,
        r.derivedUrl,
        r.iosStoreUrl,
        r.androidStoreUrl,
        r.iosFallbackMode,
        r.iosAttributionScope,
        r.androidAttributionScope,
        r.channelIosUrl,
        r.channelAndroidUrl,
        r.channelTargetVerified,
        r.verificationStatus,
      ]
        .map(esc)
        .join(","),
    );
  }
  return lines.join("\n");
}
