// 改期 / 切换方式、登记回执的校验、受控回执更正、检查是否到期（PRD 3.4.8 / 3.5.4 / 4.4）。
import { randomUUID } from "node:crypto";
import {
  assetTable,
  channelAccountTable,
  confirmationTable,
  getDb,
  publishPlanTable,
  publishTaskTable,
  receiptTable,
} from "@geo-platform/db";
import { asc, eq } from "drizzle-orm";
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
  FULL_CHECKLIST,
  receiptInput,
  seedCatalogForTest,
} from "./helpers.ts";

let core: Core;
let alice: EmployeeView;
let carol: EmployeeView;
let assetId: string;

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
  // 另一位有发帖资格的员工：她有权限，但任务不是她的。
  carol = await createEmployee(core, { username: "carol", postingEligible: true });
  assetId = await createAssetFixture(getDb());
});

const getTask = (taskId: string) => core.publishing.getTask(actorOf(alice), taskId);

const operate = (taskId: string, input: Record<string, unknown>) =>
  core.publishing.operateTask(actorOf(alice), taskId, input);

/** 把演示账号的接口状态改一下，用来测自动发帖的任务。 */
async function setApiStatus(status: "admitted" | "pending") {
  await getDb().update(channelAccountTable).set({ apiStatus: status });
}

/** 建一个“待人工发布”的任务。 */
async function manualTask(title: string, extra: Record<string, unknown> = {}) {
  const { detail, versionId } = await draftWithImage(core, getDb(), actorOf(alice), title, assetId);
  const task = await core.publishing.confirm(actorOf(alice), confirmInput(versionId, extra));
  return { detail, task };
}

/** 建一个“成功”的任务：确认 → 开始办理 → 登记回执。 */
async function succeededTask(title: string, postUrl: string) {
  const { detail, task } = await manualTask(title);
  await operate(task.id, { action: "start" });
  const done = await operate(task.id, receiptInput(postUrl));
  return { detail, task: done };
}

describe("改期 / 切换方式", () => {
  function replan(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      requestId: randomUUID(),
      publishMode: "manual",
      schedule: { type: "now" },
      checklist: FULL_CHECKLIST,
      ...extra,
    };
  }

  const reschedule = (taskId: string, body: Record<string, unknown>) =>
    core.publishing.reschedule(actorOf(alice), taskId, body);

  it("未开始的任务改期：建立新计划和新任务，旧任务被替代、不再执行", async () => {
    const actor = actorOf(alice);
    const { detail, task } = await manualTask("Reschedule me", {
      schedule: { type: "at", localDate: "2030-06-01", localTime: "09:00" },
    });
    const body = replan({ schedule: { type: "at", localDate: "2030-06-02", localTime: "10:00" } });

    const second = await reschedule(task.id, body);

    expect(second.id).not.toBe(task.id);
    expect(second.code).not.toBe(task.code);
    expect(second).toMatchObject({
      status: "pending_manual",
      publishMode: "manual",
      localDate: "2030-06-02",
      localTime: "10:00",
      replaced: { supersedesCode: task.code, supersededByCode: null },
    });
    expect(second.scheduledAt.toISOString()).toBe("2030-06-02T14:00:00.000Z");
    expect(second.events.map((event) => [event.event, event.reason])).toEqual([
      ["dispatch", `改期 / 切换方式，替代原任务 ${task.code}`],
    ]);

    const old = await getTask(task.id);
    expect(old.status).toBe("superseded");
    expect(old.replaced).toEqual({ supersedesCode: null, supersededByCode: second.code });
    expect(old.events.at(-1)).toMatchObject({ event: "supersede", toStatus: "superseded" });

    // 网络超时后用同一个 requestId 重试：拿到的还是同一个新任务，不会再建一份计划。
    const again = await reschedule(task.id, body);
    expect(again.id).toBe(second.id);
    expect(await getDb().select().from(publishPlanTable)).toHaveLength(2);

    // 稿件仍然只有一条有效任务。
    expect((await core.content.getContentDetail(actor, detail.id)).displayStatus).toBe("pending_publish");
  });

  it("已经开始办理的任务不能改期，要先对账", async () => {
    const { task } = await manualTask("Started");
    await operate(task.id, { action: "start" });

    expect(await errorOf(reschedule(task.id, replan()))).toMatchObject({
      code: "INVALID_TRANSITION",
      message: "任务已开始，请先对账。",
    });
    expect((await getTask(task.id)).status).toBe("reconciling");
    expect(await getDb().select().from(publishPlanTable)).toHaveLength(1);
  });

  it("切换到自动发帖同样要重新确认计划；接口未准入时拒绝", async () => {
    const { task } = await manualTask("Switch mode");

    expect(await errorOf(reschedule(task.id, replan({ publishMode: "api" })))).toMatchObject({
      code: "API_NOT_ADMITTED",
    });

    await setApiStatus("admitted");
    const switched = await reschedule(task.id, replan({ publishMode: "api" }));
    expect(switched).toMatchObject({ status: "pending", publishMode: "api" });
    expect((await getTask(task.id)).status).toBe("superseded");
  });

  it("改期要重新过一遍核验清单：勾了措辞或外链就要留依据，发现必须修正的事项不能确认", async () => {
    const { task } = await manualTask("Checklist again");

    expect(
      await errorOf(reschedule(task.id, replan({ checklist: { ...FULL_CHECKLIST, wordingFlagged: true } }))),
    ).toMatchObject({ code: "VALIDATION", message: "存在需人工确认的措辞或外链时，请填写核对依据" });
    expect(
      await errorOf(reschedule(task.id, replan({ checklist: { ...FULL_CHECKLIST, blockerFound: true } }))),
    ).toMatchObject({
      code: "VALIDATION",
      message: "存在必须修正的事实错误、隐私或禁止事项，不能确认发布",
    });
    expect(await getDb().select().from(publishPlanTable)).toHaveLength(1);

    await reschedule(
      task.id,
      replan({ checklist: { ...FULL_CHECKLIST, wordingFlagged: true, note: "外链已获品牌方确认" } }),
    );
    const confirmations = await getDb()
      .select({ checklist: confirmationTable.checklist })
      .from(confirmationTable)
      .orderBy(asc(confirmationTable.createdAt));
    expect(confirmations.at(-1)?.checklist).toMatchObject({
      wordingFlagged: true,
      note: "外链已获品牌方确认",
    });
  });

  it("改期同样要做发布前检查：素材停用后不能改", async () => {
    const { task } = await manualTask("Stale asset");
    await getDb().update(assetTable).set({ status: "disabled" }).where(eq(assetTable.id, assetId));

    expect(await errorOf(reschedule(task.id, replan()))).toMatchObject({ code: "LICENSE_INVALID" });
    expect(await getDb().select().from(publishPlanTable)).toHaveLength(1);
    expect((await getTask(task.id)).status).toBe("pending_manual");
  });

  it("别人的任务查不到，也不能改期", async () => {
    const { task } = await manualTask("Private");

    expect(await errorOf(core.publishing.reschedule(actorOf(carol), task.id, replan()))).toMatchObject({
      code: "NOT_FOUND",
      message: "任务不存在或无权访问",
    });
    expect((await getTask(task.id)).status).toBe("pending_manual");
  });

  it("任务详情带出锁定稿件和确认记录", async () => {
    const { task } = await manualTask("Detail view");

    const view = await getTask(task.id);
    expect(view.version).toMatchObject({
      versionNo: 1,
      title: "Detail view",
      body: "A caption with an image.",
    });
    expect(view.version?.assets.map((asset) => asset.id)).toEqual([assetId]);
    expect(view.version?.confirmation?.result).toBe("passed");
    expect(view.receipts).toEqual([]);
  });
});

describe("登记回执的校验", () => {
  it("原帖链接必须是发布平台的帖子，账号必须与发布账号一致；不合规时拒绝，任务仍是待对账", async () => {
    const { task } = await manualTask("Account mismatch");
    await operate(task.id, { action: "start" });

    expect(
      await errorOf(operate(task.id, receiptInput("https://www.instagram.com/another_brand/p/ABC123/"))),
    ).toMatchObject({ code: "CONFLICT", details: { reason: "account_mismatch" } });
    expect((await getTask(task.id)).status).toBe("reconciling");
    expect(await getDb().select().from(receiptTable)).toHaveLength(0);
    // 不是发布平台的链接同样不收。
    expect(await errorOf(operate(task.id, receiptInput("https://example.com/p/NOTINSTA/")))).toMatchObject({
      code: "CONFLICT",
      details: { reason: "wrong_platform" },
    });
    expect(await getDb().select().from(receiptTable)).toHaveLength(0);

    // 链接里带的是发布账号本人，或者是不带账号名的短码链接：都可以。
    expect(
      (await operate(task.id, receiptInput("https://www.instagram.com/aigutta.demo/p/ABC123/"))).status,
    ).toBe("succeeded");
  });

  it("实际发布时间不能早于任务建立，也不能晚于现在", async () => {
    const { task } = await manualTask("Time window");

    const tooEarly = new Date(task.createdAt.getTime() - 10 * 60_000).toISOString();
    expect(
      await errorOf(
        operate(task.id, receiptInput("https://www.instagram.com/p/EARLY1/", { actualAt: tooEarly })),
      ),
    ).toMatchObject({ code: "VALIDATION", message: "实际发布时间早于任务建立，请核对后重新填写" });

    // 平台显示的时间和服务器时钟可能差几分钟：留一点余量。
    const slight = new Date(task.createdAt.getTime() - 60_000).toISOString();
    expect(
      (await operate(task.id, receiptInput("https://www.instagram.com/p/SLIGHT1/", { actualAt: slight })))
        .status,
    ).toBe("succeeded");
  });

  it("核对证据随流水保存；确认未发必须说明经过", async () => {
    const { task } = await manualTask("Evidence");
    await operate(task.id, { action: "start" });

    expect(await errorOf(operate(task.id, { action: "not_published", reason: "" }))).toMatchObject({
      code: "VALIDATION",
    });
    const back = await operate(task.id, {
      action: "not_published",
      reason: "后台没有这篇帖子，确认没发出去",
    });
    expect(back.events.at(-1)).toMatchObject({
      event: "reconcile_not_published",
      reason: "后台没有这篇帖子，确认没发出去",
    });

    await operate(task.id, { action: "start" });
    const done = await operate(
      task.id,
      receiptInput("https://www.instagram.com/p/EVIDEN1/", { reason: "后台截图已核对" }),
    );
    expect(done.events.at(-1)).toMatchObject({
      event: "reconcile_published",
      reason: "后台截图已核对",
    });
  });
});

describe("受控回执更正", () => {
  const correct = (taskId: string, input: Record<string, unknown>) =>
    core.publishing.correctReceipt(actorOf(alice), taskId, input);

  it("链接或时间录错：更正后仍成功，原回执保留并标为已更正", async () => {
    const { task } = await succeededTask("Correct link", "https://www.instagram.com/p/ORIGIN1/");
    const actualAt = new Date(Date.now() - 30_000);

    const fixed = await correct(task.id, {
      kind: "link_or_time",
      postUrl: "https://www.instagram.com/p/CORRECT/",
      actualAt: actualAt.toISOString(),
      reason: "链接粘贴错了",
    });

    expect(fixed.status).toBe("succeeded");
    expect(fixed.receipt).toMatchObject({ postUrl: "https://www.instagram.com/p/CORRECT", actualAt });
    const rows = await getDb().select().from(receiptTable).orderBy(asc(receiptTable.createdAt));
    expect(rows.map((row) => [row.status, row.correctionOfId, row.reason])).toEqual([
      ["corrected", null, ""],
      ["valid", rows[0]?.id, "链接粘贴错了"],
    ]);
    // 原值、新值、原因和时间都能回查。
    expect(
      fixed.receipts.map((receipt) => [receipt.status, receipt.postUrl, receipt.previous?.postUrl ?? null]),
    ).toEqual([
      ["valid", "https://www.instagram.com/p/CORRECT", "https://www.instagram.com/p/ORIGIN1"],
      ["corrected", "https://www.instagram.com/p/ORIGIN1", null],
    ]);
  });

  it("只改时间、链接不变：同样可以更正", async () => {
    const postUrl = "https://www.instagram.com/p/TIMEONLY/";
    const { task } = await succeededTask("Correct time", postUrl);
    const actualAt = new Date(Date.now() - 45_000);

    const fixed = await correct(task.id, {
      kind: "link_or_time",
      postUrl,
      actualAt: actualAt.toISOString(),
      reason: "时间填错了",
    });

    expect(fixed.status).toBe("succeeded");
    expect(fixed.receipt).toMatchObject({ postUrl: "https://www.instagram.com/p/TIMEONLY", actualAt });
    expect(fixed.receipts.map((receipt) => receipt.status)).toEqual(["valid", "corrected"]);
  });

  it("撤销一条更正过的回执：当时的更正原因原样保留，撤销原因记在流水里", async () => {
    const { task } = await succeededTask("Revoke corrected", "https://www.instagram.com/p/ORIGIN2/");
    await correct(task.id, {
      kind: "link_or_time",
      postUrl: "https://www.instagram.com/p/CORRECT2/",
      actualAt: new Date(Date.now() - 30_000).toISOString(),
      reason: "链接粘贴错了",
    });

    const revoked = await correct(task.id, { kind: "not_published", reason: "实际没有发出" });

    expect(revoked.status).toBe("reconciling");
    // 更正的原因属于那次更正，不能被后来的撤销原因盖掉（PRD 4.4“更正回执”要留原值、新值、原因）。
    const rows = await getDb().select().from(receiptTable).orderBy(asc(receiptTable.createdAt));
    expect(rows.map((row) => [row.status, row.reason])).toEqual([
      ["corrected", ""],
      ["void", "链接粘贴错了"],
    ]);
    expect(revoked.events.at(-1)).toMatchObject({
      event: "revoke_success",
      toStatus: "reconciling",
      reason: "实际没有发出",
    });
  });

  it("更正后的链接已被别的有效回执占用，或是别的账号的帖子：拒绝，原回执仍然有效", async () => {
    const { task } = await succeededTask("Correct dup", "https://www.instagram.com/p/DUP-OLD/");
    await succeededTask("Other task", "https://www.instagram.com/p/DUP-TAKEN/");
    const input = (postUrl: string) => ({
      kind: "link_or_time",
      postUrl,
      actualAt: new Date().toISOString(),
      reason: "想改成另一篇",
    });

    expect(await errorOf(correct(task.id, input("https://www.instagram.com/p/DUP-TAKEN")))).toMatchObject({
      code: "CONFLICT",
      details: { reason: "duplicate" },
    });
    expect(
      await errorOf(correct(task.id, input("https://www.instagram.com/another_brand/p/OTHER1/"))),
    ).toMatchObject({ code: "CONFLICT", details: { reason: "account_mismatch" } });
    expect((await getTask(task.id)).receipt?.postUrl).toBe("https://www.instagram.com/p/DUP-OLD");
  });

  it("误记成功：撤销成功记录并转回待对账，确认未发后才能重新办理", async () => {
    const { task } = await succeededTask("Revoke", "https://www.instagram.com/p/REVOKE1/");

    const revoked = await correct(task.id, { kind: "not_published", reason: "平台上找不到这篇帖子" });

    expect(revoked.status).toBe("reconciling");
    expect(revoked.receipt).toBeNull();
    expect(revoked.receipts.map((receipt) => [receipt.status, receipt.reason])).toEqual([
      ["void", "平台上找不到这篇帖子"],
    ]);
    expect(revoked.events.at(-1)).toMatchObject({
      event: "revoke_success",
      fromStatus: "succeeded",
      toStatus: "reconciling",
      reason: "平台上找不到这篇帖子",
    });
    // 回到待对账后不能当作没发生过的任务直接重办，要先对账。
    expect(await errorOf(operate(task.id, { action: "start" }))).toMatchObject({
      code: "INVALID_TRANSITION",
    });
    expect((await operate(task.id, { action: "not_published", reason: "已再次确认没有发出去" })).status).toBe(
      "pending_manual",
    );
    // 失效的回执不再占用去重键：同一篇帖子以后真的发了，可以再登记。
    expect((await operate(task.id, receiptInput("https://www.instagram.com/p/REVOKE1/"))).status).toBe(
      "succeeded",
    );
  });

  it("必须填写更正原因；没成功的任务不能更正；别人的任务查不到", async () => {
    const { task } = await succeededTask("Guard", "https://www.instagram.com/p/GUARD01/");

    expect(await errorOf(correct(task.id, { kind: "not_published", reason: "  " }))).toMatchObject({
      code: "VALIDATION",
    });
    expect(
      await errorOf(
        correct(task.id, {
          kind: "link_or_time",
          postUrl: "https://www.instagram.com/p/GUARD02/",
          actualAt: new Date().toISOString(),
          reason: "",
        }),
      ),
    ).toMatchObject({ code: "VALIDATION", message: "请填写更正原因" });
    expect(
      await errorOf(
        core.publishing.correctReceipt(actorOf(carol), task.id, {
          kind: "not_published",
          reason: "不是我的任务",
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });

    const open = await manualTask("Not succeeded");
    expect(await errorOf(correct(open.task.id, { kind: "not_published", reason: "还没发" }))).toMatchObject({
      code: "INVALID_TRANSITION",
      message: "只有成功的任务可以更正回执",
    });
  });
});

describe("检查是否到期", () => {
  /** 建一个“待执行”的自动发帖任务；要先把接口改成已准入。 */
  async function apiTask(title: string) {
    await setApiStatus("admitted");
    const { versionId } = await draftWithImage(core, getDb(), actorOf(alice), title, assetId);
    return core.publishing.confirm(
      actorOf(alice),
      confirmInput(versionId, {
        publishMode: "api",
        schedule: { type: "at", localDate: "2030-06-01", localTime: "09:00" },
      }),
    );
  }

  /** 把任务的计划时间改成已经过去。 */
  async function makeDue(taskId: string) {
    await getDb()
      .update(publishTaskTable)
      .set({ scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(publishTaskTable.id, taskId));
  }

  it("还没到计划时间：提示尚未到期，任务不动", async () => {
    const task = await apiTask("Future API");

    const result = await operate(task.id, { action: "check_due" });

    expect(result).toMatchObject({
      status: "pending",
      notice: "尚未到期。到了计划时间会自动检查并执行。",
    });
  });

  it("到了计划时间但发布前复查不通过：转为暂停待复核并写明原因", async () => {
    const task = await apiTask("Due, blocked");
    await makeDue(task.id);
    await setApiStatus("pending");

    const result = await operate(task.id, { action: "check_due" });

    expect(result.status).toBe("paused");
    expect(result).toMatchObject({
      pauseReason: "复查未通过：该账号现在不能用于这种发布方式",
      notice: "复查未通过：该账号现在不能用于这种发布方式。任务已转为暂停待复核。",
    });
  });

  it("到了计划时间、复查通过：说明在等自动执行，任务仍是待执行", async () => {
    const task = await apiTask("Due, ready");
    await makeDue(task.id);

    const result = await operate(task.id, { action: "check_due" });

    expect(result).toMatchObject({
      status: "pending",
      notice: "已到期，复查通过。自动发帖还没有接通执行，暂时不会自动发布；可以改用人工发帖。",
    });
  });

  it("不是待执行的任务不需要检查", async () => {
    const { task } = await manualTask("Manual task");

    expect(await errorOf(operate(task.id, { action: "check_due" }))).toMatchObject({
      code: "INVALID_TRANSITION",
      message: "只有待执行的任务需要检查是否到期",
    });
  });
});
