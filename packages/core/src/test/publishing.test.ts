import {
  auditLogTable,
  contentTable,
  getDb,
  publishTaskTable,
  receiptTable,
  taskEventTable,
} from "@geo-platform/db";
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Core, EmployeeView } from "../index.ts";
import {
  actorOf,
  applyTask,
  createEmployee,
  createTaskFixture,
  createTestCore,
  errorOf,
  seedCatalogForTest,
  type TaskFixture,
  taskIdOf,
} from "./helpers.ts";

let core: Core;
let alice: EmployeeView;

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
});

async function taskRow(fixture: TaskFixture) {
  const [row] = await getDb()
    .select({
      status: publishTaskTable.status,
      pauseReason: publishTaskTable.pauseReason,
      failureKind: publishTaskTable.failureKind,
      retryable: publishTaskTable.retryable,
    })
    .from(publishTaskTable)
    .where(eq(publishTaskTable.id, taskIdOf(fixture)));
  if (!row) throw new Error("任务不存在");
  return row;
}

async function eventsOf(fixture: TaskFixture) {
  const rows = await getDb()
    .select({ event: taskEventTable.event, from: taskEventTable.fromStatus, to: taskEventTable.toStatus })
    .from(taskEventTable)
    .where(eq(taskEventTable.taskId, taskIdOf(fixture)))
    .orderBy(asc(taskEventTable.id));
  return rows.map((row) => [row.event, row.from, row.to]);
}

const NOT_STARTED = { neverStartedOrConfirmedNotPublished: true };

describe("单账号任务状态机（PRD 4.4）", () => {
  it("API 任务：结果未知进入待对账，不能直接取消或重试；对账确认未发后才能取消", async () => {
    const db = getDb();
    const task = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });

    expect(await applyTask(db, task, "dispatch", { precheckPassed: true })).toMatchObject({
      to: "executing",
    });
    expect(await applyTask(db, task, "api_unknown")).toMatchObject({ to: "reconciling" });

    expect(await errorOf(applyTask(db, task, "cancel"))).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(await errorOf(applyTask(db, task, "retry", { retryableFailure: true }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    expect(await errorOf(applyTask(db, task, "api_failed", { confirmedNotPublished: true }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    expect(await errorOf(applyTask(db, task, "reconcile_not_published"))).toMatchObject({
      code: "INVALID_TRANSITION",
    });

    expect(
      await applyTask(db, task, "reconcile_not_published", { confirmedNotPublished: true }),
    ).toMatchObject({
      to: "pending",
    });
    expect(await applyTask(db, task, "cancel")).toMatchObject({ to: "cancelled" });

    expect(await eventsOf(task)).toEqual([
      ["dispatch", "pending", "executing"],
      ["api_unknown", "executing", "reconciling"],
      ["reconcile_not_published", "reconciling", "pending"],
      ["cancel", "pending", "cancelled"],
    ]);
  });

  it("只有可验证的真实回执才能记为成功；成功之后不能再暂停、替代或取消", async () => {
    const db = getDb();
    const task = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    await applyTask(db, task, "dispatch", { precheckPassed: true });

    expect(await errorOf(applyTask(db, task, "api_succeeded"))).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(await applyTask(db, task, "api_succeeded", { verifiedReceipt: true })).toMatchObject({
      to: "succeeded",
    });

    for (const event of ["pause", "supersede", "cancel", "retry"] as const) {
      expect(
        await errorOf(applyTask(db, task, event, { ...NOT_STARTED, retryableFailure: true })),
      ).toMatchObject({
        code: "INVALID_TRANSITION",
      });
    }
    // 误记成功且无法证实：撤销成功标记，回到待对账，不直接重发。
    expect(await applyTask(db, task, "revoke_success")).toMatchObject({ to: "reconciling" });
  });

  it("明确未发的失败：能否重试以库里记录的失败归类为准，重试沿用同一个任务", async () => {
    const db = getDb();
    const blocked = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    await applyTask(db, blocked, "dispatch", { precheckPassed: true });
    await applyTask(db, blocked, "api_failed", { confirmedNotPublished: true, retryableFailure: false });
    expect(await taskRow(blocked)).toMatchObject({
      status: "failed",
      failureKind: "api_error",
      retryable: false,
    });

    // 即使调用方声称“可重试”，未按可重试归类的失败也不能重试。
    expect(await errorOf(applyTask(db, blocked, "retry", { retryableFailure: true }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    expect(await applyTask(db, blocked, "supersede")).toMatchObject({ to: "superseded" });

    const retryable = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    await applyTask(db, retryable, "dispatch", { precheckPassed: true });
    await applyTask(db, retryable, "api_failed", { confirmedNotPublished: true, retryableFailure: true });
    expect(await applyTask(db, retryable, "retry")).toMatchObject({ to: "pending" });
    const [row] = await db
      .select({ attemptNo: publishTaskTable.attemptNo, finishedAt: publishTaskTable.finishedAt })
      .from(publishTaskTable)
      .where(eq(publishTaskTable.id, taskIdOf(retryable)));
    expect(row).toMatchObject({ attemptNo: 2, finishedAt: null });
  });

  it("人工任务：到点开始办理进入待对账，登记真实回执后才是成功", async () => {
    const db = getDb();
    const task = await createTaskFixture(db, { ownerId: alice.id });

    expect(await applyTask(db, task, "dispatch", { precheckPassed: true })).toMatchObject({
      to: "pending_manual",
    });
    expect(await applyTask(db, task, "start_manual")).toMatchObject({ to: "reconciling" });
    expect(await errorOf(applyTask(db, task, "reconcile_published"))).toMatchObject({
      code: "INVALID_TRANSITION",
    });

    await db.insert(receiptTable).values({
      taskId: taskIdOf(task),
      accountId: task.accountId,
      postUrl: "https://instagram.com/p/manual-1/",
      dedupKey: "https://instagram.com/p/manual-1/",
      actualAt: new Date(),
      operatorId: alice.id,
    });
    expect(await applyTask(db, task, "reconcile_published", { verifiedReceipt: true })).toMatchObject({
      to: "succeeded",
    });
  });

  it("回执去重：同一账号的同一帖子只能有一条有效回执", async () => {
    const db = getDb();
    const first = await createTaskFixture(db, { ownerId: alice.id });
    const second = await createTaskFixture(db, { ownerId: alice.id });
    const receipt = {
      accountId: first.accountId,
      postId: "same-post",
      postUrl: "https://instagram.com/p/same-post/",
      dedupKey: "same-post",
      actualAt: new Date(),
      operatorId: alice.id,
    };
    await db.insert(receiptTable).values({ ...receipt, taskId: taskIdOf(first) });

    // 第二个任务登记同一个帖子：被唯一索引挡住，不能产生第二条有效回执。
    // Drizzle 把驱动的报错包在 cause 里。
    await expect(
      db.insert(receiptTable).values({ ...receipt, taskId: taskIdOf(second) }),
    ).rejects.toMatchObject({ cause: { code: "23505", constraint: "receipt_account_dedup_uq" } });
  });

  it("暂停的任务必须先确认从未开始或已对账未发，才能恢复或取消；执行中的不能暂停", async () => {
    const db = getDb();
    const manual = await createTaskFixture(db, { ownerId: alice.id });
    const api = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });

    expect(await applyTask(db, manual, "pause")).toMatchObject({ to: "paused" });
    expect(await errorOf(applyTask(db, manual, "resume"))).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(
      await errorOf(applyTask(db, manual, "resume", { ...NOT_STARTED, precheckPassed: false })),
    ).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(await applyTask(db, manual, "resume", NOT_STARTED)).toMatchObject({ to: "pending_manual" });

    expect(await applyTask(db, manual, "pause")).toMatchObject({ to: "paused" });
    expect(await errorOf(applyTask(db, manual, "cancel"))).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(await applyTask(db, manual, "cancel", NOT_STARTED)).toMatchObject({ to: "cancelled" });

    await applyTask(db, api, "dispatch", { precheckPassed: true });
    expect(await errorOf(applyTask(db, api, "pause"))).toMatchObject({ code: "INVALID_TRANSITION" });
  });

  it("复查未通过或错过时窗：暂停待复核，不自动补发", async () => {
    const db = getDb();
    const failed = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    const missed = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });

    expect(await applyTask(db, failed, "dispatch", { precheckPassed: false })).toMatchObject({
      to: "paused",
    });
    expect(await applyTask(db, missed, "miss_window")).toMatchObject({ to: "paused" });
    expect((await taskRow(missed)).failureKind).toBe("missed_window");
    expect(await errorOf(applyTask(db, missed, "dispatch", { precheckPassed: true }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
  });
});

describe("暂停任务的业务入口", () => {
  it("改稿后旧确认失效：旧版本的任务暂停，稿件显示“发布失败 / 需处理”", async () => {
    const actor = actorOf(alice);
    const task = await createTaskFixture(getDb(), { ownerId: alice.id });
    await applyTask(getDb(), task, "dispatch", { precheckPassed: true });

    const edited = await core.content.saveDraft(actor, {
      contentId: task.contentId,
      baseVersionId: task.versionId,
      title: "New version",
      body: "Changed after confirmation.",
    });

    expect(edited.currentVersion).toMatchObject({ versionNo: 2, status: "draft" });
    expect(await taskRow(task)).toMatchObject({
      status: "paused",
      pauseReason: "稿件内容已修改，旧确认失效",
    });
    expect(edited.displayStatus).toBe("draft");
    expect(
      (await core.content.listContents(actor, { tab: "abnormal" })).items.map((item) => item.id),
    ).toEqual([task.contentId]);
  });

  it("员工停用：暂停尚未开始的任务，已开始的留给对账", async () => {
    const db = getDb();
    const waiting = await createTaskFixture(db, { ownerId: alice.id });
    const running = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    await applyTask(db, running, "dispatch", { precheckPassed: true });

    const result = await core.identity.disableEmployee(alice.id, "试用期结束");

    expect(result).toEqual({ pausedTasks: 1 });
    expect(await taskRow(waiting)).toMatchObject({
      status: "paused",
      pauseReason: "员工已停用，任务暂停待复核",
    });
    expect((await taskRow(running)).status).toBe("executing");

    const [detail] = await db
      .select({ status: contentTable.displayStatus, hint: contentTable.displayHint })
      .from(contentTable)
      .where(eq(contentTable.id, waiting.contentId));
    expect(detail).toMatchObject({ status: "failed", hint: "needs_attention" });

    const audits = await db
      .select({ action: auditLogTable.action, reason: auditLogTable.reason, via: auditLogTable.actorVia })
      .from(auditLogTable)
      .where(and(eq(auditLogTable.objectType, "employee"), eq(auditLogTable.objectId, alice.id)));
    expect(audits).toEqual([
      { action: "employee.create", reason: "", via: "system" },
      { action: "employee.disable", reason: "试用期结束", via: "system" },
    ]);
  });

  it("取消发帖资格同样暂停未开始的任务", async () => {
    const db = getDb();
    const task = await createTaskFixture(db, { ownerId: alice.id });

    expect(await core.identity.setPostingEligible(alice.id, false)).toEqual({ pausedTasks: 1 });
    expect(await taskRow(task)).toMatchObject({
      status: "paused",
      pauseReason: "发帖资格已取消，任务暂停待复核",
    });
  });
});
