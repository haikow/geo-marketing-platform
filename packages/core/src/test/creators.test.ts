// 达人库与建联（PRD GEO-AIG-007 KOL 外联的延伸）：爆款作者自动沉淀成达人，员工认领后登记邀约、回复和跟进。
// 系统只记录员工实际做过的事：不自动获取联系方式，也不代发消息；对方拒绝后不再跟进。

import { randomUUID } from "node:crypto";
import { DEFAULT_BOT_SCOPES } from "@geo-platform/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AssetStore, type Core, createCore, systemActor } from "../index.ts";
import { actorOf, createEmployee, errorOf } from "./helpers.ts";
import {
  exportedImagePost,
  exportedVideoPost,
  type InstaHubFixture,
  makeInstaHubDir,
  memoryStore,
  rankItem,
} from "./instahub-fixture.ts";

const COAT = "thegracecoat";

describe("达人库与建联", () => {
  let core: Core;
  let hub: InstaHubFixture;
  let admin: ReturnType<typeof actorOf>;
  let alice: ReturnType<typeof actorOf>;
  let bob: ReturnType<typeof actorOf>;

  beforeEach(async () => {
    hub = await makeInstaHubDir();
    const store = memoryStore();
    core = createCore({ llm: null, queue: null, assetStore: store.store as AssetStore });
    admin = actorOf(await createEmployee(core, { username: "admin", role: "admin" }));
    alice = actorOf(await createEmployee(core, { username: "alice" }));
    bob = actorOf(await createEmployee(core, { username: "bob" }));
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n${exportedImagePost()}\n`,
      "out/rank.json": "[]",
    });
    await core.viral.importFromInstaHub(systemActor(), { requestId: randomUUID(), dir: hub.dir });
  });

  afterEach(async () => {
    await hub.remove();
  });

  /** 达人库里的一位达人 */
  async function creator(username: string, actor = alice) {
    const found = (await core.creators.list(actor, {})).items.find((item) => item.username === username);
    if (!found) throw new Error(`达人库里应有 ${username}`);
    return found;
  }

  const outreach = (extra: Record<string, unknown> = {}) => ({
    requestId: randomUUID(),
    kind: "outreach",
    text: "通过主页上的邮箱发了合作邀约",
    ...extra,
  });

  it("爆款作者自动进达人库；也可以手工登记；重复的账号名只存一份，同一个 requestId 只登记一次", async () => {
    const list = await core.creators.list(alice, {});
    expect(list.items.map((item) => item.username).sort()).toEqual(["nasa", COAT]);
    expect(list.items[0]).toMatchObject({
      platform: "instagram",
      status: "candidate",
      ownerId: null,
      ownerName: null,
      source: "instahub",
      contact: null,
      canManage: false,
      postCount: 1,
      hotCount: 0,
    });
    expect(list).toMatchObject({ total: 2, nextCursor: null });
    expect(list.counts).toEqual({
      all: 2,
      candidate: 2,
      contacted: 0,
      replied: 0,
      collaborating: 0,
      declined: 0,
    });
    // 达人的帖子数和上榜数是按帖子实时汇总的：instaHub 重新排名、再导入一次，这里跟着变
    await hub.write({ "out/rank.json": `[${rankItem(1)}]` });
    await core.viral.importFromInstaHub(systemActor(), { requestId: randomUUID(), dir: hub.dir });
    expect(await creator(COAT)).toMatchObject({
      postCount: 1,
      hotCount: 1,
      bestRank: 1,
      bestScore: 987654.3,
    });

    const input = {
      requestId: randomUUID(),
      platform: "xiaohongshu",
      username: "旅行日记",
      profileUrl: "https://www.xiaohongshu.com/user/profile/abc",
      note: "街拍",
    };
    const added = await core.creators.add(alice, input);
    expect(added).toMatchObject({
      platform: "xiaohongshu",
      username: "旅行日记",
      ownerId: alice.userId,
      canManage: true,
      status: "candidate",
      source: "manual",
      contact: "",
      profileUrl: "https://www.xiaohongshu.com/user/profile/abc",
      postCount: 0,
    });
    expect((await core.creators.add(alice, input)).id).toBe(added.id);

    // Instagram 的账号名不区分大小写：同一个人只存一份
    const duplicate = await errorOf(
      core.creators.add(bob, { requestId: randomUUID(), platform: "instagram", username: "TheGraceCoat" }),
    );
    expect(duplicate.code).toBe("CONFLICT");
    expect((await core.creators.list(alice, {})).total).toBe(3);
  });

  it("没人负责的达人谁都可以认领；认领后别人读写都按“不存在”处理，管理员例外", async () => {
    const target = await creator(COAT);

    const claimed = await core.creators.claim(alice, target.id);
    expect(claimed).toMatchObject({ ownerId: alice.userId, canManage: true });

    // 别人改不了、认领不了、也登记不了
    expect((await errorOf(core.creators.update(bob, target.id, { note: "改一下" }))).code).toBe("NOT_FOUND");
    expect((await errorOf(core.creators.claim(bob, target.id))).code).toBe("NOT_FOUND");
    expect((await errorOf(core.creators.logEvent(bob, target.id, outreach()))).code).toBe("NOT_FOUND");

    // 达人主档是共享的：别人照常看得到这位达人和他的帖子，只是联系方式和建联经过不给看
    const forBob = await core.creators.get(bob, target.id);
    expect(forBob).toMatchObject({
      ownerId: alice.userId,
      // 列表和详情里带上负责人的名字，别人就知道该找谁、不用重复去联系
      ownerName: "alice",
      canManage: false,
      contact: null,
      events: [],
    });
    expect(forBob.posts.map((post) => post.permalink)).toEqual(["https://www.instagram.com/p/DZkhs6eNtup/"]);
    expect((await core.creators.list(bob, {})).items.find((item) => item.id === target.id)).toMatchObject({
      ownerId: alice.userId,
      canManage: false,
      contact: null,
    });
    expect(
      (await core.creators.list(bob, { owner: "unassigned" })).items.map((item) => item.username),
    ).toEqual(["nasa"]);
    expect((await core.creators.list(bob, { owner: "mine" })).total).toBe(0);

    await core.creators.update(admin, target.id, { note: "管理员代改" });
    expect((await core.creators.get(admin, target.id)).note).toBe("管理员代改");
  });

  it("登记一次邀约、回复和跟进，状态跟着变；排了下次跟进的到期时出现在“今日待跟进”", async () => {
    const target = await creator(COAT);
    // 还没登记过邀约，就不能登记跟进
    const early = await errorOf(
      core.creators.logEvent(alice, target.id, {
        requestId: randomUUID(),
        kind: "follow_up",
        text: "又发了一条私信",
      }),
    );
    expect(early.code).toBe("INVALID_TRANSITION");

    const sent = await core.creators.logEvent(
      alice,
      target.id,
      outreach({ nextFollowUpDate: "2099-01-01", happenedAt: "2026-12-01T10:00:00Z" }),
    );
    expect(sent).toMatchObject({ kind: "outreach", fromStatus: "candidate", toStatus: "contacted" });
    // 没人负责的达人，登记的人就成为负责人
    const after = await core.creators.get(alice, target.id);
    expect(after).toMatchObject({
      status: "contacted",
      ownerId: alice.userId,
      canManage: true,
      nextFollowUpDate: "2099-01-01",
    });
    expect(after.lastContactAt?.toISOString()).toBe("2026-12-01T10:00:00.000Z");
    // 还没到期：不在今日待跟进里
    expect((await core.creators.list(alice, {})).dueToday).toEqual([]);

    await core.creators.logEvent(alice, target.id, {
      requestId: randomUUID(),
      kind: "reply",
      text: "对方回复说有兴趣，想了解产品",
    });
    expect((await core.creators.get(alice, target.id)).status).toBe("replied");

    // 登记跟进后，原先排的下次跟进视为已办，清掉；要再约就在同一次里填新的日期
    await core.creators.logEvent(alice, target.id, {
      requestId: randomUUID(),
      kind: "follow_up",
      text: "又发了一封邮件，附了产品资料",
    });
    expect((await core.creators.get(alice, target.id)).nextFollowUpDate).toBeNull();

    // 时间线新的在前
    const detail = await core.creators.get(alice, target.id);
    expect(detail.events.map((event) => event.kind)).toEqual(["follow_up", "reply", "outreach"]);
    expect(detail.posts.map((post) => post.permalink)).toEqual(["https://www.instagram.com/p/DZkhs6eNtup/"]);

    // 同一个 requestId 只记一次
    const note = { requestId: randomUUID(), kind: "note", text: "对方偏好周末拍" };
    const first = await core.creators.logEvent(alice, target.id, note);
    expect((await core.creators.logEvent(alice, target.id, note)).id).toBe(first.id);
    expect((await core.creators.get(alice, target.id)).events).toHaveLength(4);

    // 约在今天或以前跟进的，出现在今日待跟进
    await core.creators.update(alice, target.id, { status: "collaborating", nextFollowUpDate: "2020-01-01" });
    const due = (await core.creators.list(alice, {})).dueToday;
    expect(due.map((item) => item.id)).toEqual([target.id]);
    expect(due[0]).toMatchObject({ status: "collaborating", nextFollowUpDate: "2020-01-01" });
    expect((await core.creators.list(alice, { status: "collaborating" })).total).toBe(1);
    // 日期不是真实存在的日子时不收
    expect(
      (await errorOf(core.creators.update(alice, target.id, { nextFollowUpDate: "2026-02-30" }))).code,
    ).toBe("VALIDATION");
  });

  it("对方拒绝后不再跟进：不能再登记邀约或跟进，排好的下次跟进清掉；备注仍可写，标错了由负责人改回来", async () => {
    const target = await creator(COAT);
    await core.creators.claim(alice, target.id);
    await core.creators.logEvent(alice, target.id, outreach({ nextFollowUpDate: "2099-01-02" }));

    await core.creators.logEvent(alice, target.id, {
      requestId: randomUUID(),
      kind: "declined",
      text: "对方说不接推广",
    });
    expect(await core.creators.get(alice, target.id)).toMatchObject({
      status: "declined",
      nextFollowUpDate: null,
    });

    const blocked = await errorOf(core.creators.logEvent(alice, target.id, outreach({ text: "再问一次" })));
    expect(blocked).toMatchObject({ code: "INVALID_TRANSITION", message: expect.stringContaining("已拒绝") });
    expect(
      (
        await errorOf(
          core.creators.logEvent(alice, target.id, {
            requestId: randomUUID(),
            kind: "follow_up",
            text: "再问一次",
          }),
        )
      ).code,
    ).toBe("INVALID_TRANSITION");
    expect(
      (await errorOf(core.creators.update(alice, target.id, { nextFollowUpDate: "2099-01-03" }))).code,
    ).toBe("VALIDATION");
    // 标拒绝的同时又约了下次跟进：自相矛盾
    const contradiction = await errorOf(
      core.creators.logEvent(alice, target.id, {
        requestId: randomUUID(),
        kind: "declined",
        text: "再次拒绝",
        nextFollowUpDate: "2099-01-03",
      }),
    );
    expect(contradiction.code).toBe("VALIDATION");
    expect((await core.creators.list(alice, {})).dueToday).toEqual([]);

    // 备注照常能写，状态不变
    await core.creators.logEvent(alice, target.id, {
      requestId: randomUUID(),
      kind: "note",
      text: "半年后再看",
    });
    expect((await core.creators.get(alice, target.id)).status).toBe("declined");

    // 标错了：负责人在资料里把状态改回来，之后可以继续登记
    await core.creators.update(alice, target.id, { status: "contacted" });
    await core.creators.logEvent(alice, target.id, {
      requestId: randomUUID(),
      kind: "follow_up",
      text: "其实是误会",
    });
    expect((await core.creators.get(alice, target.id)).status).toBe("contacted");

    // 还没发生的时间不收
    const future = await errorOf(
      core.creators.logEvent(alice, target.id, outreach({ happenedAt: "2999-01-01T00:00:00Z" })),
    );
    expect(future.code).toBe("VALIDATION");
  });

  it("联系方式只对负责人和管理员可见", async () => {
    const target = await creator(COAT);
    await core.creators.claim(alice, target.id);
    await core.creators.update(alice, target.id, { contact: "邮箱 hello@example.com", followers: 12000 });

    expect((await core.creators.get(alice, target.id)).contact).toBe("邮箱 hello@example.com");
    expect((await core.creators.get(admin, target.id)).contact).toBe("邮箱 hello@example.com");
    expect((await core.creators.list(admin, {})).items.find((item) => item.id === target.id)?.contact).toBe(
      "邮箱 hello@example.com",
    );
    // 别人在列表和详情里都看不到
    expect((await core.creators.get(bob, target.id)).contact).toBeNull();
    expect(
      (await core.creators.list(bob, {})).items.find((item) => item.id === target.id)?.contact,
    ).toBeNull();

    const detail = await core.creators.get(alice, target.id);
    expect(detail).toMatchObject({ followers: 12000, postCount: 1, events: [] });
  });

  it("没有登记权限的身份不能写；没有查看权限的身份连列表都读不了", async () => {
    const target = await creator(COAT);
    const readOnly = { userId: bob.userId, via: "api" as const, scopes: ["viral:read" as const] };
    const outsider = { userId: bob.userId, via: "api" as const, scopes: ["content:read" as const] };

    expect((await errorOf(core.creators.list(outsider, {}))).code).toBe("FORBIDDEN");
    expect((await core.creators.list(readOnly, {})).total).toBe(2);
    expect(
      (
        await errorOf(
          core.creators.add(readOnly, { requestId: randomUUID(), platform: "tiktok", username: "a" }),
        )
      ).code,
    ).toBe("FORBIDDEN");
    expect((await errorOf(core.creators.claim(readOnly, target.id))).code).toBe("FORBIDDEN");
    expect((await errorOf(core.creators.logEvent(readOnly, target.id, outreach()))).code).toBe("FORBIDDEN");
    expect((await errorOf(core.creators.update(readOnly, target.id, { note: "x" }))).code).toBe("FORBIDDEN");

    // 默认范围的 bot 令牌没有达人库的范围：要用就得在签发时明确加上
    const bot = { userId: bob.userId, via: "mcp" as const, scopes: DEFAULT_BOT_SCOPES };
    expect((await errorOf(core.creators.list(bot, {}))).code).toBe("FORBIDDEN");
  });

  it("达人编号不是 UUID 时按输入有误返回，不当成服务故障", async () => {
    expect((await errorOf(core.creators.get(alice, "abc"))).code).toBe("VALIDATION");
    expect((await errorOf(core.creators.claim(alice, "1"))).code).toBe("VALIDATION");
    expect((await errorOf(core.creators.update(alice, "1", { note: "x" }))).code).toBe("VALIDATION");
    expect((await errorOf(core.creators.logEvent(alice, "1", outreach()))).code).toBe("VALIDATION");
  });
});
