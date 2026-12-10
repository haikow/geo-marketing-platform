// 登录。失败原因对外统一（PRD 2.1），连续失败会被限频。
import { getCore, LOGIN_FAILED_MESSAGE } from "@geo-platform/core";
import { sameOriginGuard } from "@/lib/server/http";

export async function POST(request: Request) {
  const guard = sameOriginGuard(request);
  if (guard) return guard;
  const body = (await request.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
  const username = typeof body?.username === "string" ? body.username : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (username.trim().length === 0 || password.length === 0) {
    return Response.json({ ok: false, message: LOGIN_FAILED_MESSAGE }, { status: 401 });
  }

  const core = getCore();
  const result = await core.identity.signIn({ username, password }, request.headers);
  if (!result.ok) {
    return Response.json({ ok: false, message: result.message }, { status: result.status });
  }

  const employee = await core.identity.getEmployee(result.userId).catch(() => null);
  const defaultPath = employee?.postingEligible ? "/overview" : "/";

  const response = Response.json({ ok: true, user: { id: result.userId }, defaultPath });
  for (const cookie of result.setCookie) response.headers.append("set-cookie", cookie);
  return response;
}
