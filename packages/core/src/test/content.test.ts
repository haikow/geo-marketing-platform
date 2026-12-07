import { randomUUID } from "node:crypto";
import { contentTable, getDb, publishTaskTable, receiptTable } from "@geo-platform/db";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor, Core, EmployeeView } from "../index.ts";
import {
  actorOf,
  applyTask,
  createAssetFixture,
  createEmployee,
  createTaskFixture,
  createTestCore,
  errorOf,
  seedCatalogForTest,
  taskIdOf,
} from "./helpers.ts";

let core: Core;
let alice: EmployeeView;
let bob: EmployeeView;

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
  bob = await createEmployee(core, { username: "bob" });
});

const draft = (title: string, body = "A short English caption.") => ({ title, body });

describe("人工稿保存", () => {
  it("新建后得到业务编号、第 1 个草稿版本和“草稿”状态", async () => {
    const detail = await core.content.saveDraft(actorOf(alice), draft("First post"));

    expect(detail.code).toBe("CT-1001");
    expect(detail.sourceType).toBe("manual");
    expect(detail.ownerId).toBe(alice.id);
    expect(detail.currentVersion).toMatchObject({
      versionNo: 1,
      status: "draft",
      title: "First post",
      revision: 0,
    });
    expect(detail.versions).toHaveLength(1);
    expect(detail.displayStatus).toBe("draft");
    expect(detail.displayHint).toBeNull();
  });

  it("经 bot 令牌新建的稿件按 AI 稿处理：直接进入待确认，计入“待确认”状态卡", async () => {
    const bot: Actor = {
      userId: alice.id,
      via: "api",
      scopes: ["content:read", "content:write"],
      tokenId: "bot",
    };

    const detail = await core.content.saveDraft(bot, draft("Written by a bot"));

    expect(detail.sourceType).toBe("ai");
    expect(detail.currentVersion).toMatchObject({
      versionNo: 1,
      status: "pending_confirmation",
      sourceType: "ai",
    });
    expect(detail.displayStatus).toBe("draft");
    expect(detail.displayHint).toBe("ai_unconfirmed");
    const list = await core.content.listContents(actorOf(alice), {});
    expect(list.counters).toMatchObject({ total: 1, pendingConfirmation: 1 });
    expect(
      (await core.content.listContents(actorOf(alice), { tab: "pending_confirmation" })).items,
    ).toHaveLength(1);
  });

  it("同一 requestId 重复提交（含并发）只建一篇", async () => {
    const requestId = randomUUID();
    const actor = actorOf(alice);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => core.content.saveDraft(actor, { requestId, ...draft("Once") })),
    );

    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    const list = await core.content.listContents(actor, {});
    expect(list.items).toHaveLength(1);
    expect(list.counters.total).toBe(1);
  });

  it("草稿原地保存，并发计数防止后写覆盖先写", async () => {
    const actor = actorOf(alice);
    const created = await core.content.saveDraft(actor, draft("v1"));
    const version = created.currentVersion;
    if (!version) throw new Error("应存在当前版本");

    const saved = await core.content.saveDraft(actor, {
      contentId: created.id,
      baseVersionId: version.id,
      baseRevision: version.revision,
      ...draft("v1", "Edited body"),
    });
    expect(saved.currentVersion).toMatchObject({
      id: version.id,
      versionNo: 1,
      body: "Edited body",
      revision: 1,
    });

    // 两个标签页基于同一个计数保存：只有一个成功。
    const stale = (body: string) =>
      core.content.saveDraft(actor, {
        contentId: created.id,
        baseVersionId: version.id,
        baseRevision: 1,
        ...draft("v1", body),
      });
    const outcomes = await Promise.allSettled([stale("Tab A"), stale("Tab B")]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    expect(rejected).toMatchObject({ status: "rejected", reason: { code: "CONFLICT" } });

    // 不带并发计数、或基于旧版本，都拒绝。
    expect(
      await errorOf(
        core.content.saveDraft(actor, { contentId: created.id, baseVersionId: version.id, ...draft("x") }),
      ),
    ).toMatchObject({ code: "VALIDATION" });
    expect(
      await errorOf(
        core.content.saveDraft(actor, {
          contentId: created.id,
          baseVersionId: randomUUID(),
          baseRevision: 1,
          ...draft("x"),
        }),
      ),
    ).toMatchObject({ code: "CONFLICT" });
  });

  it("负责人隔离：其他人读不到也改不了，列表与计数只算本人的", async () => {
    const created = await core.content.saveDraft(actorOf(alice), draft("Alice only"));
    const version = created.currentVersion;
    if (!version) throw new Error("应存在当前版本");

    expect(await errorOf(core.content.getContentDetail(actorOf(bob), created.id))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      await errorOf(
        core.content.saveDraft(actorOf(bob), {
          contentId: created.id,
          baseVersionId: version.id,
          baseRevision: 0,
          ...draft("hijack"),
        }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });

    const bobList = await core.content.listContents(actorOf(bob), {});
    expect(bobList.items).toHaveLength(0);
    expect(bobList.counters).toEqual({
      total: 0,
      pendingConfirmation: 0,
      pendingPublish: 0,
      published: 0,
      abnormal: 0,
    });
    expect((await core.content.countContents(alice.id)).total).toBe(1);
  });

  it("校验：正文必填且不超过 2200 字符，标题不超过 120 字符", async () => {
    const actor = actorOf(alice);
    expect(await errorOf(core.content.saveDraft(actor, { title: "t", body: "" }))).toMatchObject({
      code: "VALIDATION",
    });
    expect(
      await errorOf(core.content.saveDraft(actor, { title: "t", body: "x".repeat(2201) })),
    ).toMatchObject({
      code: "VALIDATION",
    });
    expect(await errorOf(core.content.saveDraft(actor, { title: "t".repeat(121), body: "x" }))).toMatchObject(
      {
        code: "VALIDATION",
      },
    );
  });

  it("修改待确认的 AI 稿会新建版本：旧版本已替代，旧任务暂停，稿件回到待确认", async () => {
    const actor = actorOf(alice);
    const fixture = await createTaskFixture(getDb(), {
      ownerId: alice.id,
      sourceType: "ai",
      versionStatus: "pending_confirmation",
    });
    expect((await core.content.getContentDetail(actor, fixture.contentId)).displayStatus).toBe(
      "pending_publish",
    );

    const edited = await core.content.saveDraft(actor, {
      contentId: fixture.contentId,
      baseVersionId: fixture.versionId,
      ...draft("Edited by employee", "Edited AI caption."),
    });

    expect(edited.currentVersion).toMatchObject({
      versionNo: 2,
      status: "pending_confirmation",
      sourceType: "ai",
      title: "Edited by employee",
    });
    expect(edited.sourceType).toBe("ai");
    expect(edited.versions.map((version) => [version.versionNo, version.status])).toEqual([
      [2, "pending_confirmation"],
      [1, "superseded"],
    ]);
    expect(edited.displayStatus).toBe("draft");
    expect(edited.displayHint).toBe("ai_unconfirmed");

    const [task] = await getDb()
      .select()
      .from(publishTaskTable)
      .where(eq(publishTaskTable.id, taskIdOf(fixture)));
    expect(task).toMatchObject({ status: "paused", pauseReason: "稿件内容已修改，旧确认失效" });
  });
});

describe("内容列表与首页状态卡", () => {
  it("状态卡计数各算各的，不要求相加等于总数；已发布必须命中同一成功回执", async () => {
    const actor = actorOf(alice);
    const db = getDb();

    const draftContent = await core.content.saveDraft(actor, draft("Still a draft"));
    const unconfirmed = await createTaskFixture(db, {
      ownerId: alice.id,
      sourceType: "ai",
      versionStatus: "pending_confirmation",
      skipTask: true,
    });
    const waiting = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    const paused = await createTaskFixture(db, { ownerId: alice.id });
    await applyTask(db, paused, "pause");
    const cancelled = await createTaskFixture(db, { ownerId: alice.id });
    await applyTask(db, cancelled, "cancel", { neverStartedOrConfirmedNotPublished: true });
    const published = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });

    // 另一位员工的数据不进本人的计数。
    await createTaskFixture(db, { ownerId: bob.id, publishMode: "api" });

    // 状态卡各算各的：此时“已发布”那篇还只是待执行，所以待发布有两篇。
    expect(await core.content.countContents(alice.id)).toEqual({
      total: 6,
      pendingConfirmation: 1,
      pendingPublish: 2,
      published: 0,
      abnormal: 1,
    });

    await applyTask(db, published, "dispatch", { precheckPassed: true });
    await db.insert(receiptTable).values({
      taskId: taskIdOf(published),
      accountId: published.accountId,
      postId: "post-1",
      postUrl: "https://instagram.com/p/post-1",
      dedupKey: "post-1",
      actualAt: new Date("2026-12-01T15:00:00Z"),
      operatorId: "api",
    });
    await applyTask(db, published, "api_succeeded", { verifiedReceipt: true });

    expect(await core.content.countContents(alice.id)).toEqual({
      total: 6,
      pendingConfirmation: 1,
      pendingPublish: 1,
      published: 1,
      abnormal: 1,
    });

    const byTab = async (tab: "pending_confirmation" | "pending_publish" | "published" | "abnormal") =>
      (await core.content.listContents(actor, { tab })).items.map((item) => item.id);
    expect(await byTab("pending_confirmation")).toEqual([unconfirmed.contentId]);
    expect(await byTab("pending_publish")).toEqual([waiting.contentId]);
    expect(await byTab("published")).toEqual([published.contentId]);
    expect(await byTab("abnormal")).toEqual([paused.contentId]);

    const all = await core.content.listContents(actor, {});
    const byId = new Map(all.items.map((item) => [item.id, item]));
    expect(byId.get(draftContent.id)).toMatchObject({ displayStatus: "draft", displayHint: null });
    expect(byId.get(unconfirmed.contentId)).toMatchObject({
      displayStatus: "draft",
      displayHint: "ai_unconfirmed",
    });
    expect(byId.get(waiting.contentId)).toMatchObject({
      displayStatus: "pending_publish",
      displayHint: null,
    });
    expect(byId.get(paused.contentId)).toMatchObject({
      displayStatus: "failed",
      displayHint: "needs_attention",
    });
    expect(byId.get(cancelled.contentId)).toMatchObject({ displayStatus: "cancelled", displayHint: null });
    // 实际发布时间与原帖链接来自同一条成功回执。
    expect(byId.get(published.contentId)).toMatchObject({
      displayStatus: "published",
      postUrl: "https://instagram.com/p/post-1",
      publishedAt: new Date("2026-12-01T15:00:00Z"),
    });
  });

  it("分页：按业务序号倒序，游标取上一页最后一条", async () => {
    const actor = actorOf(alice);
    for (const index of [1, 2, 3]) {
      await core.content.saveDraft(actor, draft(`Post ${index}`));
    }

    const first = await core.content.listContents(actor, { limit: 2 });
    expect(first.items.map((item) => item.code)).toEqual(["CT-1003", "CT-1002"]);
    expect(first.nextCursor).not.toBeNull();

    const second = await core.content.listContents(actor, {
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.items.map((item) => item.code)).toEqual(["CT-1001"]);
    expect(second.nextCursor).toBeNull();
  });

  it("按标题关键字搜索，转义 LIKE 通配符", async () => {
    const actor = actorOf(alice);
    await core.content.saveDraft(actor, draft("Sunrise pendant", "Caption about sunrise"));
    await core.content.saveDraft(actor, draft("Another one"));

    expect((await core.content.listContents(actor, { q: "sunrise" })).items).toHaveLength(1);
    expect((await core.content.listContents(actor, { q: "%" })).items).toHaveLength(0);
    expect((await core.content.listContents(actor, { q: "  " })).items).toHaveLength(2);
  });

  it("搜索也能按业务编号命中：稿件编号或任务编号，不区分大小写", async () => {
    const actor = actorOf(alice);
    const first = await core.content.saveDraft(actor, draft("Sunrise pendant"));
    await core.content.saveDraft(actor, draft("Another one"));
    const withTask = await createTaskFixture(getDb(), { ownerId: alice.id });

    const ids = async (q: string) => (await core.content.listContents(actor, { q })).items.map((i) => i.id);
    expect(await ids("ct-1001")).toEqual([first.id]);
    expect(await ids("PUB-1001")).toEqual([withTask.contentId]);
    expect(await ids("CT-1009")).toEqual([]);
  });

  it("按上海自然日筛选：起止两天都算在内；任务的计划时间或稿件的更新时间任一落在范围内就命中", async () => {
    const actor = actorOf(alice);
    const db = getDb();
    const dec1 = await core.content.saveDraft(actor, draft("Dec 1"));
    const dec2 = await core.content.saveDraft(actor, draft("Dec 2"));
    // 上海 12/1 23:59:59 与 12/2 00:00:00，正好卡在两天的分界上。
    await db
      .update(contentTable)
      .set({ updatedAt: new Date("2026-12-01T15:59:59Z") })
      .where(eq(contentTable.id, dec1.id));
    await db
      .update(contentTable)
      .set({ updatedAt: new Date("2026-12-01T16:00:00Z") })
      .where(eq(contentTable.id, dec2.id));
    const scheduled = await createTaskFixture(db, {
      ownerId: alice.id,
      scheduledAt: new Date("2026-12-05T14:00:00Z"),
    });

    const ids = async (query: { from?: string; to?: string }) =>
      (await core.content.listContents(actor, query)).items.map((item) => item.id);
    expect(await ids({ from: "2026-12-01", to: "2026-12-01" })).toEqual([dec1.id]);
    // 有任务的那篇按计划时间（12/5）或更新时间（今天）都能命中 12/2 以后。
    expect(await ids({ from: "2026-12-02" })).toEqual([scheduled.contentId, dec2.id]);
    expect(await ids({ from: "2026-12-05", to: "2026-12-05" })).toEqual([scheduled.contentId]);
    expect(await ids({ to: "2026-11-30" })).toEqual([]);
    // 起始晚于结束、或日期不存在：不返回任何记录，不报错。
    expect(await ids({ from: "2026-12-03", to: "2026-12-02" })).toEqual([]);
    expect(await ids({ from: "2026-02-30" })).toEqual([]);
  });

  it("列表行带上代表性的任务：有未了结的任务时优先它，按状态卡筛选时取命中该卡的那一条", async () => {
    const actor = actorOf(alice);
    const db = getDb();
    const plain = await core.content.saveDraft(actor, draft("No task yet"));
    const scheduled = await createTaskFixture(db, {
      ownerId: alice.id,
      publishMode: "api",
      scheduledAt: new Date("2026-12-05T14:00:00Z"),
    });
    const published = await createTaskFixture(db, { ownerId: alice.id, publishMode: "api" });
    await applyTask(db, published, "dispatch", { precheckPassed: true });
    await db.insert(receiptTable).values({
      taskId: taskIdOf(published),
      accountId: published.accountId,
      postId: "post-1",
      postUrl: "https://instagram.com/p/post-1",
      dedupKey: "post-1",
      actualAt: new Date("2026-12-01T15:00:00Z"),
      operatorId: "api",
    });
    await applyTask(db, published, "api_succeeded", { verifiedReceipt: true });
    // 发出去之后稿件又改出了新版本：行上的任务仍指向它锁定的 v1。
    await core.content.saveDraft(actor, {
      contentId: published.contentId,
      baseVersionId: published.versionId,
      baseRevision: 0,
      ...draft("Second version"),
    });

    const all = new Map((await core.content.listContents(actor, {})).items.map((item) => [item.id, item]));
    expect(all.get(plain.id)?.task).toBeNull();
    expect(all.get(scheduled.contentId)?.task).toMatchObject({
      id: taskIdOf(scheduled),
      code: "PUB-1001",
      status: "pending",
      publishMode: "api",
      scheduledAt: new Date("2026-12-05T14:00:00Z"),
      versionNo: 1,
      title: "Fixture title",
      postUrl: null,
    });
    // 没有计划时间的任务用建立时间代替，页面上“时间”一栏总有值。
    const [publishedRow] = await db
      .select({ createdAt: publishTaskTable.createdAt })
      .from(publishTaskTable)
      .where(eq(publishTaskTable.id, taskIdOf(published)));
    expect(all.get(published.contentId)).toMatchObject({ versionNo: 2, title: "Second version" });
    expect(all.get(published.contentId)?.task).toMatchObject({
      code: "PUB-1002",
      status: "succeeded",
      versionNo: 1,
      title: "Fixture title",
      scheduledAt: publishedRow?.createdAt,
      postUrl: "https://instagram.com/p/post-1",
    });
    // 按状态卡筛选时，带的是命中该卡的那一条任务。
    const inTab = (await core.content.listContents(actor, { tab: "pending_publish" })).items.find(
      (item) => item.id === scheduled.contentId,
    );
    expect(inTab?.task).toMatchObject({ id: taskIdOf(scheduled), status: "pending" });
  });
});

describe("稿件快照", () => {
  it("回查某个版本：返回当时的标题、正文、图片，确认过的带确认时间；别人的稿件或对不上的版本查不到", async () => {
    const actor = actorOf(alice);
    const db = getDb();
    const assetId = await createAssetFixture(db);
    const created = await core.content.saveDraft(actor, {
      ...draft("Snapshot title", "v1 body"),
      assetIds: [assetId],
    });
    const version = created.currentVersion;
    if (!version) throw new Error("应存在当前版本");

    const before = await core.content.getVersionSnapshot(actor, created.id, version.id);
    expect(before).toMatchObject({
      versionNo: 1,
      status: "draft",
      title: "Snapshot title",
      body: "v1 body",
      confirmation: null,
    });
    expect(before.assets.map((asset) => asset.id)).toEqual([assetId]);

    // 确认发布之后，版本被锁定，快照里带上确认的时间。
    await core.publishing.confirm(actor, {
      requestId: randomUUID(),
      versionId: version.id,
      publishMode: "manual",
      schedule: { type: "now" },
      checklist: { copyReviewed: true, factsReviewed: true, assetsReviewed: true, riskReviewed: true },
    });
    const after = await core.content.getVersionSnapshot(actor, created.id, version.id);
    expect(after.status).toBe("confirmed");
    expect(after.confirmation?.at).toBeInstanceOf(Date);

    expect((await errorOf(core.content.getVersionSnapshot(actorOf(bob), created.id, version.id))).code).toBe(
      "NOT_FOUND",
    );
    expect((await errorOf(core.content.getVersionSnapshot(actor, randomUUID(), version.id))).code).toBe(
      "NOT_FOUND",
    );
  });
});
