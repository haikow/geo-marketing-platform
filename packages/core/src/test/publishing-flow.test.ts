// 确认发布与人工办理的完整流程（PRD 3.4.7 / 4.3 / 4.4 /“发布安全”）。
import { randomUUID } from "node:crypto";
import {
  assetTable,
  confirmationTable,
  getDb,
  publishPlanTable,
  publishTaskTable,
  receiptTable,
} from "@geo-platform/db";
import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor, Core, EmployeeView } from "../index.ts";
import {
  actorOf,
  confirmInput,
  createAssetFixture,
  createEmployee,
  createTestCore,
  errorOf,
  FULL_CHECKLIST,
  draftWithImage as makeDraftWithImage,
  receiptInput,
  seedCatalogForTest,
} from "./helpers.ts";

let core: Core;
let alice: EmployeeView;
let bob: EmployeeView;
let carol: EmployeeView;
let assetId: string;

const checklist = FULL_CHECKLIST;

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
  bob = await createEmployee(core, { username: "bob" });
  // 另一位有发帖资格的员工：她有权限，但稿件不是她的。
  carol = await createEmployee(core, { username: "carol", postingEligible: true });
  assetId = await createAssetFixture(getDb());
});

/** 建一篇带一张图片的稿件。省略 actor 时按员工本人在页面上操作。 */
const draftWithImage = (title: string, actor: Actor = actorOf(alice)) =>
  makeDraftWithImage(core, getDb(), actor, title, assetId);

const confirm = (versionId: string, actor: Actor = actorOf(alice), extra: Record<string, unknown> = {}) =>
  core.publishing.confirm(actor, confirmInput(versionId, extra));

const operate = (taskId: string, input: Record<string, unknown>, actor: Actor = actorOf(alice)) =>
  core.publishing.operateTask(actor, taskId, input);

const receipt = receiptInput;

describe("确认发布", () => {
  it("人工稿确认后：版本锁定，建立计划与“待人工发布”的任务，确认与审计分别留痕", async () => {
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage("Launch day");
    const requestId = randomUUID();

    const task = await confirm(versionId, actor, { requestId });

    expect(task).toMatchObject({
      status: "pending_manual",
      publishMode: "manual",
      contentId: detail.id,
      contentCode: "CT-1001",
      versionId,
      sourceType: "manual",
      localDate: null,
      localTime: null,
      timezone: "America/New_York",
      receipt: null,
    });
    expect(task.code).toMatch(/^PUB-\d{4}$/);
    expect(task.events.map((event) => event.event)).toEqual(["dispatch"]);

    // 版本被锁定；稿件进入“待发布”，首页计数随之变化。
    const after = await core.content.getContentDetail(actor, detail.id);
    expect(after.currentVersion).toMatchObject({ id: versionId, status: "confirmed" });
    expect(after).toMatchObject({ displayStatus: "pending_publish", displayHint: "manual_ready" });
    expect((await core.content.listContents(actor, {})).counters).toMatchObject({
      total: 1,
      pendingPublish: 1,
    });

    // 人工稿没有 AI 确认，只有风险核验与计划确认两条；计划保存了幂等键与确认快照。
    const confirmations = await getDb()
      .select({ objectType: confirmationTable.objectType, snapshot: confirmationTable.snapshot })
      .from(confirmationTable)
      .orderBy(asc(confirmationTable.createdAt));
    expect(confirmations.map((row) => row.objectType)).toEqual(["risk", "plan"]);
    expect(confirmations[1]?.snapshot).toMatchObject({
      body: "A caption with an image.",
      publishMode: "manual",
    });
    const [plan] = await getDb().select().from(publishPlanTable);
    expect(plan).toMatchObject({
      scheduleType: "now",
      requestId,
      status: "confirmed",
      publishMode: "manual",
    });
  });

  it("AI 稿确认时另记一条 AI 确认；确认前它在“待确认”，确认后才进入待发布", async () => {
    const bot: Actor = {
      userId: alice.id,
      via: "api",
      scopes: ["content:read", "content:write"],
      tokenId: "bot",
    };
    const { detail, versionId } = await draftWithImage("AI written", bot);
    expect(detail.displayHint).toBe("ai_unconfirmed");

    const task = await confirm(versionId);

    expect(task.sourceType).toBe("ai");
    expect(task.status).toBe("pending_manual");
    const confirmations = await getDb()
      .select({ objectType: confirmationTable.objectType, checklist: confirmationTable.checklist })
      .from(confirmationTable)
      .orderBy(asc(confirmationTable.createdAt));
    expect(confirmations.map((row) => row.objectType)).toEqual(["ai", "risk", "plan"]);
    expect(confirmations[0]?.checklist).toMatchObject({ adopted: true, copyReviewed: true });
    expect((await core.content.listContents(actorOf(alice), {})).counters).toMatchObject({
      pendingConfirmation: 0,
      pendingPublish: 1,
    });
  });

  it("发布前检查由服务端执行，不能靠勾选豁免：没有图片、素材停用、清单没勾全都会被拦下", async () => {
    const actor = actorOf(alice);
    const bare = await core.content.saveDraft(actor, { title: "No image", body: "Text only." });
    await expect(await errorOf(confirm(bare.currentVersion?.id ?? ""))).toMatchObject({
      code: "VALIDATION",
      message: "请至少选择一张图片",
    });

    const { versionId } = await draftWithImage("With image");
    await expect(
      await errorOf(confirm(versionId, actor, { checklist: { ...checklist, factsReviewed: false } })),
    ).toMatchObject({ code: "VALIDATION", message: "请先核对关键事实" });
    await expect(
      await errorOf(confirm(versionId, actor, { checklist: { copyReviewed: true } })),
    ).toMatchObject({ code: "VALIDATION" });

    await getDb().update(assetTable).set({ status: "disabled" }).where(eq(assetTable.id, assetId));
    await expect(await errorOf(confirm(versionId))).toMatchObject({ code: "LICENSE_INVALID" });
    // 被拦下的稿件仍是草稿，没有建立任何计划。
    expect(await getDb().select().from(publishPlanTable)).toHaveLength(0);
    expect(
      (
        await core.content.getContentDetail(
          actor,
          (await core.content.listContents(actor, {})).items[0]?.id ?? "",
        )
      ).displayStatus,
    ).toBe("draft");
  });

  it("只有具备发帖资格的员工本人能确认；没有资格的员工和默认的 bot 令牌都不行", async () => {
    const bot: Actor = {
      userId: alice.id,
      via: "mcp",
      scopes: ["content:read", "content:write"],
      tokenId: "bot",
    };
    const { versionId } = await draftWithImage("Permissions", bot);

    await expect(await errorOf(confirm(versionId, actorOf(bob)))).toMatchObject({ code: "FORBIDDEN" });
    await expect(await errorOf(confirm(versionId, bot))).toMatchObject({
      code: "FORBIDDEN",
      message: "当前身份没有“确认发布计划”的权限",
    });
    // 有发帖资格的员工通过令牌写入的稿子，由员工本人确认。
    expect((await confirm(versionId)).status).toBe("pending_manual");
  });

  it("同一个 requestId 重复或并发提交只建一个计划；再次确认会替代还没开始的旧任务", async () => {
    const { detail, versionId } = await draftWithImage("Once");
    const requestId = randomUUID();

    const results = await Promise.all(
      Array.from({ length: 5 }, () => confirm(versionId, actorOf(alice), { requestId })),
    );
    expect(new Set(results.map((task) => task.id)).size).toBe(1);
    expect(await getDb().select().from(publishPlanTable)).toHaveLength(1);
    expect(results[0]?.events.map((event) => event.event)).toEqual(["dispatch"]);

    // 换一个 requestId 再确认（例如改时间）：旧任务被替代，新任务指向它。
    const again = await confirm(versionId, actorOf(alice), {
      schedule: { type: "at", localDate: "2030-06-01", localTime: "09:00" },
    });
    expect(again.id).not.toBe(results[0]?.id);
    expect(again).toMatchObject({ localDate: "2030-06-01", localTime: "09:00", status: "pending_manual" });
    expect((await core.publishing.getTask(actorOf(alice), results[0]?.id ?? "")).status).toBe("superseded");
    const [row] = await getDb()
      .select({ supersedesTaskId: publishTaskTable.supersedesTaskId })
      .from(publishTaskTable)
      .where(eq(publishTaskTable.id, again.id));
    expect(row?.supersedesTaskId).toBe(results[0]?.id);
    // 稿件只有一条有效任务，仍是待发布。
    expect((await core.content.getContentDetail(actorOf(alice), detail.id)).displayStatus).toBe(
      "pending_publish",
    );
  });

  it("只能确认当前版本；别人的稿件查不到", async () => {
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage("v1");
    await confirm(versionId);

    // 已锁定的版本改稿会新建版本，旧版本不能再确认。
    const edited = await core.content.saveDraft(actor, {
      contentId: detail.id,
      baseVersionId: versionId,
      body: "Edited after confirmation.",
    });
    // 人工稿改稿后的新版本是草稿，需要重新确认才能发布。
    expect(edited.currentVersion).toMatchObject({ versionNo: 2, status: "draft" });
    await expect(await errorOf(confirm(versionId))).toMatchObject({ code: "CONFLICT" });
    await expect(await errorOf(confirm(versionId, actorOf(carol)))).toMatchObject({
      code: "NOT_FOUND",
      message: "稿件不存在或无权访问",
    });
    await expect(await errorOf(confirm(randomUUID()))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("自动发帖未获准时不能选自动方式", async () => {
    const { versionId } = await draftWithImage("API mode");

    await expect(await errorOf(confirm(versionId, actorOf(alice), { publishMode: "api" }))).toMatchObject({
      code: "API_NOT_ADMITTED",
      details: { apiStatus: "pending" },
    });
  });

  it("定时发布按账号所在地的时间换算；过去、不存在或有歧义的时间会被拒绝", async () => {
    const { versionId } = await draftWithImage("Scheduled");
    const at = (localDate: string, localTime: string, ambiguity?: "earlier" | "later") => ({
      schedule: { type: "at", localDate, localTime, ...(ambiguity ? { ambiguity } : {}) },
    });

    // 纽约 2030-06-01 09:00 是夏令时（UTC-4）。
    const summer = await confirm(versionId, actorOf(alice), at("2030-06-01", "09:00"));
    expect(summer.scheduledAt.toISOString()).toBe("2030-06-01T13:00:00.000Z");
    expect(summer).toMatchObject({ localDate: "2030-06-01", localTime: "09:00" });

    await expect(await errorOf(confirm(versionId, actorOf(alice), at("2020-01-01", "10:00")))).toMatchObject({
      code: "VALIDATION",
      message: "计划时间已经过去，请重新选择",
    });
    // 2030-03-10 02:30：夏令时开始，时钟从 2 点拨到 3 点，这个当地时间不存在。
    await expect(await errorOf(confirm(versionId, actorOf(alice), at("2030-03-10", "02:30")))).toMatchObject({
      code: "VALIDATION",
      message: "这个当地时间不存在（可能是夏令时切换），请换一个时间",
    });
    // 2030-11-03 01:30：夏令时结束，这个当地时间出现两次，必须明确选哪一个。
    const ambiguous = await errorOf(confirm(versionId, actorOf(alice), at("2030-11-03", "01:30")));
    expect(ambiguous).toMatchObject({ code: "VALIDATION", details: { kind: "ambiguous" } });
    expect(
      (
        await confirm(versionId, actorOf(alice), at("2030-11-03", "01:30", "earlier"))
      ).scheduledAt.toISOString(),
    ).toBe("2030-11-03T05:30:00.000Z");
    expect(
      (
        await confirm(versionId, actorOf(alice), at("2030-11-03", "01:30", "later"))
      ).scheduledAt.toISOString(),
    ).toBe("2030-11-03T06:30:00.000Z");
    // 日期不存在（2 月 30 日）同样不合法。
    await expect(await errorOf(confirm(versionId, actorOf(alice), at("2030-02-30", "10:00")))).toMatchObject({
      code: "VALIDATION",
    });
  });
});

describe("人工办理发布任务", () => {
  it("开始办理 → 登记原帖回执 → 成功；稿件变为已发布并计入首页", async () => {
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage("Manual flow");
    const task = await confirm(versionId);

    const started = await operate(task.id, { action: "start" });
    expect(started.status).toBe("reconciling");
    expect(started.startedAt).not.toBeNull();
    expect(await core.content.getContentDetail(actor, detail.id)).toMatchObject({
      displayStatus: "publishing",
      displayHint: "result_unknown",
    });

    const done = await operate(task.id, receipt("https://www.instagram.com/p/ABC123/"));
    expect(done.status).toBe("succeeded");
    expect(done.receipt?.postUrl).toBe("https://www.instagram.com/p/ABC123");
    expect(done.events.map((event) => `${event.event}:${event.toStatus}`)).toEqual([
      "dispatch:pending_manual",
      "start_manual:reconciling",
      "reconcile_published:succeeded",
    ]);
    const [stored] = await getDb().select().from(receiptTable);
    expect(stored).toMatchObject({
      taskId: task.id,
      dedupKey: "https://www.instagram.com/p/ABC123",
      status: "valid",
    });
    expect(await core.content.getContentDetail(actor, detail.id)).toMatchObject({
      displayStatus: "published",
      displayHint: null,
      hasPublishedHistory: true,
    });
    expect((await core.content.listContents(actor, {})).counters).toMatchObject({
      published: 1,
      pendingPublish: 0,
    });
  });

  it("没点“开始办理”也能直接登记回执，流水里补记办理过程", async () => {
    const { versionId } = await draftWithImage("Direct receipt");
    const task = await confirm(versionId);

    const done = await operate(task.id, receipt("https://www.instagram.com/p/XYZ789/"));

    expect(done.status).toBe("succeeded");
    expect(done.events.map((event) => event.event)).toEqual([
      "dispatch",
      "start_manual",
      "reconcile_published",
    ]);
  });

  it("已发的回执不能覆盖：同一个帖子不能登记两次，成功的任务不能再登记或取消", async () => {
    const first = await draftWithImage("First");
    const second = await draftWithImage("Second");
    const taskA = await confirm(first.versionId);
    const taskB = await confirm(second.versionId);
    const url = "https://www.instagram.com/p/SAME001/";

    expect((await operate(taskA.id, receipt(url))).status).toBe("succeeded");
    // 另一个任务登记同一个帖子：无论链接末尾有没有斜杠，都认得出是同一篇。
    await expect(
      await errorOf(operate(taskB.id, receipt("https://www.instagram.com/p/SAME001"))),
    ).toMatchObject({
      code: "CONFLICT",
      message: "原帖账号不符或链接已被其他回执使用。保留填写，复核后再提交。",
      details: { reason: "duplicate" },
    });
    expect((await core.publishing.getTask(actorOf(alice), taskB.id)).status).toBe("pending_manual");
    expect(await getDb().select().from(receiptTable)).toHaveLength(1);

    await expect(
      await errorOf(operate(taskA.id, receipt("https://www.instagram.com/p/OTHER01/"))),
    ).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    await expect(await errorOf(operate(taskA.id, { action: "cancel" }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    // 发布时间不能写在未来。
    await expect(
      await errorOf(
        operate(taskB.id, { action: "record_receipt", postUrl: url, actualAt: "2099-01-01T00:00:00.000Z" }),
      ),
    ).toMatchObject({ code: "VALIDATION", message: "发布时间不能晚于当前时间" });
  });

  it("对账：确认未发回到待发布；仍未知则保持待对账并留下说明", async () => {
    const { detail, versionId } = await draftWithImage("Reconcile");
    const task = await confirm(versionId);

    await operate(task.id, { action: "start" });
    expect(
      (await operate(task.id, { action: "not_published", reason: "账号登录出了问题，没有发出去" })).status,
    ).toBe("pending_manual");
    expect((await core.content.getContentDetail(actorOf(alice), detail.id)).displayStatus).toBe(
      "pending_publish",
    );

    await operate(task.id, { action: "start" });
    const unknown = await operate(task.id, {
      action: "still_unknown",
      reason: "发帖时网络断开，需要去后台确认",
    });
    expect(unknown.status).toBe("reconciling");
    expect(unknown.events.at(-1)).toMatchObject({
      event: "reconcile_unknown",
      fromStatus: "reconciling",
      toStatus: "reconciling",
      reason: "发帖时网络断开，需要去后台确认",
    });
    // 结果未明时不能直接取消，必须先对账。
    await expect(await errorOf(operate(task.id, { action: "cancel" }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    expect(await errorOf(operate(task.id, { action: "still_unknown", reason: "" }))).toMatchObject({
      code: "VALIDATION",
    });
  });

  it("取消尚未开始的任务后可以重新确认发布", async () => {
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage("Cancel");
    const task = await confirm(versionId);

    expect((await operate(task.id, { action: "cancel", reason: "这次不发了" })).status).toBe("cancelled");
    expect(await core.content.getContentDetail(actor, detail.id)).toMatchObject({
      displayStatus: "cancelled",
    });

    const again = await confirm(versionId);
    expect(again.id).not.toBe(task.id);
    expect(again.status).toBe("pending_manual");
    expect(await core.content.getContentDetail(actor, detail.id)).toMatchObject({
      displayStatus: "pending_publish",
    });
  });

  it("恢复暂停任务前会复查：账号资格恢复后可以恢复；稿件已有新版本时不能恢复", async () => {
    const actor = actorOf(alice);
    const { detail, versionId } = await draftWithImage("Resume");
    const task = await confirm(versionId);

    // 失去发帖资格：未开始的任务被暂停；恢复资格后可以恢复任务。
    await core.identity.setPostingEligible(alice.id, false);
    expect((await core.publishing.getTask(systemActorWithAdmin(), task.id)).status).toBe("paused");
    await core.identity.setPostingEligible(alice.id, true);
    expect((await operate(task.id, { action: "resume" })).status).toBe("pending_manual");

    // 改稿后旧任务再次被暂停，这时旧版本已不是当前版本，不能恢复。
    const edited = await core.content.saveDraft(actor, {
      contentId: detail.id,
      baseVersionId: versionId,
      body: "Changed again.",
    });
    expect((await core.publishing.getTask(actor, task.id)).status).toBe("paused");
    void edited;
    await expect(await errorOf(operate(task.id, { action: "resume" }))).toMatchObject({
      code: "INVALID_TRANSITION",
      message: "复查未通过：稿件已有更新的版本，请重新确认发布",
    });
  });

  it("别人的任务查不到，也不能操作", async () => {
    const { versionId } = await draftWithImage("Private");
    const task = await confirm(versionId);

    await expect(await errorOf(core.publishing.getTask(actorOf(carol), task.id))).toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(await errorOf(operate(task.id, { action: "cancel" }, actorOf(carol)))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await core.publishing.listTasks(actorOf(carol), {})).items).toHaveLength(0);
    // 没有发帖资格的员工连任务列表都读不了。
    await expect(await errorOf(core.publishing.listTasks(actorOf(bob), {}))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await core.publishing.listTasks(actorOf(alice), {})).items.map((item) => item.id)).toEqual([
      task.id,
    ]);
    expect((await core.publishing.listTasks(actorOf(alice), { tab: "succeeded" })).items).toHaveLength(0);
  });
});

/** 没有发帖资格的员工读不了任务；这里用系统身份查看暂停后的状态。 */
function systemActorWithAdmin(): Actor {
  return { userId: "system", via: "system", scopes: ["publish:confirm", "admin"] };
}
