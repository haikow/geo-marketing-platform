import { auditLogTable, getDb, loginThrottleTable } from "@geo-platform/db";
import { DEFAULT_BOT_SCOPES } from "@geo-platform/shared";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  type Actor,
  type Core,
  type EmployeeView,
  LOGIN_FAILED_MESSAGE,
  LOGIN_FAILURE_WINDOW_MS,
  LOGIN_THROTTLED_MESSAGE,
  MAX_LOGIN_FAILURES,
  systemActor,
} from "../index.ts";
import {
  actorOf,
  createEmployee,
  createTestCore,
  errorOf,
  seedCatalogForTest,
  TEST_PASSWORD,
} from "./helpers.ts";

let core: Core;
let alice: EmployeeView;
let bob: EmployeeView;
let admin: EmployeeView;
let testIndex = 0;

let clientIp = "";

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  // 每个用例一个新的登录实例和一个新的客户端地址：按地址的防洪计数在进程内存里，用例之间互不影响。
  globalThis.__geoPlatformAuth = undefined;
  clientIp = `198.51.100.${testIndex + 1}`;
  testIndex += 1;
  alice = await createEmployee(core, { username: "alice", postingEligible: true });
  bob = await createEmployee(core, { username: "bob" });
  admin = await createEmployee(core, { username: "admin", role: "admin" });
});

/** 从当前用例的客户端地址发来的登录请求。 */
function signIn(username: string, password = TEST_PASSWORD) {
  return core.identity.signIn({ username, password }, new Headers({ "x-forwarded-for": clientIp }));
}

async function sessionCookie(username: string): Promise<string> {
  const result = await signIn(username);
  if (!result.ok) throw new Error("登录应成功");
  return result.setCookie.map((value) => value.split(";")[0]).join("; ");
}

const sessionHeaders = (cookie: string) => new Headers({ cookie });

describe("登录与会话（PRD 2.1）", () => {
  it("登录成功后拿到会话；操作者的能力由员工身份决定", async () => {
    const result = await signIn("alice");
    expect(result).toMatchObject({ ok: true, userId: alice.id });
    if (!result.ok) throw new Error("登录应成功");
    expect(result.setCookie.join("; ")).toContain("better-auth.session_token=");

    const aliceActor = await core.identity.resolveActor(sessionHeaders(await sessionCookie("alice")));
    const bobActor = await core.identity.resolveActor(sessionHeaders(await sessionCookie("bob")));
    const adminActor = await core.identity.resolveActor(sessionHeaders(await sessionCookie("admin")));

    expect(aliceActor).toMatchObject({ userId: alice.id, via: "web" });
    // 员工都能登记自己的监测证据（PRD 4.4“本人业务记录读取、编辑及确认”）；
    // 有发帖资格的员工才能确认发布；管理员另有管理范围。
    expect(aliceActor?.scopes).toEqual([
      "content:read",
      "content:write",
      "generation:request",
      "geo:read",
      "geo:write",
      "viral:read",
      "viral:write",
      "publish:confirm",
    ]);
    expect(bobActor?.scopes).toEqual([
      "content:read",
      "content:write",
      "generation:request",
      "geo:read",
      "geo:write",
      "viral:read",
      "viral:write",
    ]);
    expect(adminActor?.scopes).toEqual([
      "content:read",
      "content:write",
      "generation:request",
      "geo:read",
      "geo:write",
      "viral:read",
      "viral:write",
      "admin",
    ]);

    expect(await core.identity.resolveActor(new Headers())).toBeNull();
  });

  it("密码错误、账号不存在、账号停用：对外是同一句话，不泄露是哪一项不对", async () => {
    await core.identity.disableEmployee(bob.id, "试用期结束");

    const wrongPassword = await signIn("alice", "definitely-wrong");
    const unknownAccount = await signIn("nosuchuser");
    const banned = await signIn("bob");

    for (const result of [wrongPassword, unknownAccount, banned]) {
      expect(result).toEqual({ ok: false, reason: "invalid", message: LOGIN_FAILED_MESSAGE, status: 401 });
    }
  });

  const throttled = { ok: false, reason: "throttled", message: LOGIN_THROTTLED_MESSAGE, status: 429 };

  it("同一登录名连续失败 5 次后被限频，期间密码正确也进不来", async () => {
    for (let attempt = 0; attempt < MAX_LOGIN_FAILURES; attempt++) {
      expect((await signIn("alice", "wrong")).ok).toBe(false);
    }
    expect(await signIn("alice")).toEqual(throttled);
    // 换一个来源地址也绕不过去：限频按登录名计数，与地址无关。
    const elsewhere = await core.identity.signIn(
      { username: "alice", password: TEST_PASSWORD },
      new Headers({ "x-forwarded-for": "203.0.113.9" }),
    );
    expect(elsewhere).toEqual(throttled);
    // 别的账号不受影响。
    expect((await signIn("bob")).ok).toBe(true);
  });

  it("同时发来的一批登录请求不会都走到密码校验", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => signIn("alice", "wrong")));

    expect(results.filter((result) => !result.ok && result.reason === "invalid")).toHaveLength(
      MAX_LOGIN_FAILURES,
    );
    expect(results.filter((result) => !result.ok && result.reason === "throttled")).toHaveLength(
      12 - MAX_LOGIN_FAILURES,
    );
  });

  it("登录成功不计入限频，并把之前的连续失败清零", async () => {
    // 办公室共用一个出口地址：同一地址下连续成功登录很多次也不会被限频。
    for (let attempt = 0; attempt < 12; attempt++) {
      expect((await signIn("alice")).ok).toBe(true);
    }

    for (let attempt = 0; attempt < MAX_LOGIN_FAILURES - 1; attempt++) {
      expect((await signIn("bob", "wrong")).ok).toBe(false);
    }
    expect((await signIn("bob")).ok).toBe(true);
    // 清零后重新开始数：再失败 4 次仍可登录。
    for (let attempt = 0; attempt < MAX_LOGIN_FAILURES - 1; attempt++) {
      expect((await signIn("bob", "wrong")).ok).toBe(false);
    }
    expect((await signIn("bob")).ok).toBe(true);
  });

  it("被按地址的防洪挡住的尝试不算密码错误，不会锁住登录名", async () => {
    // 防洪按来源地址计数：同一地址一分钟内最多 30 次登录，之后的请求不校验密码、直接拒绝。
    const busyNetwork = new Headers({ "x-forwarded-for": "203.0.113.200" });
    for (let attempt = 0; attempt < 30; attempt++) {
      expect(
        (await core.identity.signIn({ username: "alice", password: TEST_PASSWORD }, busyNetwork)).ok,
      ).toBe(true);
    }
    for (let attempt = 0; attempt < MAX_LOGIN_FAILURES + 1; attempt++) {
      expect(await core.identity.signIn({ username: "alice", password: TEST_PASSWORD }, busyNetwork)).toEqual(
        throttled,
      );
    }

    // 换一个网络后，正确的密码仍然能登录：刚才被挡的几次没有记到 alice 名下。
    const elsewhere = await core.identity.signIn(
      { username: "alice", password: TEST_PASSWORD },
      new Headers({ "x-forwarded-for": "203.0.113.201" }),
    );
    expect(elsewhere).toMatchObject({ ok: true, userId: alice.id });
  });

  it("不存在的登录名同样被限频；窗口过后重新计数", async () => {
    for (let attempt = 0; attempt < MAX_LOGIN_FAILURES; attempt++) {
      await signIn("ghost_user", "wrong");
    }
    expect(await signIn("ghost_user", "wrong")).toEqual(throttled);

    // 把这一轮失败的起点拨到窗口之前：下一次尝试重新计数。
    await getDb()
      .update(loginThrottleTable)
      .set({ windowStartedAt: new Date(Date.now() - LOGIN_FAILURE_WINDOW_MS - 1_000) })
      .where(eq(loginThrottleTable.username, "ghost_user"));
    expect(await signIn("ghost_user", "wrong")).toMatchObject({ ok: false, reason: "invalid" });
    const [row] = await getDb()
      .select({ failures: loginThrottleTable.failures })
      .from(loginThrottleTable)
      .where(eq(loginThrottleTable.username, "ghost_user"));
    expect(row?.failures).toBe(1);
  });

  it("停用后旧会话立即失效，且不能再登录；恢复后可以重新登录", async () => {
    const cookie = await sessionCookie("alice");
    expect(await core.identity.resolveActor(sessionHeaders(cookie))).not.toBeNull();

    await core.identity.disableEmployee(alice.id, "试用期结束");

    expect(await core.identity.resolveActor(sessionHeaders(cookie))).toBeNull();
    expect((await signIn("alice")).ok).toBe(false);

    await core.identity.enableEmployee(alice.id);
    expect((await signIn("alice")).ok).toBe(true);
  });

  it("重设密码后旧密码与旧会话失效，新密码可以登录", async () => {
    const oldCookie = await sessionCookie("alice");
    await core.identity.resetPassword(alice.id, "a-new-password");

    expect(await core.identity.resolveActor(sessionHeaders(oldCookie))).toBeNull();
    expect((await signIn("alice")).ok).toBe(false);
    expect((await signIn("alice", "a-new-password")).ok).toBe(true);
  });
});

describe("bot 令牌（给 Grok bot 之类的 AI 客户端）", () => {
  const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

  it("令牌以所属员工身份行动，范围只限于授予的那些，默认不含确认发布", async () => {
    const { token, view } = await core.identity.createBotToken({
      ownerId: alice.id,
      name: "grok bot",
      scopes: DEFAULT_BOT_SCOPES,
      createdBy: "test",
    });
    expect(view.scopes).toEqual(DEFAULT_BOT_SCOPES);
    expect(token).toMatch(/^geobot_/);
    expect(view).not.toHaveProperty("tokenHash");

    const viaApi = await core.identity.resolveActor(bearer(token), "api");
    const viaMcp = await core.identity.resolveActor(bearer(token), "mcp");
    expect(viaApi).toMatchObject({
      userId: alice.id,
      via: "api",
      scopes: DEFAULT_BOT_SCOPES,
      tokenId: view.id,
    });
    expect(viaMcp).toMatchObject({ userId: alice.id, via: "mcp" });
    // 即使员工有发帖资格，令牌默认也没有“确认发布”。
    expect(viaApi?.scopes).not.toContain("publish:confirm");

    // 用令牌真的能干活，审计里记成“某人经 bot 操作”。
    if (!viaApi) throw new Error("令牌应能解析出操作者");
    const content = await core.content.saveDraft(viaApi, { title: "Via bot", body: "Written by a bot." });
    expect(content.ownerId).toBe(alice.id);
    // 经 bot 写入的稿件按 AI 稿处理：直接进入“待确认”，不能当成人工稿绕过确认。
    expect(content.sourceType).toBe("ai");
    expect(content.currentVersion).toMatchObject({ status: "pending_confirmation", sourceType: "ai" });
    expect(content.displayHint).toBe("ai_unconfirmed");
    const audits = await getDb()
      .select({ actor: auditLogTable.actorId, via: auditLogTable.actorVia, action: auditLogTable.action })
      .from(auditLogTable)
      .where(and(eq(auditLogTable.objectType, "content"), eq(auditLogTable.objectId, content.id)));
    expect(audits).toEqual([{ actor: alice.id, via: "api", action: "content.create" }]);
  });

  it("员工可以自助创建自己的令牌，范围不能超过本人；bot 令牌不能再派生令牌", async () => {
    const bobActor = await core.identity.resolveActor(sessionHeaders(await sessionCookie("bob")));
    if (!bobActor) throw new Error("应有会话");

    expect(
      await errorOf(
        core.identity.createOwnBotToken(bobActor, { name: "too much", scopes: ["publish:confirm"] }),
      ),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(
      await errorOf(core.identity.createOwnBotToken(bobActor, { name: "admin", scopes: ["admin"] })),
    ).toMatchObject({ code: "FORBIDDEN" });

    const own = await core.identity.createOwnBotToken(bobActor, { name: "my bot", scopes: ["content:read"] });
    const botActor = await core.identity.resolveActor(bearer(own.token), "mcp");
    expect(botActor).toMatchObject({ userId: bob.id, scopes: ["content:read"] });
    if (!botActor) throw new Error("令牌应能解析出操作者");
    expect(
      await errorOf(core.identity.createOwnBotToken(botActor, { name: "child", scopes: ["content:read"] })),
    ).toMatchObject({ code: "FORBIDDEN" });

    // bot 令牌也不能查看或吊销令牌；普通员工只能查看本人的。
    expect(await errorOf(core.identity.listBotTokens(botActor))).toMatchObject({ code: "FORBIDDEN" });
    expect(await errorOf(core.identity.revokeBotToken(botActor, own.view.id))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await errorOf(core.identity.listBotTokens(bobActor, alice.id))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await core.identity.listBotTokens(bobActor)).map((token) => token.id)).toEqual([own.view.id]);
    expect((await core.identity.listBotTokens(systemActor(), bob.id)).map((token) => token.id)).toEqual([
      own.view.id,
    ]);
  });

  it("令牌权限不超过所属员工：员工被取消发帖资格后，令牌里的确认发布随之失效", async () => {
    const { token } = await core.identity.createBotToken({
      ownerId: alice.id,
      name: "full access",
      scopes: [...DEFAULT_BOT_SCOPES, "publish:confirm"],
      createdBy: "test",
    });
    expect((await core.identity.resolveActor(bearer(token), "api"))?.scopes).toContain("publish:confirm");

    await core.identity.setPostingEligible(alice.id, false);

    expect((await core.identity.resolveActor(bearer(token), "api"))?.scopes).not.toContain("publish:confirm");
  });

  it("伪造、撤销、过期或员工停用后的令牌一律无效", async () => {
    expect(await core.identity.resolveActor(bearer("geobot_not_a_real_token"), "api")).toBeNull();

    const revoked = await core.identity.createBotToken({
      ownerId: alice.id,
      name: "revoked",
      scopes: DEFAULT_BOT_SCOPES,
      createdBy: "test",
    });
    await core.identity.revokeBotToken(systemActor(), revoked.view.id);
    expect(await core.identity.resolveActor(bearer(revoked.token), "api")).toBeNull();

    const expired = await core.identity.createBotToken({
      ownerId: alice.id,
      name: "expired",
      scopes: DEFAULT_BOT_SCOPES,
      expiresAt: new Date(Date.now() - 1_000),
      createdBy: "test",
    });
    expect(await core.identity.resolveActor(bearer(expired.token), "api")).toBeNull();

    const owned = await core.identity.createBotToken({
      ownerId: bob.id,
      name: "bob bot",
      scopes: DEFAULT_BOT_SCOPES,
      createdBy: "test",
    });
    // 普通员工不能撤销别人的令牌。
    expect(await errorOf(core.identity.revokeBotToken(actorOf(bob), revoked.view.id))).toMatchObject({
      code: "NOT_FOUND",
    });
    await core.identity.disableEmployee(bob.id, "离职");
    expect(await core.identity.resolveActor(bearer(owned.token), "api")).toBeNull();
  });

  it("普通员工不能开通或停用账号；只有管理范围可以", async () => {
    const bobActor: Actor = actorOf(bob);
    expect(await errorOf(core.identity.disableEmployee(alice.id, "x", bobActor))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await errorOf(core.identity.setPostingEligible(alice.id, true, bobActor))).toMatchObject({
      code: "FORBIDDEN",
    });
    await core.identity.setPostingEligible(bob.id, true, actorOf(admin));
    expect((await core.identity.findEmployeeByUsername("bob"))?.postingEligible).toBe(true);
  });

  it("开通重复的登录名：说清楚是登录名已被占用，而不是底层的英文错误", async () => {
    const error = await errorOf(
      core.identity.createEmployee({ username: "Alice", name: "另一个同名账号", password: TEST_PASSWORD }),
    );
    expect(error.code).toBe("CONFLICT");
    expect(error.message).toBe("登录名“alice”已被使用，换一个试试");
  });
});
