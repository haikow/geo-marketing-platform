// 入口处的乐观跳转：没有会话 Cookie 的页面请求先去登录页，省一次往返。
// 跳转规则在 @geo-platform/shared 的 entryRedirect 里，有测试覆盖；这里只是薄壳。
// 这里不做任何权限判断，每个页面和接口仍各自校验会话与负责人。
import { entryRedirect } from "@geo-platform/shared";
import { type NextRequest, NextResponse } from "next/server";

/** Better Auth 的会话 Cookie；HTTPS 下带 __Secure- 前缀，过长时会分段。 */
const SESSION_COOKIE_PREFIXES = ["better-auth.session_token", "__Secure-better-auth.session_token"];

function hasSessionCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some((cookie) => SESSION_COOKIE_PREFIXES.some((prefix) => cookie.name.startsWith(prefix)));
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const target = entryRedirect({ pathname, search, hasSessionCookie: hasSessionCookie(request) });
  return target ? NextResponse.redirect(new URL(target, request.url)) : NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
