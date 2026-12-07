// 登录入口的统一行为：页面和 HTTP API 都调用它，不直接把 Better Auth 的报错透给用户。

import { type Db, loginThrottleTable } from "@geo-platform/db";
import { eq, lt, sql } from "drizzle-orm";
import { AUTH_BASE_PATH, type Auth } from "./auth.ts";

/** PRD 2.1：账号或密码错误、账号未开通或停用，对外是同一句话。 */
export const LOGIN_FAILED_MESSAGE = "账号或密码不正确，或账号不可用。";
export const LOGIN_THROTTLED_MESSAGE = "尝试次数过多，请稍后再试";

export type SignInResult =
  | { ok: true; userId: string; setCookie: string[] }
  | { ok: false; reason: "invalid"; message: string; status: 401 }
  | { ok: false; reason: "throttled"; message: string; status: 429 };

/** 同一个登录名连续失败这么多次后，在下面的窗口内拒绝登录（PRD 2.1“连续失败需限频”）。 */
export const MAX_LOGIN_FAILURES = 5;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;

/** 需要从原始请求带到登录处理里的请求头：客户端地址（用于防洪式的请求限频）与浏览器标识。 */
const FORWARDED_REQUEST_HEADERS = ["x-forwarded-for", "x-real-ip", "cf-connecting-ip", "user-agent"];

/**
 * 记一次登录尝试并返回该登录名目前的连续失败次数。
 * 先计数再校验密码，所以同时发来的一批请求拿到的计数各不相同，超过上限的那些不会走到密码校验；
 * 窗口过期后从头再数。顺手清掉早就过期的行，表不会一直变大。
 * 这次尝试最终没有校验密码时（已被限频挡住），调用方要用 withdrawAttempt 把它退回去。
 */
async function countAttempt(
  db: Db,
  username: string,
  now: Date,
): Promise<{ failures: number; windowStartedAt: Date }> {
  const windowStart = new Date(now.getTime() - LOGIN_FAILURE_WINDOW_MS);
  return db.transaction(async (tx) => {
    await tx
      .delete(loginThrottleTable)
      .where(lt(loginThrottleTable.windowStartedAt, new Date(now.getTime() - 2 * LOGIN_FAILURE_WINDOW_MS)));
    const [row] = await tx
      .insert(loginThrottleTable)
      .values({ username, failures: 1, windowStartedAt: now })
      .onConflictDoUpdate({
        target: loginThrottleTable.username,
        set: {
          failures: sql`case when ${loginThrottleTable.windowStartedAt} < ${windowStart} then 1 else ${loginThrottleTable.failures} + 1 end`,
          windowStartedAt: sql`case when ${loginThrottleTable.windowStartedAt} < ${windowStart} then ${now} else ${loginThrottleTable.windowStartedAt} end`,
        },
      })
      .returning({
        failures: loginThrottleTable.failures,
        windowStartedAt: loginThrottleTable.windowStartedAt,
      });
    if (!row) throw new Error("登录失败计数写入失败");
    return row;
  });
}

/** 这次尝试没有走到密码校验，不算一次失败：把刚才加上的计数退回去。 */
async function withdrawAttempt(db: Db, username: string): Promise<void> {
  await db
    .update(loginThrottleTable)
    .set({ failures: sql`greatest(${loginThrottleTable.failures} - 1, 0)` })
    .where(eq(loginThrottleTable.username, username));
}

/**
 * 用登录名和密码登录。连续失败按登录名限频，与来源地址无关：
 * 办公室共用一个出口地址时，同事登录成功不会被算进去。
 * 成功时返回要写回浏览器的会话 Cookie。
 */
export async function signInWithPassword(
  db: Db,
  auth: Auth,
  input: { username: string; password: string },
  headers: Headers = new Headers(),
): Promise<SignInResult> {
  const username = input.username.trim().toLowerCase();
  if (!username || !input.password) {
    return { ok: false, reason: "invalid", message: LOGIN_FAILED_MESSAGE, status: 401 };
  }

  // 被限频挡住的尝试没有校验密码，不留下计数；退回失败只影响计数大小，不影响这次拒绝。
  const throttled = async (): Promise<SignInResult> => {
    try {
      await withdrawAttempt(db, username);
    } catch (error) {
      console.error("[登录] 退回失败计数出错", error);
    }
    return { ok: false, reason: "throttled", message: LOGIN_THROTTLED_MESSAGE, status: 429 };
  };

  const now = new Date();
  const attempt = await countAttempt(db, username, now);
  if (
    attempt.failures > MAX_LOGIN_FAILURES &&
    now.getTime() - attempt.windowStartedAt.getTime() < LOGIN_FAILURE_WINDOW_MS
  ) {
    return throttled();
  }

  const forwarded: Record<string, string> = { "content-type": "application/json" };
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = headers.get(name);
    if (value) forwarded[name] = value;
  }
  // 走完整的请求处理流程，Better Auth 自己的按地址限频才会生效；直接调用 auth.api 不经过限频。
  const request = new Request(new URL(`${AUTH_BASE_PATH}/sign-in/username`, auth.options.baseURL), {
    method: "POST",
    headers: forwarded,
    body: JSON.stringify({ username: input.username, password: input.password }),
  });
  const response = await auth.handler(request);

  if (response.status === 429) {
    // 这是按来源地址的防洪在挡，不是密码错误：不能算到这个登录名的连续失败里，
    // 否则密码正确的人在拥挤的网络下重试几次，账号就会被锁住。
    return throttled();
  }

  const body = (await response.json().catch(() => null)) as { user?: { id?: string } } | null;
  const userId = body?.user?.id;
  if (!response.ok || !userId) {
    return { ok: false, reason: "invalid", message: LOGIN_FAILED_MESSAGE, status: 401 };
  }

  // 登录成功，连续失败清零。清零失败不影响这次登录，只是下次失败会接着上一轮的计数。
  try {
    await db.delete(loginThrottleTable).where(eq(loginThrottleTable.username, username));
  } catch (error) {
    console.error("[登录] 清除失败计数出错", error);
  }
  return { ok: true, userId, setCookie: response.headers.getSetCookie() };
}
