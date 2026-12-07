// 退出登录：注销会话并让浏览器清掉 Cookie。
import { getCore } from "@geo-platform/core";
import { sameOriginGuard } from "@/lib/server/http";

export async function POST(request: Request) {
  const guard = sameOriginGuard(request);
  if (guard) return guard;

  const signedOut = await getCore()
    .identity.auth()
    .api.signOut({ headers: request.headers, asResponse: true });
  const response = Response.json({ ok: true });
  for (const cookie of signedOut.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
  return response;
}
