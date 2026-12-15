// HTTP 入口（/api/v1、MCP、登录）的公共部分：鉴权、同源校验、错误码到状态码的映射。
import { trustedOrigins } from "@geo-platform/config";
import { type Actor, getCore } from "@geo-platform/core";
import type { ActorVia } from "@geo-platform/db";
import { DomainError, type ErrorCode, HTTP_STATUS_BY_CODE, isDomainError } from "@geo-platform/shared";

export function errorResponse(code: ErrorCode, message: string, details?: unknown): Response {
  const error = details === undefined ? { code, message } : { code, message, details };
  return Response.json({ error }, { status: HTTP_STATUS_BY_CODE[code] });
}

/** 领域错误原样返回；未知错误只给一句通用提示，细节留在服务端日志里。 */
export function toErrorResponse(error: unknown): Response {
  if (isDomainError(error)) return errorResponse(error.code, error.message, error.details);
  console.error("[api] 未处理的错误", error);
  return errorResponse("INTERNAL", "服务暂时不可用，请稍后再试");
}

export const UNAUTHORIZED_MESSAGE = "请先登录，或在请求头带上 bot 令牌：Authorization: Bearer geobot_…";

/** 从请求头解析操作者：浏览器会话、会话 Bearer 令牌或 bot 令牌。 */
export async function authenticate(
  request: Request,
  via?: ActorVia,
): Promise<{ actor: Actor } | { response: Response }> {
  const actor = await getCore().identity.resolveActor(request.headers, via);
  return actor ? { actor } : { response: errorResponse("UNAUTHORIZED", UNAUTHORIZED_MESSAGE) };
}

const UNTRUSTED_ORIGIN_MESSAGE =
  "请求来源不受信任：请从本站页面操作；如果一直出现，请联系管理员检查站点地址配置";

/**
 * 带 Cookie 的写请求必须同源，防止跨站伪造；使用 Bearer 令牌的请求不依赖 Cookie，不受此限。
 * 首选浏览器自己标记的 Sec-Fetch-Site（页面脚本改不了这个头），站点地址怎么配置都认；
 * 没有这个头的旧浏览器退回到比对 Origin。两者都对不上按不可信处理。返回 null 表示通过。
 */
export function sameOriginGuard(request: Request): Response | null {
  if (request.method === "GET" || request.method === "HEAD" || request.headers.has("authorization")) {
    return null;
  }
  if (request.headers.get("sec-fetch-site") === "same-origin") return null;
  const origin = request.headers.get("origin");
  if (origin && trustedOrigins().includes(origin)) return null;
  return errorResponse("FORBIDDEN", UNTRUSTED_ORIGIN_MESSAGE);
}

/** URL 上的查询参数都是字符串：去掉空值，把数字与布尔字段转换成对应类型，再交给契约校验。 */
export function queryInput(
  params: URLSearchParams,
  numericKeys: readonly string[] = [],
  booleanKeys: readonly string[] = [],
): Record<string, string | number | boolean> {
  const input: Record<string, string | number | boolean> = {};
  for (const [key, value] of params) {
    if (value === "" || value === undefined || value === null) continue;
    if (numericKeys.includes(key)) {
      input[key] = Number(value);
    } else if (booleanKeys.includes(key)) {
      if (value === "true" || value === "1") input[key] = true;
      else if (value === "false" || value === "0") input[key] = false;
    } else {
      input[key] = value;
    }
  }
  return input;
}

/** 不带请求体的方法：GET、HEAD 用来读，DELETE 只带地址。 */
const BODYLESS_METHODS = new Set(["GET", "HEAD", "DELETE"]);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 地址上的记录编号：格式不对直接按输入有误返回，不让它变成一句“服务暂时不可用”。 */
export function uuidParam(value: string | null | undefined, label: string): string {
  if (value && UUID_PATTERN.test(value)) return value;
  throw new DomainError("VALIDATION", `${label}格式有误`);
}

/** 公开上报接口的跨域响应头：落地页可能在别的域名上；请求不带任何凭据，所以允许任意来源。 */
const PUBLIC_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export function publicOptionsResponse(): Response {
  return new Response(null, { status: 204, headers: PUBLIC_CORS_HEADERS });
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  // 不带参数的写请求（比如“使用原请求重试”）请求体就是空的：按空对象处理，
  // 页面和直接调接口的 AI 客户端都不必为了通过校验特意写一个 "{}"。
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError("VALIDATION", "请求体不是合法的 JSON");
  }
}

interface RouteContextWithParams<P> {
  params?: Promise<P>;
}

/**
 * 接口路由的统一外壳：鉴权 → 同源校验 → 业务 → JSON。
 * 先鉴权是为了让没带凭据的调用方看到 401，而不是一句无关的“来源不受信任”。
 * 业务函数直接调用 core，返回普通对象即可；抛出的领域错误会按错误码转成状态码。
 */
export function apiRoute<P = Record<string, never>>(options: {
  via?: ActorVia;
  handler: (context: {
    request: Request;
    params: P;
    actor: Actor;
    body: unknown;
  }) => Promise<Response | unknown>;
}) {
  return async (request: Request, ctx: RouteContextWithParams<P>): Promise<Response> => {
    try {
      const auth = await authenticate(request, options.via);
      if ("response" in auth) return auth.response;
      const guard = sameOriginGuard(request);
      if (guard) return guard;
      const params = ctx.params ? await ctx.params : ({} as P);
      const body = BODYLESS_METHODS.has(request.method) ? undefined : await readJson(request);
      const result = await options.handler({ request, params, actor: auth.actor, body });
      return result instanceof Response ? result : Response.json(result ?? { ok: true });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

/**
 * 推广链路上公开接口的外壳：访客没有登录，所以不做鉴权和同源校验，也完全不读会话。
 * 只用于跳转和上报动作这类不涉及个人数据的接口；业务函数同样直接调用 core。
 */
export function publicRoute<P = Record<string, string>>(options: {
  /** 出错时也要带上跨域头，落地页才看得到错误原因 */
  cors?: boolean;
  handler: (context: { request: Request; params: P; body: unknown }) => Promise<Response>;
}) {
  return async (request: Request, ctx: RouteContextWithParams<P>): Promise<Response> => {
    let response: Response;
    try {
      const params = ctx.params ? await ctx.params : ({} as P);
      const body = BODYLESS_METHODS.has(request.method) ? undefined : await readJson(request);
      response = await options.handler({ request, params, body });
    } catch (error) {
      response = toErrorResponse(error);
    }
    if (options.cors) {
      for (const [name, value] of Object.entries(PUBLIC_CORS_HEADERS)) response.headers.set(name, value);
    }
    return response;
  };
}
