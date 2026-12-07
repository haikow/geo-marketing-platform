// GEO 监测优化（PRD 3.6；交互原型 05）：手工登记搜索基线与回答基线、同口径复查、优化建议与执行证据。
import { randomUUID } from "node:crypto";
import { businessDayWindow } from "@geo-platform/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { Core, EmployeeView } from "../index.ts";
import { actorOf, createEmployee, createTestCore, errorOf, seedCatalogForTest } from "./helpers.ts";

let core: Core;
let alice: EmployeeView;
let bob: EmployeeView;

/** 上海时间 21:00，即 UTC 13:00 */
const OBSERVED = { localDate: "2026-12-01", localTime: "21:00" };
/** 上海时间次日 11:00，即 UTC 03:00 */
const LATER = { localDate: "2026-12-02", localTime: "11:00" };

const SEO_BASELINE = {
  query: "aigutta wearable ai",
  siteUrl: "https://aigutta.example/",
  source: "Google",
  kind: "manual_observation" as const,
  observedAt: OBSERVED,
  evidenceUrl: "https://aigutta.example/serp",
  evidenceText: "Saw the product page listed on the first screen.",
  observation: "已检查目标页面",
  suggestion: "补充可核验的产品事实和使用场景。",
};

const GEO_BASELINE = {
  question: "How to capture meeting notes hands-free?",
  conditions: "美国 · en-US · 新会话",
  entry: "联网问答入口",
  entryVersion: "演示入口版本",
  observedAt: OBSERVED,
  evidenceUrl: "https://aigutta.example/answer",
  answerText: "No AIGUTTA mention in this response.",
  status: "valid" as const,
  mentioned: "no" as const,
  citations: [] as string[],
  suggestion: "补充可核验的产品事实和使用场景。",
};

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice" });
  bob = await createEmployee(core, { username: "bob" });
});

/** 上海时间的明天 */
function tomorrow(): string {
  return businessDayWindow(new Date(Date.now() + 86_400_000)).day;
}

describe("SEO 搜索证据", () => {
  it("登记搜索基线：建立重点查询和一条基线证据，观察时间按上海时间保存，优化建议跟着这条基线", async () => {
    const view = await core.geo.registerSeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...SEO_BASELINE,
    });

    expect(view).toMatchObject({
      scope: "seo",
      code: expect.stringMatching(/^SEO-\d+$/),
      title: "aigutta wearable ai",
      source: "Google",
      siteUrl: "https://aigutta.example/",
      kind: "manual_observation",
      status: "not_rechecked",
      pending: null,
      rechecks: [],
    });
    expect(view.baseline).toMatchObject({
      phase: "baseline",
      observedAt: new Date("2026-12-01T13:00:00Z"),
      evidenceUrl: "https://aigutta.example/serp",
      evidenceText: SEO_BASELINE.evidenceText,
      observation: "已检查目标页面",
    });
    expect(view.note?.note).toBe("补充可核验的产品事实和使用场景。");
    expect((await core.geo.listEvidence(actorOf(alice), "seo")).map((item) => item.id)).toEqual([view.id]);
  });

  it("同一请求重复提交返回同一条记录；别人的记录查不到", async () => {
    const requestId = randomUUID();
    const first = await core.geo.registerSeoBaseline(actorOf(alice), { requestId, ...SEO_BASELINE });
    const second = await core.geo.registerSeoBaseline(actorOf(alice), { requestId, ...SEO_BASELINE });

    expect(second.id).toBe(first.id);
    expect(await core.geo.listEvidence(actorOf(alice), "seo")).toHaveLength(1);
    expect(await core.geo.listEvidence(actorOf(bob), "seo")).toEqual([]);
    expect(await errorOf(core.geo.getEvidence(actorOf(bob), { scope: "seo", id: first.id }))).toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("同口径复查沿用基线的查询、来源和类型，复查后状态变为已复查", async () => {
    const baseline = await core.geo.registerSeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...SEO_BASELINE,
    });

    const view = await core.geo.recheckSeo(actorOf(alice), {
      requestId: randomUUID(),
      baselineId: baseline.baseline.id,
      observedAt: LATER,
      evidenceText: "The page now appears with the new product description.",
      observation: "同口径复查完成",
    });

    expect(view.status).toBe("rechecked");
    expect(view.rechecks).toHaveLength(1);
    expect(view.rechecks[0]).toMatchObject({
      phase: "recheck",
      kind: baseline.kind,
      source: "Google",
      observedAt: new Date("2026-12-02T03:00:00Z"),
      observation: "同口径复查完成",
    });
  });

  it("数据没更新：标为待复测并记下原因和下次日期；登记复查后清除。下次日期不能不晚于今天", async () => {
    const baseline = await core.geo.registerSeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...SEO_BASELINE,
    });
    const ref = { scope: "seo" as const, id: baseline.id };

    expect(
      await errorOf(
        core.geo.deferSeoRecheck(actorOf(alice), {
          baselineId: baseline.baseline.id,
          reason: "搜索结果还没刷新",
          nextRecheckDate: businessDayWindow(new Date()).day,
        }),
      ),
    ).toMatchObject({ code: "VALIDATION" });

    const pending = await core.geo.deferSeoRecheck(actorOf(alice), {
      baselineId: baseline.baseline.id,
      reason: "搜索结果还没刷新",
      nextRecheckDate: tomorrow(),
    });
    expect(pending.status).toBe("pending_recheck");
    expect(pending.pending).toEqual({ reason: "搜索结果还没刷新", nextRecheckDate: tomorrow() });
    expect((await core.geo.getEvidence(actorOf(alice), ref)).status).toBe("pending_recheck");

    await core.geo.recheckSeo(actorOf(alice), {
      requestId: randomUUID(),
      baselineId: baseline.baseline.id,
      observedAt: LATER,
      evidenceText: "Fresh search result.",
      observation: "已复查",
    });
    const after = await core.geo.getEvidence(actorOf(alice), ref);
    expect(after).toMatchObject({ status: "rechecked", pending: null });
  });

  it("没有登记资格的身份不能登记，也读不到证据", async () => {
    const viewer = { ...actorOf(alice), scopes: ["geo:read" as const] };

    expect(
      await errorOf(core.geo.registerSeoBaseline(viewer, { requestId: randomUUID(), ...SEO_BASELINE })),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(await errorOf(core.geo.listEvidence({ ...actorOf(alice), scopes: [] }, "seo"))).toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("GEO 回答证据", () => {
  it("登记回答基线：一条有效回答、未提及品牌，汇总如实显示；没有复查时本期为空并提示样本不足", async () => {
    const view = await core.geo.registerGeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...GEO_BASELINE,
    });

    expect(view).toMatchObject({
      scope: "geo",
      code: expect.stringMatching(/^GEO-\d+$/),
      title: GEO_BASELINE.question,
      source: "联网问答入口",
      status: "not_rechecked",
      rechecks: [],
    });
    expect(view.baseline).toMatchObject({
      phase: "baseline",
      entryVersion: "演示入口版本",
      conditions: "美国 · en-US · 新会话",
      observedAt: new Date("2026-12-01T13:00:00Z"),
      status: "valid",
      mentioned: "no",
    });
    expect(view.summary).toEqual({
      questionCount: 1,
      baselineValid: 1,
      baselineMentions: 0,
      // 真实的零就是 0%，不是「—」。
      baselineRate: 0,
      currentValid: 0,
      currentMentions: 0,
      currentRate: null,
      delta: null,
      comparable: false,
      insufficient: true,
    });
  });

  it("同口径复查且本期提及：差值是本期减基线；本期没有有效回答时本期提及率和差值都为空", async () => {
    const baseline = await core.geo.registerGeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...GEO_BASELINE,
    });
    const same = {
      conditions: GEO_BASELINE.conditions,
      entry: GEO_BASELINE.entry,
      entryVersion: GEO_BASELINE.entryVersion,
    };

    const mentioned = await core.geo.recheckGeo(actorOf(alice), {
      requestId: randomUUID(),
      baselineId: baseline.baseline.id,
      observedAt: LATER,
      ...same,
      answerText: "AIGUTTA Pendant is one option for hands-free notes.",
      status: "valid",
      mentioned: "yes",
    });
    expect(mentioned.status).toBe("rechecked");
    expect(mentioned.summary).toMatchObject({
      comparable: true,
      currentRate: 1,
      delta: 1,
      insufficient: true,
    });

    const none = await core.geo.recheckGeo(actorOf(alice), {
      requestId: randomUUID(),
      baselineId: baseline.baseline.id,
      observedAt: LATER,
      ...same,
      status: "not_triggered",
      mentioned: "unknown",
    });
    expect(none.rechecks).toHaveLength(2);
    expect(none.summary).toMatchObject({ comparable: true, currentValid: 0, currentRate: null, delta: null });
  });

  it("换了采样条件就不可比：不计算差值，状态显示不可比", async () => {
    const baseline = await core.geo.registerGeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...GEO_BASELINE,
    });

    const view = await core.geo.recheckGeo(actorOf(alice), {
      requestId: randomUUID(),
      baselineId: baseline.baseline.id,
      observedAt: LATER,
      conditions: "英国 · en-GB · 新会话",
      entry: GEO_BASELINE.entry,
      entryVersion: GEO_BASELINE.entryVersion,
      answerText: "AIGUTTA Pendant is mentioned.",
      status: "valid",
      mentioned: "yes",
    });

    expect(view.status).toBe("not_comparable");
    expect(view.summary).toMatchObject({ comparable: false, delta: null, baselineRate: 0, currentRate: 1 });
  });

  it("品牌词问题、不附原始回答的有效回答、没有有效回答却标注提及，都会被拒绝", async () => {
    const actor = actorOf(alice);
    const cases = [
      { question: "Is the AIGUTTA Pendant worth buying?" },
      { answerText: "" },
      { status: "failed" as const, answerText: "The entry refused to answer.", mentioned: "yes" as const },
    ];
    for (const overrides of cases) {
      expect(
        await errorOf(
          core.geo.registerGeoBaseline(actor, { requestId: randomUUID(), ...GEO_BASELINE, ...overrides }),
        ),
      ).toMatchObject({ code: "VALIDATION" });
    }
    expect(await core.geo.listEvidence(actor, "geo")).toEqual([]);
  });

  it("优化建议与执行证据：保存后可回查，再次保存更新同一条；不能关联别人的稿件", async () => {
    const actor = actorOf(alice);
    const baseline = await core.geo.registerGeoBaseline(actor, { requestId: randomUUID(), ...GEO_BASELINE });
    const mine = await core.content.saveDraft(actor, {
      requestId: randomUUID(),
      topic: "",
      title: "Hands-free notes",
      body: "A caption that adds the missing usage scenarios.",
    });
    const theirs = await core.content.saveDraft(actorOf(bob), {
      requestId: randomUUID(),
      topic: "",
      title: "Bob's draft",
      body: "Not Alice's draft.",
    });
    const input = {
      scope: "geo" as const,
      baselineId: baseline.id,
      note: "补充可核验的产品事实和使用场景。",
      execution: { description: "已发布一篇补充使用场景的帖子", contentId: theirs.id },
    };

    expect(
      await errorOf(core.geo.saveEvidenceNote(actor, { requestId: randomUUID(), ...input })),
    ).toMatchObject({ code: "NOT_FOUND" });

    const saved = await core.geo.saveEvidenceNote(actor, {
      requestId: randomUUID(),
      ...input,
      execution: { description: "已发布一篇补充使用场景的帖子", contentId: mine.id },
    });
    expect(saved.note).toMatchObject({
      note: "补充可核验的产品事实和使用场景。",
      execution: { description: "已发布一篇补充使用场景的帖子", contentId: mine.id, contentCode: mine.code },
    });

    const updated = await core.geo.saveEvidenceNote(actor, {
      requestId: randomUUID(),
      scope: "geo",
      baselineId: baseline.id,
      note: "改为补一张选型对比图。",
      execution: null,
    });
    expect(updated.note).toEqual({ note: "改为补一张选型对比图。", execution: null });
    // 别人看不到这条证据，也就不能替它保存建议：和证据不存在是同一种结果。
    expect(
      await errorOf(
        core.geo.saveEvidenceNote(actorOf(bob), {
          requestId: randomUUID(),
          scope: "geo",
          baselineId: baseline.id,
          note: "改别人的",
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
  });

  it("在新选题中引用：把证据变成一条不超过 300 字的摘要，并带上原始证据链接", async () => {
    const baseline = await core.geo.registerGeoBaseline(actorOf(alice), {
      requestId: randomUUID(),
      ...GEO_BASELINE,
      citations: ["https://aigutta.example/answer"],
    });

    const citation = await core.geo.getCitation(actorOf(alice), { scope: "geo", id: baseline.id });

    expect(citation).toEqual({
      scope: "geo",
      code: baseline.code,
      url: "https://aigutta.example/answer",
      summary: `${GEO_BASELINE.question} · 联网问答入口：有效回答，未提及品牌；引用：https://aigutta.example/answer`,
    });
    expect(
      await errorOf(core.geo.getCitation(actorOf(bob), { scope: "geo", id: baseline.id })),
    ).toMatchObject({ code: "NOT_FOUND" });
  });
});
