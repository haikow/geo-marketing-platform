// 主推广链接、全平台字典、渠道级官方目标、发前试跳核验、/r 智能分流与 Shlink 访问同步（PRD 3.5.5）。

import { randomUUID } from "node:crypto";
import { authConfig } from "@geo-platform/config";
import {
  appSettingTable,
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
  type Tx,
} from "@geo-platform/db";
import {
  type AppPromotionConfig,
  type AttributionScope,
  appPromotionConfigInput,
  businessDayWindow,
  createPromotionPlatformInput,
  DEFAULT_ALLOWED_STORE_HOSTS,
  DomainError,
  ensureMasterLinkInput,
  formatCode,
  type IosFallbackMode,
  syncShlinkVisitsInput,
  updateMasterLinkTargetsInput,
  updatePromotionPlatformInput,
  upsertChannelTargetInput,
  verifyMasterLinkInput,
} from "@geo-platform/shared";
import { and, asc, desc, eq, inArray, lte, or } from "drizzle-orm";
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
import {
  resolvePublicShortLinkBase,
  type ShlinkRedirectRuleInput,
  type ShlinkResolvedConfig,
  type ShortLinkProvider,
} from "./shlink.ts";
import { resolveShlinkConfig } from "./shlink-settings.ts";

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
  shlinkShortCode: string | null;
  shlinkShortUrl: string | null;
  shlinkSyncedAt: Date | null;
  shlinkSyncError: string | null;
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

export interface ShlinkSyncResult {
  status: "verified" | "not_connected" | "failed";
  linksProcessed: number;
  syncedVisits: number;
  skippedDuplicates: number;
  botFiltered: number;
  message: string;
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
  shlinkShortCode: string | null;
  shlinkShortUrl: string | null;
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

/** 构造同步到 Shlink 的动态重定向规则：渠道+设备优先，其次默认 iOS/Android 设备分流。 */
export function buildShlinkRedirectRules(
  version: { iosStoreUrl: string | null; androidStoreUrl: string | null },
  channelTargets: readonly ChannelTargetView[],
  allowedHosts: readonly string[],
): ShlinkRedirectRuleInput[] {
  const rules: ShlinkRedirectRuleInput[] = [];
  for (const ch of channelTargets) {
    if (!ch.verified) continue;
    if (isSafeStoreUrl(ch.iosUrl, allowedHosts)) {
      rules.push({
        longUrl: ch.iosUrl,
        conditions: [
          { type: "query-param", matchKey: "src", matchValue: ch.sourceCode },
          { type: "device", matchValue: "ios", matchKey: null },
        ],
      });
    }
    if (isSafeStoreUrl(ch.androidUrl, allowedHosts)) {
      rules.push({
        longUrl: ch.androidUrl,
        conditions: [
          { type: "query-param", matchKey: "src", matchValue: ch.sourceCode },
          { type: "device", matchValue: "android", matchKey: null },
        ],
      });
    }
  }
  if (isSafeStoreUrl(version.iosStoreUrl, allowedHosts)) {
    rules.push({
      longUrl: version.iosStoreUrl,
      conditions: [{ type: "device", matchValue: "ios", matchKey: null }],
    });
  }
  if (isSafeStoreUrl(version.androidStoreUrl, allowedHosts)) {
    rules.push({
      longUrl: version.androidStoreUrl,
      conditions: [{ type: "device", matchValue: "android", matchKey: null }],
    });
  }
  return rules;
}

/** 把主链接及动态设备/渠道分流规则推送到 Shlink（失败只记录状态，不阻断本地保存与直跳兜底）。 */
async function pushMasterLinkToShlink(
  db: Db,
  provider: ShortLinkProvider,
  masterLinkId: string,
  allowedHosts: readonly string[],
): Promise<void> {
  const loaded = await db.transaction(async (tx) => {
    const shlinkCfg = await resolveShlinkConfig(tx);
    const [link] = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(eq(promotionMasterLinkTable.id, masterLinkId))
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
    const targets = await tx
      .select()
      .from(promotionChannelTargetTable)
      .where(eq(promotionChannelTargetTable.masterLinkId, link.id));
    return { shlinkCfg, link, version: version ?? null, targets };
  });
  if (!loaded || !loaded.version) return;

  const { shlinkCfg, link, version, targets } = loaded;
  if (!shlinkCfg.baseUrl || !shlinkCfg.apiKey) return;

  const dualStoreUrl = `${webOriginFallback()}/promo/${encodeURIComponent(link.trackingId)}`;
  try {
    const short = await provider.ensureShortLink(shlinkCfg, {
      slug: link.slug,
      longUrl: dualStoreUrl,
      title: `${link.appId} · ${link.activityId} · ${link.trackingId}`,
      tags: ["geo-platform", link.projectId, link.activityId, link.trackingId],
    });
    const rules = buildShlinkRedirectRules(
      { iosStoreUrl: version.iosStoreUrl, androidStoreUrl: version.androidStoreUrl },
      targets.map((t) => ({
        id: t.id,
        sourceCode: t.sourceCode,
        iosUrl: t.iosUrl,
        androidUrl: t.androidUrl,
        iosCampaignToken: t.iosCampaignToken,
        androidUtmSource: t.androidUtmSource,
        androidUtmCampaign: t.androidUtmCampaign,
        verified: t.verified,
        updatedAt: t.updatedAt,
      })),
      allowedHosts,
    );
    await provider.syncRedirectRules(shlinkCfg, {
      shortCode: short.shortCode,
      domain: short.domain,
      rules,
    });
    await db
      .update(promotionMasterLinkTable)
      .set({
        shlinkShortCode: short.shortCode,
        shlinkDomain: short.domain,
        shlinkShortUrl: short.shortUrl,
        shlinkSyncedAt: new Date(),
        shlinkSyncError: null,
      })
      .where(eq(promotionMasterLinkTable.id, link.id));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await db
      .update(promotionMasterLinkTable)
      .set({ shlinkSyncError: msg })
      .where(eq(promotionMasterLinkTable.id, link.id));
  }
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

export async function buildMasterLinkView(
  tx: Tx,
  linkId: string,
  shlinkCfg?: ShlinkResolvedConfig,
): Promise<MasterLinkView> {
  await ensureBuiltinPlatforms(tx);
  const cfg = shlinkCfg ?? (await resolveShlinkConfig(tx));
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

  const [targets, platforms] = await Promise.all([
    tx
      .select()
      .from(promotionChannelTargetTable)
      .where(eq(promotionChannelTargetTable.masterLinkId, link.id))
      .orderBy(asc(promotionChannelTargetTable.sourceCode)),
    tx
      .select()
      .from(promotionPlatformTable)
      .where(eq(promotionPlatformTable.enabled, true))
      .orderBy(asc(promotionPlatformTable.sortOrder), asc(promotionPlatformTable.createdAt)),
  ]);

  const publicBase = resolvePublicShortLinkBase(cfg);
  const masterUrl =
    link.shlinkShortUrl ??
    (publicBase ? `${publicBase}/${link.slug}` : `${webOriginFallback()}/r/${link.slug}`);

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
    shlinkShortCode: link.shlinkShortCode,
    shlinkShortUrl: link.shlinkShortUrl,
    shlinkSyncedAt: link.shlinkSyncedAt,
    shlinkSyncError: link.shlinkSyncError,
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
        (version.androidAttributionScope as Exclude<AttributionScope, "plain_store_clicks_only">) || "content",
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
      contentId: params.contentId,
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

/** 对外接口：为稿件创建或复用唯一主链接，并推送到 Shlink。 */
export async function ensureMasterLink(
  db: Db,
  provider: ShortLinkProvider,
  actor: Actor,
  raw: unknown,
): Promise<MasterLinkView> {
  requireScope(actor, "content:write");
  const input = parseInput(ensureMasterLinkInput, raw);
  const result = await db.transaction(async (tx) => {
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
      const cfg = await readAppConfig(tx);
      return { linkId: replayed.id, config: cfg };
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
      !config.landingUrl
    ) {
      throw new DomainError("CONFLICT", "尚未配置 App Store 或 Google Play 推广链接，无法生成主链接");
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
    return { linkId: ensured.linkId, config };
  });

  await pushMasterLinkToShlink(db, provider, result.linkId, allowedHostsFromConfig(result.config));
  return db.transaction((tx) => buildMasterLinkView(tx, result.linkId));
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

/** 更新主链接双店目标/Apple 降级模式：新建配置版本并同步到 Shlink，不覆盖历史或回填归因（PRD 3.5.5.1 #8/#9）。 */
export async function updateMasterLinkTargets(
  db: Db,
  provider: ShortLinkProvider,
  actor: Actor,
  raw: unknown,
): Promise<MasterLinkView> {
  requireScope(actor, "content:write");
  const input = parseInput(updateMasterLinkTargetsInput, raw);
  const { linkId, config } = await db.transaction(async (tx) => {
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
    if (replayed) return { linkId: replayed.masterLinkId, config };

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
      .set({ activeVersionNo: nextVersionNo })
      .where(eq(promotionMasterLinkTable.id, link.id));

    await tx
      .update(promotionBindingTable)
      .set({ masterLinkVersionId: ver.id })
      .where(and(eq(promotionBindingTable.masterLinkId, link.id), eq(promotionBindingTable.active, true)));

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
    return { linkId: link.id, config };
  });

  await pushMasterLinkToShlink(db, provider, linkId, allowedHostsFromConfig(config));
  return db.transaction((tx) => buildMasterLinkView(tx, linkId));
}

/** 配置内容 × 平台独立官方活动目标并刷新 Shlink 动态规则（PRD 3.5.5.1 #5）。 */
export async function upsertChannelTarget(
  db: Db,
  provider: ShortLinkProvider,
  actor: Actor,
  raw: unknown,
): Promise<MasterLinkView> {
  requireScope(actor, "content:write");
  const input = parseInput(upsertChannelTargetInput, raw);
  const { linkId, config } = await db.transaction(async (tx) => {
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
    return { linkId: link.id, config };
  });

  await pushMasterLinkToShlink(db, provider, linkId, allowedHostsFromConfig(config));
  return db.transaction((tx) => buildMasterLinkView(tx, linkId));
}

/** 登记发前双端试跳核验结论（PRD 3.5.5.1 #7）。 */
export async function verifyMasterLink(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<MasterLinkView> {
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
 * 第一方智能推广链接路由（/r/[slug]）：支持直跳或 Shlink 回源兜底。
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
  const botReason = detectBotReason(input.userAgent, false);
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
    if (resolved.channelInfo.publishInstanceId) fallback.searchParams.set("pub", resolved.channelInfo.publishInstanceId);
    if (testFlag) fallback.searchParams.set("test", "1");
    fallback.searchParams.set("os", os);
    location = fallback.toString();
  }

  const counted = !testFlag && botReason === null;
  const excludeReason = testFlag ? "发前测试流量" : botReason;

  // 事件入库与跳转解耦：记账异常不阻断用户跳转商店（PRD 3.5.5.2）。
  try {
    await db.insert(promotionEventTable).values({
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
      occurredAt: new Date(),
    });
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

/** 公开双店选择页的数据加载（不暴露内部敏感信息）。 */
export async function getDualStoreFallbackPageData(
  db: Db,
  code: string,
): Promise<{
  trackingId: string;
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
    const hosts = allowedHostsFromConfig(config);
    return {
      trackingId: link.trackingId,
      appName: config?.appName ?? link.appId,
      campaignCode: link.activityId,
      iosStoreUrl: isSafeStoreUrl(version?.iosStoreUrl, hosts) ? version.iosStoreUrl : null,
      androidStoreUrl: isSafeStoreUrl(version?.androidStoreUrl, hosts) ? version.androidStoreUrl : null,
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

/** 从 Shlink REST API 拉取访问事件并幂等入库（按 externalVisitId 去重，PRD 3.5.5.3）。 */
export async function syncShlinkVisits(
  db: Db,
  provider: ShortLinkProvider,
  actor: Actor,
  raw: unknown = {},
): Promise<ShlinkSyncResult> {
  if (actor.userId !== "system" && !actor.scopes.includes("admin")) {
    requireScope(actor, "publish:confirm");
  }
  const input = parseInput(syncShlinkVisitsInput, raw);
  const { shlinkCfg, links, versionsByLink, config } = await db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const shlinkCfg = await resolveShlinkConfig(tx);
    const config = await readAppConfig(tx);
    const links = await tx
      .select()
      .from(promotionMasterLinkTable)
      .where(input.masterLinkId ? eq(promotionMasterLinkTable.id, input.masterLinkId) : undefined);
    const versions =
      links.length > 0
        ? await tx
            .select()
            .from(promotionMasterLinkVersionTable)
            .where(
              inArray(
                promotionMasterLinkVersionTable.masterLinkId,
                links.map((l) => l.id),
              ),
            )
            .orderBy(desc(promotionMasterLinkVersionTable.effectiveAt))
        : [];
    const versionsByLink = new Map<string, (typeof versions)[number][]>();
    for (const v of versions) {
      const list = versionsByLink.get(v.masterLinkId) ?? [];
      list.push(v);
      versionsByLink.set(v.masterLinkId, list);
    }
    return { shlinkCfg, links, versionsByLink, config };
  });

  if (!shlinkCfg.baseUrl || !shlinkCfg.apiKey) {
    await upsertSyncState(db, "shlink", {
      displayName: "Shlink 智能短链服务",
      mode: "auto",
      status: "not_connected",
      errorMessage: "尚未配置 Shlink 服务地址或 API Key",
    });
    return {
      status: "not_connected",
      linksProcessed: 0,
      syncedVisits: 0,
      skippedDuplicates: 0,
      botFiltered: 0,
      message: "尚未配置 Shlink 服务地址或 API Key",
    };
  }

  let linksProcessed = 0;
  let syncedVisits = 0;
  let skippedDuplicates = 0;
  let botFiltered = 0;
  let latestVisitAt: Date | null = null;
  const hosts = allowedHostsFromConfig(config);

  try {
    for (const link of links) {
      // 如果主链接还没推到 Shlink，这里顺手补建一次，确保短码存在。
      if (!link.shlinkShortCode) {
        await pushMasterLinkToShlink(db, provider, link.id, hosts);
      }
      const [freshLink] = await db
        .select()
        .from(promotionMasterLinkTable)
        .where(eq(promotionMasterLinkTable.id, link.id))
        .limit(1);
      const shortCode = freshLink?.shlinkShortCode ?? link.slug;
      linksProcessed++;

      let page = 1;
      let pagesCount = 1;
      do {
        const result = await provider.listVisits(shlinkCfg, {
          shortCode,
          domain: freshLink?.shlinkDomain ?? link.shlinkDomain,
          page,
          itemsPerPage: 100,
        });
        pagesCount = result.pagesCount;
        for (const visit of result.visits) {
          let srcParam: string | null = null;
          let pubParam: string | null = null;
          let testFlag = false;
          if (visit.visitedUrl) {
            try {
              const parsed = new URL(visit.visitedUrl);
              srcParam = parsed.searchParams.get("src");
              pubParam = parsed.searchParams.get("pub");
              testFlag = parsed.searchParams.get("test") === "1";
            } catch {
              // ignore unparseable visitedUrl
            }
          }
          const botReason = detectBotReason(visit.userAgent, visit.potentialBot);
          if (botReason) botFiltered++;

          const os = detectOsFromUserAgent(visit.userAgent);
          const referrerHost = extractRefererHost(visit.referer);
          const channelInfo = await db.transaction((tx) =>
            resolveChannelAndPublishInstance(tx, link.id, link.contentId, srcParam, pubParam),
          );

          let targetStore: "ios" | "android" | "dual_store_page" =
            os === "ios" ? "ios" : os === "android" ? "android" : "dual_store_page";
          if (visit.redirectUrl?.includes("/promo/")) targetStore = "dual_store_page";
          else if (visit.redirectUrl?.includes("apps.apple.com") || visit.redirectUrl?.includes("itunes.apple.com")) {
            targetStore = "ios";
          } else if (visit.redirectUrl?.includes("play.google.com")) {
            targetStore = "android";
          }

          const linkVersions = versionsByLink.get(link.id) ?? [];
          const activeAtVisit =
            linkVersions.find((v) => v.effectiveAt.getTime() <= visit.date.getTime()) ?? linkVersions.at(-1);
          const counted = !testFlag && botReason === null;
          const excludeReason = testFlag ? "发前测试流量" : botReason;

          const inserted = await db
            .insert(promotionEventTable)
            .values({
              entryCode: link.trackingId,
              masterLinkId: link.id,
              publishInstanceId: channelInfo.publishInstanceId,
              kind: "smart_visit",
              platform: targetStore === "ios" || targetStore === "android" ? targetStore : null,
              actionKey: visit.externalVisitId,
              sessionKey: null,
              sourceCode: channelInfo.sourceCode,
              rawSourceParam: channelInfo.rawSourceParam,
              pubParam: pubParam?.trim() || null,
              sourceDetectionMethod: channelInfo.sourceDetectionMethod,
              referrerHost,
              os,
              targetStore,
              redirectStatus: 302,
              testFlag,
              configVersion: activeAtVisit?.versionNo ?? link.activeVersionNo,
              collectorSource: "shlink",
              externalVisitId: visit.externalVisitId,
              geoCountry: visit.geoCountry,
              geoCity: visit.geoCity,
              counted,
              excludeReason,
              occurredAt: visit.date,
            })
            .onConflictDoNothing()
            .returning({ id: promotionEventTable.id });

          if (inserted.length > 0) {
            syncedVisits++;
          } else {
            skippedDuplicates++;
          }
          if (!latestVisitAt || visit.date.getTime() > latestVisitAt.getTime()) {
            latestVisitAt = visit.date;
          }
        }
        page++;
      } while (page <= pagesCount);
    }

    const now = new Date();
    const latestBusinessDate = latestVisitAt ? businessDayWindow(latestVisitAt).day : businessDayWindow(now).day;
    await upsertSyncState(db, "shlink", {
      displayName: "Shlink 智能短链服务",
      mode: "auto",
      status: "verified",
      lastSuccessAt: now,
      latestBusinessDate,
      errorMessage: null,
      coverageNote: `已同步 ${linksProcessed} 条主链接`,
    });
    await db.transaction((tx) =>
      writeAudit(tx, {
        actor,
        objectType: "promotion_sync",
        objectId: "shlink",
        action: "promotion.shlink.sync",
        metadata: { linksProcessed, syncedVisits, skippedDuplicates, botFiltered },
      }),
    );

    return {
      status: "verified",
      linksProcessed,
      syncedVisits,
      skippedDuplicates,
      botFiltered,
      message: `Shlink 同步完成：新增 ${syncedVisits} 条访问记录（过滤机器人 ${botFiltered} 条，跳过重复 ${skippedDuplicates} 条）`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await upsertSyncState(db, "shlink", {
      displayName: "Shlink 智能短链服务",
      mode: "auto",
      status: "failed",
      errorMessage: message,
    });
    throw error;
  }
}

/** 推广映射对照表（PRD 3.5.5.1 可查询、可导出）。按当前操作者隔离本人内容（admin/汇总授权例外）。 */
export async function listPromotionMappings(
  db: Db,
  actor: Actor,
): Promise<PromotionMappingRow[]> {
  requireScope(actor, "publish:confirm");
  return db.transaction(async (tx) => {
    await ensureBuiltinPlatforms(tx);
    const shlinkCfg = await resolveShlinkConfig(tx);
    const publicBase = resolvePublicShortLinkBase(shlinkCfg);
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
            })
            .from(publishTaskTable)
            .where(inArray(publishTaskTable.contentId, contentIds))
        : [];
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
      const ver = versions.find(
        (v) => v.masterLinkId === link.id && v.versionNo === link.activeVersionNo,
      );
      const masterUrl =
        link.shlinkShortUrl ??
        (publicBase ? `${publicBase}/${link.slug}` : `${webOriginFallback()}/r/${link.slug}`);
      const linkTargets = channelTargets.filter((t) => t.masterLinkId === link.id);
      const linkTasks = tasks
        .filter((t) => t.contentId === link.contentId)
        .map((t) => ({
          taskId: t.id,
          taskCode: formatCode("PUB", t.serial),
          status: t.status,
          postUrl: null as string | null,
          actualAt: null as Date | null,
        }));

      for (const p of platforms) {
        const ct = linkTargets.find((t) => t.sourceCode === p.sourceCode);
        const derived = new URL(masterUrl);
        derived.searchParams.set("src", p.sourceCode);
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
          shlinkShortCode: link.shlinkShortCode,
          shlinkShortUrl: link.shlinkShortUrl,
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
    "shlink_short_code",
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
        r.shlinkShortCode,
      ]
        .map(esc)
        .join(","),
    );
  }
  return lines.join("\n");
}
