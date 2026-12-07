// App 推广（交互原型 P0 · App 推广记录与双店结果）：绑定推广入口、链路动作、官方商店数据、漏斗与总览。
import { randomUUID } from "node:crypto";
import { auditLogTable, getDb, promotionBindingTable, storeReportTable } from "@geo-platform/db";
import { businessDayWindow } from "@geo-platform/shared";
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
  seedCatalogForTest,
} from "./helpers.ts";

let core: Core;
/** 有发帖资格的员工 */
let alice: EmployeeView;
/** 没有发帖资格的员工 */
let bob: EmployeeView;
/** 另一位有发帖资格的员工：用来验证“只能操作自己的记录” */
let carol: EmployeeView;
let admin: EmployeeView;
let assetId: string;

const CONFIG = {
  appName: "AIGUTTA Pendant App",
  campaignCode: "CAMP-APP-US",
  iosStoreUrl: "https://apps.example.com/camp",
  androidStoreUrl: "https://play.example.com/camp",
  landingUrl: "https://aigutta.example/app",
  integrationStatus: "verified" as const,
};

/** 一份已核验的 iOS 官方报告 */
const REPORT = {
  platform: "ios" as const,
  status: "verified" as const,
  windowStart: "2026-12-03",
  windowEnd: "2026-12-03",
  windowTimezone: "UTC",
  storeVisits: 18,
  installClicks: null,
  installs: 6,
  source: "App Store Connect",
  evidenceUrl: "https://report.example.com/ios",
};

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
  bob = await createEmployee(core, { username: "bob" });
  carol = await createEmployee(core, { username: "carol", postingEligible: true });
  admin = await createEmployee(core, { username: "admin", role: "admin" });
  assetId = await createAssetFixture(getDb());
});

/** 绑定 App 推广入口。只有改回普通内容才会返回空，这里拿到空说明夹具本身有问题。 */
async function mustBind(input: { requestId: string; contentId: string; entryType: "post" | "shared_home" }) {
  const binding = await core.promotion.bindPromotion(actorOf(alice), input);
  if (!binding) throw new Error("应已绑定推广入口");
  return binding;
}

/** 配好接入信息，建一篇可发布的稿件并绑定推广入口。 */
async function boundContent(entryType: "post" | "shared_home" = "post") {
  await core.promotion.setConfig(actorOf(admin), CONFIG);
  const actor = actorOf(alice);
  const { detail, versionId } = await draftWithImage(core, getDb(), actor, "App promotion post", assetId);
  const binding = await mustBind({ requestId: randomUUID(), contentId: detail.id, entryType });
  return { actor, contentId: detail.id, versionId, binding };
}

/** 确认发布，得到一个带推广入口的任务。 */
async function promotionTask(entryType: "post" | "shared_home" = "post") {
  const { actor, contentId, versionId, binding } = await boundContent(entryType);
  const task = await core.publishing.confirm(actor, confirmInput(versionId));
  return { actor, contentId, task, binding };
}

describe("接入配置", () => {
  it("接入配置由管理员维护，所有人可读；没填的地址按“没有”保存", async () => {
    expect(await core.promotion.getConfig()).toBeNull();

    const saved = await core.promotion.setConfig(actorOf(admin), { ...CONFIG, androidStoreUrl: "" });
    expect(saved).toMatchObject({
      campaignCode: "CAMP-APP-US",
      iosStoreUrl: CONFIG.iosStoreUrl,
      androidStoreUrl: null,
    });
    expect(await core.promotion.getConfig()).toMatchObject({
      appName: CONFIG.appName,
      androidStoreUrl: null,
    });

    expect(await errorOf(core.promotion.setConfig(actorOf(alice), CONFIG))).toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("发布前绑定推广入口", () => {
  it("给已保存的稿件绑定独立帖子入口：得到推广编号和当时的接入配置；同一请求重复提交返回同一份", async () => {
    await core.promotion.setConfig(actorOf(admin), CONFIG);
    const actor = actorOf(alice);
    const { detail } = await draftWithImage(core, getDb(), actor, "First", assetId);
    const input = { requestId: randomUUID(), contentId: detail.id, entryType: "post" as const };

    const binding = await mustBind(input);

    expect(binding).toMatchObject({
      contentId: detail.id,
      entryType: "post",
      entryCode: expect.stringMatching(/^TRK-\d+$/),
      active: true,
      config: CONFIG,
    });
    expect((await mustBind(input)).id).toBe(binding.id);
    expect(await core.promotion.getBinding(actor, detail.id)).toMatchObject({ id: binding.id });
  });

  it("重新绑定会新建一份并停用旧的；别人的稿件不能绑定，也读不到", async () => {
    const { contentId, binding } = await boundContent();

    const second = await mustBind({
      requestId: randomUUID(),
      contentId,
      entryType: "shared_home",
    });

    expect(second).toMatchObject({ entryType: "shared_home", entryCode: "CAMP-APP-US", active: true });
    expect(second.id).not.toBe(binding.id);
    const [old] = await getDb()
      .select({ active: promotionBindingTable.active })
      .from(promotionBindingTable)
      .where(eq(promotionBindingTable.id, binding.id));
    expect(old?.active).toBe(false);
    expect(
      await errorOf(
        core.promotion.bindPromotion(actorOf(bob), { requestId: randomUUID(), contentId, entryType: "post" }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(await errorOf(core.promotion.getBinding(actorOf(bob), contentId))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("没有接入配置、或落地页还没配置时，不能绑定推广入口", async () => {
    const actor = actorOf(alice);
    const { detail } = await draftWithImage(core, getDb(), actor, "No config", assetId);
    const input = { requestId: randomUUID(), contentId: detail.id, entryType: "post" as const };

    expect(await errorOf(core.promotion.bindPromotion(actor, input))).toMatchObject({ code: "CONFLICT" });

    await core.promotion.setConfig(actorOf(admin), { ...CONFIG, landingUrl: "" });
    expect(await errorOf(core.promotion.bindPromotion(actor, input))).toMatchObject({ code: "CONFLICT" });
  });

  it("确认发布时锁定当时的推广入口；之后重新绑定不影响这个任务", async () => {
    const { actor, contentId, task, binding } = await promotionTask();

    expect(await core.promotion.getFunnel(actor, task.id)).toMatchObject({
      task: { code: task.code },
      entry: { type: "post", code: binding.entryCode },
    });

    await core.promotion.bindPromotion(actor, {
      requestId: randomUUID(),
      contentId,
      entryType: "shared_home",
    });

    expect(await core.promotion.getFunnel(actor, task.id)).toMatchObject({
      entry: { type: "post", code: binding.entryCode },
    });
    expect(await errorOf(core.promotion.getFunnel(actorOf(carol), task.id))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("发布目的改回普通内容：停用当前的推广入口，之后确认发布的任务不再带推广", async () => {
    const { actor, contentId, versionId } = await boundContent();
    const unbind = { requestId: randomUUID(), contentId, entryType: "none" as const };

    expect(await core.promotion.bindPromotion(actor, unbind)).toBeNull();
    expect(await core.promotion.getBinding(actor, contentId)).toBeNull();
    // 重复提交不会多留一条“已解除”的记录。
    await core.promotion.bindPromotion(actor, unbind);
    const logs = await getDb()
      .select({ id: auditLogTable.id })
      .from(auditLogTable)
      .where(eq(auditLogTable.action, "promotion.unbind"));
    expect(logs).toHaveLength(1);

    const task = await core.publishing.confirm(actor, confirmInput(versionId));
    expect(await core.promotion.getFunnel(actor, task.id)).toBeNull();
    expect(
      await errorOf(
        core.promotion.bindPromotion(actorOf(carol), {
          requestId: randomUUID(),
          contentId,
          entryType: "none",
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("链路上的动作", () => {
  it("帖子入口被访问：记一次入口访问，并跳到带推广编号的落地页；编号不存在时查不到", async () => {
    const { binding } = await boundContent();

    const visit = await core.promotion.recordEntryVisit({ entryCode: binding.entryCode });

    expect(visit.landingUrl).toBe(`https://aigutta.example/app?trk=${binding.entryCode}`);
    expect(await errorOf(core.promotion.recordEntryVisit({ entryCode: "TRK-9999" }))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("落地页到达按访问凭据只算一次；商店跳转按按钮动作只算一次", async () => {
    const { actor, task, binding } = await promotionTask();
    const arrival = { entryCode: binding.entryCode, sessionKey: "session-0001" };
    await core.promotion.recordArrival(arrival);
    await core.promotion.recordArrival(arrival);
    await core.promotion.recordArrival({ ...arrival, sessionKey: "session-0002" });
    const click = { entryCode: binding.entryCode, platform: "android" as const, actionKey: "action-0001" };
    await core.promotion.recordStoreClick(click);
    // 同一次点击的重试：沿用同一个动作编号，不再累计。
    await core.promotion.recordStoreClick(click);
    const another = await core.promotion.recordStoreClick({ ...click, actionKey: "action-0002" });
    expect(another.storeUrl).toBe(CONFIG.androidStoreUrl);

    expect(await core.promotion.getFunnel(actor, task.id)).toMatchObject({
      entryVisits: 0,
      arrivals: 2,
      uniqueSessions: 2,
      storeClicks: { ios: 0, android: 2 },
    });
    // 重试在跳转记录里看得到，但标成“排除”；到达的重复上报也一样。
    const log = await core.promotion.listClicks(actor, task.id);
    expect(log.filter((event) => !event.counted)).toMatchObject([
      { kind: "store_click", platform: "android", excludeReason: expect.stringContaining("重试") },
      { kind: "landing_arrival", platform: null, excludeReason: expect.stringContaining("重复上报") },
    ]);
  });

  it("商店地址还没配置时不能跳转，也不记成一次跳转", async () => {
    await core.promotion.setConfig(actorOf(admin), { ...CONFIG, iosStoreUrl: "" });
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage(core, getDb(), actor, "No store", assetId);
    const binding = await mustBind({
      requestId: randomUUID(),
      contentId: detail.id,
      entryType: "post",
    });
    const task = await core.publishing.confirm(actor, confirmInput(versionId));

    expect(
      await errorOf(
        core.promotion.recordStoreClick({
          entryCode: binding.entryCode,
          platform: "ios",
          actionKey: "action-0001",
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });
    expect(await core.promotion.listClicks(actor, task.id)).toEqual([]);
  });
});

describe("官方商店数据", () => {
  it("已核验的报告要带统计窗口、来源和证据；待回传只记状态，指标一律留空", async () => {
    const { actor, task } = await promotionTask();
    const base = { requestId: randomUUID(), taskId: task.id };

    expect(
      await errorOf(
        core.promotion.saveStoreReport(actor, { ...base, ...REPORT, evidenceUrl: undefined, note: "" }),
      ),
    ).toMatchObject({ code: "VALIDATION" });
    expect(
      await errorOf(core.promotion.saveStoreReport(actor, { ...base, ...REPORT, status: undefined })),
    ).toMatchObject({ code: "VALIDATION" });

    const pending = await core.promotion.saveStoreReport(actor, {
      ...base,
      platform: "ios",
      pending: true,
      installs: 99,
    });
    expect(pending.reports.ios).toMatchObject({ status: "pending", storeVisits: null, installs: null });
  });

  it("同一业务键只留一份有效结果：重复报告更新并保留历史，不相加", async () => {
    const { actor, task } = await promotionTask();
    const input = { requestId: randomUUID(), taskId: task.id, ...REPORT };
    const rows = async () => getDb().select({ active: storeReportTable.active }).from(storeReportTable);

    const first = await core.promotion.saveStoreReport(actor, input);
    expect(first.reports.ios).toMatchObject({ status: "verified", storeVisits: 18, installs: 6 });
    // 同一请求重复提交：返回同一份，不多出一条。
    await core.promotion.saveStoreReport(actor, input);
    expect(await rows()).toHaveLength(1);

    // 新报告替换同一业务键的旧报告：两份都留着，只有一份有效，数值不相加。
    const second = await core.promotion.saveStoreReport(actor, {
      ...input,
      requestId: randomUUID(),
      installs: 7,
    });
    expect(second.reports.ios).toMatchObject({
      installs: 7,
      window: { start: "2026-12-03", end: "2026-12-03" },
    });
    const replaced = await rows();
    expect(replaced).toHaveLength(2);
    expect(replaced.filter((row) => row.active)).toHaveLength(1);

    // 换一个统计窗口是另一份结果：两份都有效；展示时优先取覆盖统计那一天的，不相加。
    const today = businessDayWindow(new Date()).day;
    const covering = await core.promotion.saveStoreReport(actor, {
      ...input,
      requestId: randomUUID(),
      windowStart: today,
      windowEnd: today,
      installs: 9,
    });
    expect(covering.reports.ios).toMatchObject({ installs: 9, window: { start: today } });
    const coexisting = await rows();
    expect(coexisting.filter((row) => row.active)).toHaveLength(2);

    // 未核验的报告不能盖掉同一天已经核验过的结果。
    expect(
      await errorOf(
        core.promotion.saveStoreReport(actor, { ...input, requestId: randomUUID(), pending: true }),
      ),
    ).toMatchObject({ code: "CONFLICT" });
  });

  it("官方报告的窗口时区要是有效的时区名，写错的不能登记", async () => {
    const { actor, task } = await promotionTask();
    expect(
      await errorOf(
        core.promotion.saveStoreReport(actor, {
          requestId: randomUUID(),
          taskId: task.id,
          ...REPORT,
          windowTimezone: "Mars/Olympus",
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });
  });

  it("在共用主页汇总里登记的是活动级结果，不记到单篇帖子", async () => {
    const { actor, task } = await promotionTask();

    await core.promotion.saveStoreReport(actor, {
      requestId: randomUUID(),
      taskId: task.id,
      ...REPORT,
      campaign: true,
    });

    expect(await core.promotion.getFunnel(actor, task.id)).toMatchObject({ reports: { ios: null } });
    expect(await core.promotion.getOverview(actor, {})).toMatchObject({
      reports: { ios: { status: "verified", installs: 6, attribution: "campaign" } },
    });
  });

  it("别人的任务不能登记；普通内容任务没有商店数据可登记", async () => {
    const { actor, task } = await promotionTask();
    expect(
      await errorOf(
        core.promotion.saveStoreReport(actorOf(carol), {
          requestId: randomUUID(),
          taskId: task.id,
          ...REPORT,
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });

    const plain = await draftWithImage(core, getDb(), actor, "Plain post", assetId);
    const plainTask = await core.publishing.confirm(actor, confirmInput(plain.versionId));
    expect(await core.promotion.getFunnel(actor, plainTask.id)).toBeNull();
    expect(
      await errorOf(
        core.promotion.saveStoreReport(actor, { requestId: randomUUID(), taskId: plainTask.id, ...REPORT }),
      ),
    ).toMatchObject({ code: "CONFLICT" });
  });
});

describe("推广漏斗与运营总览", () => {
  it("漏斗按发布当天的上海自然日统计链路动作，并带上官方结果和分段验收", async () => {
    const { actor, task, binding } = await promotionTask();

    const empty = await core.promotion.getFunnel(actor, task.id);
    expect(empty).toMatchObject({
      window: { day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      entryVisits: 0,
      arrivals: 0,
      reports: { ios: null, android: null },
      acceptance: { jump: "pending", downloads: "pending" },
    });

    await core.promotion.recordEntryVisit({ entryCode: binding.entryCode });
    await core.promotion.recordArrival({ entryCode: binding.entryCode, sessionKey: "session-0001" });
    await core.promotion.recordStoreClick({
      entryCode: binding.entryCode,
      platform: "ios",
      actionKey: "action-0001",
    });
    expect(await core.promotion.getFunnel(actor, task.id)).toMatchObject({
      entryVisits: 1,
      arrivals: 1,
      storeClicks: { ios: 1, android: 0 },
      acceptance: { jump: "verified", downloads: "pending" },
    });
    expect((await core.promotion.listClicks(actor, task.id)).map((event) => event.kind)).toEqual([
      "store_click",
      "landing_arrival",
      "entry_visit",
    ]);

    await core.promotion.saveStoreReport(actor, { requestId: randomUUID(), taskId: task.id, ...REPORT });
    await core.promotion.saveStoreReport(actor, {
      requestId: randomUUID(),
      taskId: task.id,
      ...REPORT,
      platform: "android",
      installs: 0,
    });
    // Android 的官方真实零照实显示，不隐藏；两端都有核验过的结果才算下载归因已验收。
    expect(await core.promotion.getFunnel(actor, task.id)).toMatchObject({
      acceptance: { downloads: "verified" },
      reports: { ios: { installs: 6 }, android: { installs: 0 } },
    });
  });

  it("从独立帖子任务切到共用主页汇总：只看共用入口和活动级结果，不分摊给帖子", async () => {
    const { actor, task, binding } = await promotionTask();
    const shared = await promotionTask("shared_home");

    await core.promotion.recordEntryVisit({ entryCode: binding.entryCode });
    await core.promotion.recordArrival({ entryCode: "CAMP-APP-US", sessionKey: "session-0001" });
    await core.promotion.recordStoreClick({
      entryCode: "CAMP-APP-US",
      platform: "android",
      actionKey: "action-0001",
    });
    await core.promotion.saveStoreReport(actor, {
      requestId: randomUUID(),
      taskId: shared.task.id,
      ...REPORT,
    });

    const summary = await core.promotion.getCampaignFunnel(actor, task.id);
    expect(summary).toMatchObject({
      task: { id: task.id },
      entryCode: "CAMP-APP-US",
      // 独立帖子自己的入口访问不算在共用主页汇总里
      entryVisits: 0,
      arrivals: 1,
      storeClicks: { ios: 0, android: 1 },
      reports: { ios: { status: "verified", attribution: "campaign", installs: 6 }, android: null },
      acceptance: { jump: "verified", downloads: "pending" },
    });
    expect(summary.tasks.map((item) => item.id).sort()).toEqual([task.id, shared.task.id].sort());
    // 汇总里的跳转记录只列共用入口自己的，独立帖子的入口访问不在里面。
    expect(summary.events.map((event) => event.kind)).toEqual(["store_click", "landing_arrival"]);

    const plain = await draftWithImage(core, getDb(), actor, "Plain post", assetId);
    const plainTask = await core.publishing.confirm(actor, confirmInput(plain.versionId));
    expect(await errorOf(core.promotion.getCampaignFunnel(actor, plainTask.id))).toMatchObject({
      code: "CONFLICT",
    });
    expect(await errorOf(core.promotion.getCampaignFunnel(actorOf(carol), task.id))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await errorOf(core.promotion.getCampaignFunnel(actorOf(bob), task.id))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("运营总览汇总全部入口当天的过程指标和活动级官方结果；没有发帖资格的员工不能看", async () => {
    const { actor, task } = await promotionTask("shared_home");

    await core.promotion.recordArrival({ entryCode: "CAMP-APP-US", sessionKey: "session-0001" });
    await core.promotion.recordStoreClick({
      entryCode: "CAMP-APP-US",
      platform: "ios",
      actionKey: "action-0001",
    });
    await core.promotion.saveStoreReport(actor, { requestId: randomUUID(), taskId: task.id, ...REPORT });

    // 总览上的跳转记录是活动级的：所有引用这个活动的入口一起列出，新的在前。
    expect((await core.promotion.listCampaignClicks(actor)).map((event) => event.kind)).toEqual([
      "store_click",
      "landing_arrival",
    ]);
    expect(await errorOf(core.promotion.listCampaignClicks(actorOf(bob)))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await core.promotion.getOverview(actor, {})).toMatchObject({
      config: { campaignCode: "CAMP-APP-US" },
      arrivals: 1,
      storeClicks: { ios: 1, android: 0 },
      reports: { ios: { status: "verified", installs: 6 }, android: null },
    });
    expect(await errorOf(core.promotion.getOverview(actorOf(bob), {}))).toMatchObject({ code: "FORBIDDEN" });
  });
});
