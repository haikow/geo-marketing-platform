// V4.11.5 / V4.11.6 自研智能推广短链、全平台字典、双端分流、CSV 幂等导入、四区多周期总览与任务日期筛选集成测试。
import { randomUUID } from "node:crypto";
import { getDb, promotionEventTable, storeReportTable } from "@geo-platform/db";
import { addDaysYmd, businessDayRange, businessDayWindow } from "@geo-platform/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Core, EmployeeView } from "../index.ts";
import {
  actorOf,
  confirmInput,
  createAssetFixture,
  createEmployee,
  createTestCore,
  draftWithImage,
  errorOf,
  receiptInput,
  seedCatalogForTest,
} from "./helpers.ts";

let core: Core;
let alice: EmployeeView;
let carol: EmployeeView;
let admin: EmployeeView;
let assetId: string;

const DIRECT_CONFIG = {
  projectId: "AIGUTTA",
  appId: "GUTTA_APP",
  appName: "AIGUTTA App",
  campaignCode: "GRAD-2026",
  iosStoreUrl: "https://apps.apple.com/app/apple-store/id1234567890?pt=111&ct=grad_a&mt=8",
  androidStoreUrl:
    "https://play.google.com/store/apps/details?id=com.aigutta.app&referrer=utm_source%3Dsocial%26utm_campaign%3Dgrad_a",
  landingUrl: "",
  shortLinkDomain: "go.aigutta.example",
  allowedStoreHosts: ["apps.apple.com", "play.google.com"],
  integrationStatus: "verified" as const,
};

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
  carol = await createEmployee(core, { username: "carol", postingEligible: true });
  admin = await createEmployee(core, { username: "admin", role: "admin" });
  assetId = await createAssetFixture(getDb());
  await core.promotion.setConfig(actorOf(admin), DIRECT_CONFIG);
});

describe("唯一智能推广主链接与全平台字典（AC-ATTR-01..03）", () => {
  it("无需落地页即可生成唯一主链接并自动派生 7 个预置平台专属地址；重复调用与新增自定义平台均复用同一主链接", async () => {
    const actor = actorOf(alice);
    const { detail } = await draftWithImage(core, getDb(), actor, "Smart link post", assetId);

    const reqId = randomUUID();
    const first = await core.promotion.ensureMasterLink(actor, {
      requestId: reqId,
      contentId: detail.id,
      entryType: "post",
      mode: "direct",
      slug: "grad-a",
    });

    expect(first.masterUrl).toBe("https://go.aigutta.example/r/grad-a");
    expect(first.activeVersion.versionNo).toBe(1);
    expect(first.derivedLinks.map((d) => d.sourceCode)).toEqual([
      "instagram",
      "facebook",
      "x",
      "tiktok",
      "youtube",
      "reddit",
      "discord",
    ]);
    expect(first.derivedLinks[3]?.derivedUrl).toBe("https://go.aigutta.example/r/grad-a?src=tiktok");

    // 幂等重放与同内容再次确保：均复用同一条主链接，不重复生成
    const replay = await core.promotion.ensureMasterLink(actor, {
      requestId: reqId,
      contentId: detail.id,
    });
    const reused = await core.promotion.ensureMasterLink(actor, {
      requestId: randomUUID(),
      contentId: detail.id,
    });
    expect(replay.id).toBe(first.id);
    expect(reused.id).toBe(first.id);
    expect(reused.trackingId).toBe(first.trackingId);

    // 稿件的推广绑定同步就绪，其他人不能越权读取
    const binding = await core.promotion.getBinding(actor, detail.id);
    expect(binding).toMatchObject({
      entryCode: first.trackingId,
      mode: "direct",
      masterLinkId: first.id,
    });
    expect(await errorOf(core.promotion.getMasterLinkForContent(actorOf(carol), detail.id))).toMatchObject({
      code: "NOT_FOUND",
    });

    // 管理员新增自定义平台：自动去空格转小写，拦截保留字与重复 source_code，并立刻为既有主链接派生地址
    expect(
      await errorOf(
        core.promotion.createPlatform(actorOf(admin), {
          requestId: randomUUID(),
          displayName: "非法保留字",
          sourceCode: "src",
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    const custom = await core.promotion.createPlatform(actorOf(admin), {
      requestId: randomUUID(),
      displayName: "小红书",
      sourceCode: "  XiaoHongShu_US  ",
    });
    expect(custom.sourceCode).toBe("xiaohongshu_us");
    expect(
      await errorOf(
        core.promotion.createPlatform(actorOf(admin), {
          requestId: randomUUID(),
          displayName: "重复标识",
          sourceCode: "xiaohongshu_us",
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });

    const withCustom = await core.promotion.getMasterLinkForContent(actor, detail.id);
    expect(withCustom?.derivedLinks.map((d) => d.sourceCode)).toContain("xiaohongshu_us");

    // 停用平台：从新派生清单移除，且禁止新确认发布到已停用平台，但历史 /r 短链照常识别与安全跳转
    const ig = (await core.promotion.listPlatforms(true)).find((p) => p.sourceCode === "instagram");
    expect(ig).toBeDefined();
    await core.promotion.updatePlatform(actorOf(admin), {
      platformId: ig?.id,
      enabled: false,
    });
    const afterDisable = await core.promotion.getMasterLinkForContent(actor, detail.id);
    expect(afterDisable?.derivedLinks.map((d) => d.sourceCode)).not.toContain("instagram");

    // 默认测试发布账号是 instagram，停用后确认发布会被服务端拦下
    expect(
      await errorOf(core.publishing.confirm(actor, confirmInput(detail.currentVersion?.id ?? ""))),
    ).toMatchObject({ code: "CONFLICT" });

    // 但已发出去的 ?src=instagram 历史链接仍然正常识别并 302 跳转
    const historicalJump = await core.promotion.resolveSmartRedirect({
      slug: "grad-a",
      src: "instagram",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      webOrigin: "http://localhost:3000",
    });
    expect(historicalJump).toMatchObject({
      targetStore: "ios",
      sourceCode: "instagram",
      counted: true,
      location: DIRECT_CONFIG.iosStoreUrl,
    });
  });
});

describe("首方 /r 智能分流、机器人/测试排除与双店页手动选店（AC-ATTR-04..08）", () => {
  it("区分 iOS/Android/桌面分流、保留 Referer 与有效 src、拦截非白名单域名，并在桌面选店时保留原始设备 OS", async () => {
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage(core, getDb(), actor, "Routing test", assetId);
    const link = await core.promotion.ensureMasterLink(actor, {
      requestId: randomUUID(),
      contentId: detail.id,
      slug: "route-1",
    });
    const task = await core.publishing.confirm(actor, confirmInput(versionId));

    // 非白名单域名或非 HTTPS 目标一律拦截，防止开放重定向
    expect(
      await errorOf(
        core.promotion.upsertChannelTarget(actor, {
          requestId: randomUUID(),
          masterLinkId: link.id,
          sourceCode: "tiktok",
          iosUrl: "https://evil.example.org/phish",
          verified: true,
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    // 为 tiktok 配置已核验的渠道独立活动目标
    const tiktokIos = "https://apps.apple.com/app/apple-store/id1234567890?pt=111&ct=grad_tiktok&mt=8";
    await core.promotion.upsertChannelTarget(actor, {
      requestId: randomUUID(),
      masterLinkId: link.id,
      sourceCode: "tiktok",
      iosUrl: tiktokIos,
      verified: true,
    });

    // 1. iOS 访问带 src=tiktok，即使 Referer 来自 t.co（冲突），仍以有效 src=tiktok 归属并跳渠道独立目标
    const iosJump = await core.promotion.resolveSmartRedirect({
      slug: "route-1",
      src: "tiktok",
      pub: task.code,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)",
      referer: "https://t.co/redirect",
      webOrigin: "http://localhost:3000",
    });
    expect(iosJump).toMatchObject({
      os: "ios",
      targetStore: "ios",
      sourceCode: "tiktok",
      counted: true,
      location: tiktokIos,
    });

    // 2. Android 访问带 src=youtube（无渠道独立目标）→ 回退到主链接基础 Google Play 目标
    const androidJump = await core.promotion.resolveSmartRedirect({
      slug: "route-1",
      src: "youtube",
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
      webOrigin: "http://localhost:3000",
    });
    expect(androidJump).toMatchObject({
      os: "android",
      targetStore: "android",
      sourceCode: "youtube",
      counted: true,
      location: DIRECT_CONFIG.androidStoreUrl,
    });

    // 3. 机器人 UA 与 test=1 试跳：正常 302 跳转，但 counted=false 排除正式统计
    const botJump = await core.promotion.resolveSmartRedirect({
      slug: "route-1",
      src: "x",
      userAgent: "Twitterbot/1.0",
      webOrigin: "http://localhost:3000",
    });
    expect(botJump.counted).toBe(false);
    expect(botJump.location).toContain("/promo/");

    const testJump = await core.promotion.resolveSmartRedirect({
      slug: "route-1",
      src: "instagram",
      test: true,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)",
      webOrigin: "http://localhost:3000",
    });
    expect(testJump.counted).toBe(false);
    expect(testJump.location).toBe(DIRECT_CONFIG.iosStoreUrl);

    // 4. 缺失或无效 src：归为未识别渠道（sourceCode=null），但不阻断合法商店跳转
    const invalidSrcJump = await core.promotion.resolveSmartRedirect({
      slug: "route-1",
      src: "unknown_forum",
      userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
      webOrigin: "http://localhost:3000",
    });
    expect(invalidSrcJump).toMatchObject({
      sourceCode: null,
      targetStore: "android",
      counted: true,
      location: DIRECT_CONFIG.androidStoreUrl,
    });

    // 5. 桌面设备访问 → 302 到双店选择页（带 vid），再在双店选择页手动点选 App Store：
    //    保留原始设备 OS=other，更新目标端跳转为 ios，且有效访问次数不重复 +1！
    const desktopJump = await core.promotion.resolveSmartRedirect({
      slug: "route-1",
      src: "reddit",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)",
      webOrigin: "http://localhost:3000",
    });
    expect(desktopJump.os).toBe("other");
    expect(desktopJump.targetStore).toBe("dual_store_page");
    const vid = new URL(desktopJump.location).searchParams.get("vid");
    expect(vid).toBeTruthy();

    const manualChoice = await core.promotion.resolveDualStoreChoice(
      {
        code: link.trackingId,
        targetStore: "ios",
        visitEventId: vid ?? undefined,
        src: "reddit",
      },
      { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)" },
    );
    expect(manualChoice).toEqual({
      location: DIRECT_CONFIG.iosStoreUrl,
      targetStore: "ios",
    });

    // 核对四区运营总览：有效访问共 4 次（tiktok iOS + youtube Android + 未识别 Android + reddit Mac）
    const overview = await core.promotion.getOverview(actor, { period: "recent" });
    expect(overview.zone1.validVisits).toMatchObject({
      current: 4,
      excludedCount: 2,
      unrecognizedCount: 1,
    });
    // Zone 4：原始 OS 仍为 iOS 1、Android 2、Other 1；而目标端分流 iOS 为 2（含 Mac 手动选 iOS）
    expect(overview.zone4).toMatchObject({
      totalValidVisits: 4,
      ios: { count: 1 },
      android: { count: 2 },
      other: { count: 1 },
      targetStoreJumps: { ios: 2, android: 2, dualStorePage: 0 },
    });
    // Zone 2：未识别渠道异常单列 1 次（无效 src=1）
    expect(overview.zone2.unrecognized).toMatchObject({
      validVisits: 1,
      invalidSrcVisits: 1,
      missingSrcVisits: 0,
    });
  });
});

describe("配置版本升级、Apple 普通页降级、CSV 幂等去重与归因护栏（AC-ATTR-09..16）", () => {
  it("Apple 普通页仅点击模式不回填下载；升级版本锁定旧任务快照并暂停未执行排期任务；CSV 去重更正与筛选不拆不复制", async () => {
    const actor = actorOf(alice);
    const today = businessDayWindow(new Date()).day;
    const startDay = addDaysYmd(today, -3);

    const { detail, versionId } = await draftWithImage(core, getDb(), actor, "Plain store first", assetId);
    const link = await core.promotion.ensureMasterLink(actor, {
      requestId: randomUUID(),
      contentId: detail.id,
      slug: "apple-fallback",
      iosFallbackMode: "plain_store_clicks_only",
    });
    expect(link.activeVersion).toMatchObject({
      versionNo: 1,
      iosFallbackMode: "plain_store_clicks_only",
    });

    // 确认一条立即人工任务（锁定配置 v1），再建第二篇版本或定时 API 任务验证升版本暂停
    const manualTask = await core.publishing.confirm(actor, confirmInput(versionId));
    expect(manualTask.promotion).toMatchObject({
      trackingId: link.trackingId,
      configVersion: 1,
      iosFallbackMode: "plain_store_clicks_only",
      derivedUrl: `https://go.aigutta.example/r/apple-fallback?src=instagram&pub=${manualTask.code}`,
    });

    // 普通商店页降级期间：拒绝导入该主链接的 iOS 活动首次下载
    const plainCsv = [
      "store,app,campaign,scope,source_code,metric,start,end,timezone,value,status,evidence",
      `ios,GUTTA_APP,${link.trackingId},content,,First Time Downloads,${startDay},${today},Asia/Shanghai,5,verified,ASC-PLAIN.csv`,
    ].join("\n");
    const plainPreview = await core.promotion.previewStoreReportsCsv(actor, { csv: plainCsv });
    expect(plainPreview.summary.invalid).toBe(1);
    expect(plainPreview.rows[0]?.errors.join(" ")).toContain("普通商店页");

    // 升级主链接到配置 v2（切换为官方活动归因）：短链地址不变，旧任务仍锁定 v1
    const upgraded = await core.promotion.updateMasterLinkTargets(actor, {
      requestId: randomUUID(),
      masterLinkId: link.id,
      iosStoreUrl: DIRECT_CONFIG.iosStoreUrl,
      androidStoreUrl: DIRECT_CONFIG.androidStoreUrl,
      iosFallbackMode: "campaign",
      reason: "补齐 Apple Campaign Token，开启官方活动归因",
    });
    expect(upgraded.masterUrl).toBe(link.masterUrl);
    expect(upgraded.activeVersion.versionNo).toBe(2);

    const lockedTaskAfterUpgrade = await core.publishing.getTask(actor, manualTask.id);
    expect(lockedTaskAfterUpgrade.promotion?.configVersion).toBe(1);

    // 升级为 campaign 后导入 CSV：含 iOS 8 次首次下载 + Android 官方真实 0 次获客
    const validCsv = [
      "store,app,campaign,scope,source_code,metric,start,end,timezone,value,status,evidence",
      `ios,GUTTA_APP,${link.trackingId},content,,First Time Downloads,${startDay},${today},Asia/Shanghai,8,verified,ASC-V2.csv`,
      `android,GUTTA_APP,${link.trackingId},content,,Store listing acquisitions,${startDay},${today},Asia/Shanghai,0,verified,PLAY-V2.csv`,
    ].join("\n");

    const import1 = await core.promotion.importStoreReportsCsv(actor, {
      requestId: randomUUID(),
      csv: validCsv,
      note: "首次核验导入",
    });
    expect(import1.imported).toEqual({ added: 2, corrected: 0, duplicates: 0, invalid: 0 });

    // 换新 requestId 再次导入完全相同的 CSV：按业务键判定 duplicate，绝不累加为 16
    const importDup = await core.promotion.importStoreReportsCsv(actor, {
      requestId: randomUUID(),
      csv: validCsv,
      note: "重复文件重导测试",
    });
    expect(importDup.imported).toEqual({ added: 0, corrected: 0, duplicates: 2, invalid: 0 });

    // 导入更正值（iOS 从 8 更正为 10）：更新生效值并保留旧版本（active=false）
    const correctedCsv = [
      "store,app,campaign,scope,source_code,metric,start,end,timezone,value,status,evidence",
      `ios,GUTTA_APP,${link.trackingId},content,,First Time Downloads,${startDay},${today},Asia/Shanghai,10,verified,ASC-V2-REV2.csv`,
    ].join("\n");
    const importCorr = await core.promotion.importStoreReportsCsv(actor, {
      requestId: randomUUID(),
      csv: correctedCsv,
      note: "官方延迟回传更正",
    });
    expect(importCorr.imported).toEqual({ added: 0, corrected: 1, duplicates: 0, invalid: 0 });

    const allIosRows = await getDb()
      .select()
      .from(storeReportTable)
      .where(eq(storeReportTable.platform, "ios"));
    expect(allIosRows).toHaveLength(2);
    expect(allIosRows.filter((r) => r.active)).toHaveLength(1);

    // 登记 App 整体首次成功保存（5 次）与多币种 Meta Ads 花费（USD 12.50 + EUR 4.00）
    await core.promotion.saveExternalMetric(actor, {
      requestId: randomUUID(),
      source: "app_analytics",
      scopeType: "app_overall",
      scopeKey: "GUTTA_APP",
      windowStart: startDay,
      windowEnd: today,
      firstOpens: 14,
      firstSuccessfulSaves: 5,
    });
    await core.promotion.saveExternalMetric(actor, {
      requestId: randomUUID(),
      source: "meta_ads",
      scopeType: "app_overall",
      scopeKey: "META_ACT_1",
      windowStart: startDay,
      windowEnd: today,
      currency: "USD",
      spend: 12.5,
      impressions: 500,
      linkClicks: 25,
    });
    await core.promotion.saveExternalMetric(actor, {
      requestId: randomUUID(),
      source: "meta_ads",
      scopeType: "app_overall",
      scopeKey: "META_ACT_EU",
      windowStart: startDay,
      windowEnd: today,
      currency: "EUR",
      spend: 4,
      impressions: 200,
      linkClicks: 5,
    });

    // 全量总览：iOS=10，Android=0（真实零保留 0，不是 null），首次保存=5，Meta 广告按 USD/EUR 分列不混加
    const fullOverview = await core.promotion.getOverview(actor, { period: "recent" });
    expect(fullOverview.zone1.iosInstalls).toMatchObject({ status: "verified", value: 10 });
    expect(fullOverview.zone1.androidAcquisitions).toMatchObject({ status: "verified", value: 0 });
    expect(fullOverview.zone1.firstSuccessfulSaves).toMatchObject({ status: "verified", value: 5 });
    expect(fullOverview.zone1.metaAdsSpend.items).toEqual([
      { currency: "USD", spend: 12.5, impressions: 500, linkClicks: 25, ctrPct: 5, cpc: 0.5 },
      { currency: "EUR", spend: 4, impressions: 200, linkClicks: 5, ctrPct: 2.5, cpc: 0.8 },
    ]);

    // 按单平台（tiktok）筛选时：内容级下载不按点击分摊，App 整体保存和无平台归因的广告花费均不复制整体值
    const filteredByTikTok = await core.promotion.getOverview(actor, {
      period: "recent",
      platform: "tiktok",
    });
    expect(filteredByTikTok.zone1.iosInstalls).toMatchObject({
      value: null,
      status: "not_attributable",
    });
    expect(filteredByTikTok.zone1.firstSuccessfulSaves).toMatchObject({
      value: null,
      status: "not_attributable",
    });
    expect(filteredByTikTok.zone1.metaAdsSpend).toMatchObject({
      items: [],
      status: "not_attributable",
    });

    // V4.11.6：运营总览的自定义结束日期禁止晚于今天
    const tomorrow = addDaysYmd(today, 1);
    expect(
      await errorOf(
        core.promotion.getOverview(actor, {
          period: "custom",
          start: startDay,
          end: tomorrow,
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    // 趋势桶同时返回可比上期的对齐日期与有效访问数（本期 vs 上期同进度双柱展示，未来桶均为 null）
    const prevAlignedForToday = addDaysYmd(today, -7);
    const todayNoon = new Date((businessDayRange(today)?.start.getTime() ?? 0) + 12 * 3_600_000);
    const prevNoon = new Date((businessDayRange(prevAlignedForToday)?.start.getTime() ?? 0) + 12 * 3_600_000);
    await getDb()
      .insert(promotionEventTable)
      .values([
        {
          entryCode: link.trackingId,
          masterLinkId: link.id,
          kind: "smart_visit",
          actionKey: randomUUID(),
          sourceCode: "instagram",
          sourceDetectionMethod: "src_param",
          os: "ios",
          targetStore: "ios",
          counted: true,
          occurredAt: todayNoon,
        },
        {
          entryCode: link.trackingId,
          masterLinkId: link.id,
          kind: "smart_visit",
          actionKey: randomUUID(),
          sourceCode: "instagram",
          sourceDetectionMethod: "src_param",
          os: "ios",
          targetStore: "ios",
          counted: true,
          occurredAt: prevNoon,
        },
        {
          entryCode: link.trackingId,
          masterLinkId: link.id,
          kind: "smart_visit",
          actionKey: randomUUID(),
          sourceCode: "instagram",
          sourceDetectionMethod: "src_param",
          os: "android",
          targetStore: "android",
          counted: true,
          occurredAt: prevNoon,
        },
      ]);

    const trendOverview = await core.promotion.getOverview(actor, { period: "recent" });
    const lastBucket = trendOverview.zone1.trend.at(-1);
    expect(lastBucket).toMatchObject({
      key: today,
      validVisits: 1,
      prevLabel: prevAlignedForToday,
      prevValidVisits: 2,
    });
  });
});

describe("V4.11.6 发布任务页独立自定义日期、状态与平台筛选（P0-AC-10）", () => {
  it("支持查询未来计划排期；已发布按实际发布时间归期，未发布按计划发布时间归期，非法日期拦截", async () => {
    const actor = actorOf(alice);

    // 任务 1：立即发布并登记真实回执（今天已发布）
    const d1 = await draftWithImage(core, getDb(), actor, "Published today", assetId);
    const t1 = await core.publishing.confirm(actor, confirmInput(d1.versionId));
    const today = businessDayWindow(new Date()).day;
    await core.publishing.operateTask(actor, t1.id, receiptInput("https://www.instagram.com/p/SMARTLINK01/"));

    // 任务 2：未来排期（2030-06-10 纽约时间 09:00 = 上海时间 2030-06-10 21:00）
    const d2 = await draftWithImage(core, getDb(), actor, "Scheduled future", assetId);
    const t2 = await core.publishing.confirm(
      actor,
      confirmInput(d2.versionId, {
        schedule: { type: "at", localDate: "2030-06-10", localTime: "09:00" },
      }),
    );

    // 1. 筛选未来日期区间：命中未来排期任务 t2，不包含今天已发布的 t1
    const futureList = await core.publishing.listTasks(actor, {
      startDate: "2030-06-09",
      endDate: "2030-06-12",
    });
    expect(futureList.items.map((t) => t.id)).toEqual([t2.id]);

    // 2. 筛选今日 + 状态 succeeded + 平台 instagram：仅命中 t1
    const todaySucceeded = await core.publishing.listTasks(actor, {
      startDate: today,
      endDate: today,
      status: "succeeded",
      platform: "instagram",
    });
    expect(todaySucceeded.items.map((t) => t.id)).toEqual([t1.id]);

    // 3. 筛选不存在的平台：返回空列表
    const emptyPlatform = await core.publishing.listTasks(actor, {
      platform: "tiktok",
    });
    expect(emptyPlatform.items).toEqual([]);

    // 4. 非法日历日（2 月 30 日）或倒置区间被校验拦截
    expect(
      await errorOf(
        core.publishing.listTasks(actor, {
          startDate: "2026-02-30",
          endDate: "2026-03-01",
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });
  });
});

describe("V4.11.6 多目标版位、目标级审批、Story 过期无 URL 回执与总览五项细分筛选（P0-AC-05/06/10）", () => {
  it("支持多目标（IG Story 半自动 / FB Page / X）批量确认、逐目标审批通过与退回、Story 无公开 URL 证据键回执及五项细分归因护栏", async () => {
    const actor = actorOf(alice);
    const today = businessDayWindow(new Date()).day;
    const startDay = addDaysYmd(today, -2);

    const accounts = await core.catalog.listChannelAccounts();
    const igAcc = accounts.find((a) => a.platform === "instagram");
    const fbAcc = accounts.find((a) => a.platform === "facebook");
    const xAcc = accounts.find((a) => a.platform === "x");
    expect(igAcc && fbAcc && xAcc).toBeTruthy();

    const { detail, versionId } = await draftWithImage(
      core,
      getDb(),
      actor,
      "Multi-target campaign post",
      assetId,
    );
    const link = await core.promotion.ensureMasterLink(actor, {
      requestId: randomUUID(),
      contentId: detail.id,
      slug: "multi-target",
    });

    // 1. Story 版位若错误选择 API 自动发帖，服务端直接拦截（IG Story Link Sticker 官方仅支持人工贴纸半自动）
    expect(
      await errorOf(
        core.publishing.confirm(
          actor,
          confirmInput(versionId, {
            accountId: igAcc?.id,
            placement: "story",
            publishMode: "api",
          }),
        ),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    // 2. 一次批量确认 3 个目标（IG Story 半自动 + FB Page 付费推广 + X 自然分发），开启提交审批
    const batchTasks = await core.publishing.confirmBatch(actor, {
      requestId: randomUUID(),
      versionId,
      requireApproval: true,
      checklist: {
        copyReviewed: true,
        factsReviewed: true,
        assetsReviewed: true,
        riskReviewed: true,
      },
      targets: [
        {
          accountId: igAcc?.id,
          placement: "story",
          publishMode: "manual",
          storySemiAuto: true,
          trafficType: "organic",
          schedule: { type: "now" },
        },
        {
          accountId: fbAcc?.id,
          placement: "page_feed",
          publishMode: "manual",
          trafficType: "paid",
          schedule: { type: "now" },
        },
        {
          accountId: xAcc?.id,
          placement: "x_post",
          publishMode: "manual",
          trafficType: "organic",
          schedule: { type: "now" },
        },
      ],
    });
    expect(batchTasks).toHaveLength(3);
    const [storyTask, fbTask, xTask] = batchTasks;
    if (!storyTask || !fbTask || !xTask) throw new Error("expected 3 tasks");

    expect(storyTask).toMatchObject({
      status: "paused",
      placement: "story",
      storySemiAuto: true,
      approvalStatus: "pending_approval",
    });
    expect(storyTask.promotion?.derivedUrl).toBe(
      `https://go.aigutta.example/r/multi-target?src=instagram&pub=${storyTask.code}`,
    );
    expect(fbTask.promotion?.derivedUrl).toBe(
      `https://go.aigutta.example/r/multi-target?src=facebook&pub=${fbTask.code}`,
    );
    expect(xTask.promotion?.derivedUrl).toBe(
      `https://go.aigutta.example/r/multi-target?src=x&pub=${xTask.code}`,
    );

    // 3. 未审批通过前，直接尝试恢复执行被拦截
    expect(
      await errorOf(
        core.publishing.operateTask(actor, storyTask.id, {
          action: "resume",
          requestId: randomUUID(),
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });

    // 4. 逐目标审批：IG Story 与 FB Page 审批通过进入待人工发布，X 审批退回保持暂停
    const approvedStory = await core.publishing.operateTask(actor, storyTask.id, {
      action: "approve",
      note: "贴纸链接与视频画面核对通过",
    });
    expect(approvedStory).toMatchObject({
      status: "pending_manual",
      approvalStatus: "approved",
    });

    const approvedFb = await core.publishing.operateTask(actor, fbTask.id, {
      action: "approve",
      note: "FB Page 文案核验通过",
    });
    expect(approvedFb).toMatchObject({
      status: "pending_manual",
      approvalStatus: "approved",
    });

    const rejectedX = await core.publishing.operateTask(actor, xTask.id, {
      action: "reject_approval",
      note: "X 文本长度需再压缩",
    });
    expect(rejectedX).toMatchObject({
      status: "paused",
      approvalStatus: "rejected",
      approvalNote: "X 文本长度需再压缩",
    });

    // 5. IG Story 24 小时过期无公开 URL 回执：先开始办理进入待对账，缺少证据键或核验说明被拒，补齐后落库成功
    await core.publishing.operateTask(actor, storyTask.id, {
      action: "start",
      requestId: randomUUID(),
    });
    expect(
      await errorOf(
        core.publishing.operateTask(actor, storyTask.id, {
          action: "record_receipt",
          postUrl: "",
          postId: "",
          actualAt: new Date().toISOString(),
          reason: "",
          requestId: randomUUID(),
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    const storyDone = await core.publishing.operateTask(actor, storyTask.id, {
      action: "record_receipt",
      postUrl: "",
      postId: "IG-STORY-ARCHIVE-20260410-01",
      actualAt: new Date().toISOString(),
      reason: "Story 已超过 24 小时归档，已在 Instagram Archive 截图核验贴纸跳转",
      requestId: randomUUID(),
    });
    expect(storyDone.status).toBe("succeeded");
    expect(storyDone.receipt).toMatchObject({
      postUrl: "",
      postId: "IG-STORY-ARCHIVE-20260410-01",
    });

    // FB Page 正常公开 URL 回执
    await core.publishing.operateTask(actor, fbTask.id, {
      action: "start",
      requestId: randomUUID(),
    });
    const fbDone = await core.publishing.operateTask(actor, fbTask.id, {
      action: "record_receipt",
      postUrl: "https://www.facebook.com/aigutta.page/posts/99887766",
      postId: "FB-99887766",
      actualAt: new Date().toISOString(),
      reason: "",
      requestId: randomUUID(),
    });
    expect(fbDone.status).toBe("succeeded");

    // 6. 产生携带 ?pub=PUB-xxxx 的真实短链访问（IG Story 2 次、FB Page 付费 1 次）并导入官方下载与外部指标
    await core.promotion.resolveSmartRedirect({
      slug: "multi-target",
      src: "instagram",
      pub: storyTask.code,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)",
      webOrigin: "https://go.aigutta.example",
    });
    await core.promotion.resolveSmartRedirect({
      slug: "multi-target",
      src: "instagram",
      pub: storyTask.code,
      userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)",
      webOrigin: "https://go.aigutta.example",
    });
    await core.promotion.resolveSmartRedirect({
      slug: "multi-target",
      src: "facebook",
      pub: fbTask.code,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)",
      webOrigin: "https://go.aigutta.example",
    });

    const csv = [
      "store,app,campaign,scope,source_code,metric,start,end,timezone,value,status,evidence",
      `ios,GUTTA_APP,${link.trackingId},content,,First Time Downloads,${startDay},${today},Asia/Shanghai,6,verified,ASC-MULTI.csv`,
    ].join("\n");
    await core.promotion.importStoreReportsCsv(actor, {
      requestId: randomUUID(),
      csv,
      note: "多目标内容级下载",
    });
    await core.promotion.saveExternalMetric(actor, {
      requestId: randomUUID(),
      source: "app_analytics",
      scopeType: "app_overall",
      scopeKey: "GUTTA_APP",
      windowStart: startDay,
      windowEnd: today,
      firstOpens: 9,
      firstSuccessfulSaves: 4,
    });

    // 7. 运营总览按版位 story / 发布实例 / 付费流量 / 账号 / 覆盖状态五项细分筛选，严格遵守不可归因护栏
    const byStory = await core.promotion.getOverview(actor, {
      period: "recent",
      placement: "story",
    });
    expect(byStory.zone1.validVisits.current).toBe(2);
    expect(byStory.zone1.iosInstalls).toMatchObject({
      value: null,
      status: "not_attributable",
    });
    expect(byStory.zone1.firstSuccessfulSaves).toMatchObject({
      value: null,
      status: "not_attributable",
    });
    expect(byStory.zone3[0]).toMatchObject({
      iosInstalls: null,
      iosScopeLabel: "所选维度不可归因",
    });

    const byPaid = await core.promotion.getOverview(actor, {
      period: "recent",
      trafficType: "paid",
      account: fbAcc?.id,
      publishInstance: fbTask.code,
    });
    expect(byPaid.zone1.validVisits.current).toBe(1);
    expect(byPaid.zone1.iosInstalls.status).toBe("not_attributable");

    const byPendingCoverage = await core.promotion.getOverview(actor, {
      period: "recent",
      coverageStatus: "pending",
    });
    expect(byPendingCoverage.zone1.validVisits.current).toBe(0);
    expect(byPendingCoverage.zone1.iosInstalls.value).toBeNull();
  });
});
