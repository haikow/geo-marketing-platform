// 页面入口的跳转规则。纯函数，不依赖 Next.js：apps/web/src/proxy.ts 只是它的薄壳。

/**
 * 登录后要回去的地址。只接受站内路径，防止被利用做成跳转到外站
 * （协议相对地址 //host 等于外站，也要排除）。
 */
export function safeNextPath(raw: string | undefined): string {
  return raw?.startsWith("/") && !raw.startsWith("//") ? raw : "/";
}

/**
 * 页面请求进来时的乐观跳转：只看会话 Cookie 在不在，不判断它是否有效。
 * 返回要跳转的站内地址，不需要跳转时返回 null。
 */
export function entryRedirect(input: {
  pathname: string;
  /** 查询参数，含开头的 ?；没有时为空字符串 */
  search: string;
  hasSessionCookie: boolean;
}): string | null {
  const { pathname, search, hasSessionCookie } = input;
  // 接口与公开推广短链、双店选择落地页不跳转：接口由自己返回 401，外部访客点短链必须直接进入分流逻辑。
  if (pathname.startsWith("/api/") || pathname.startsWith("/r/") || pathname.startsWith("/promo/")) {
    return null;
  }
  // 登录页不跳转。这里只知道 Cookie 在不在：把带着失效 Cookie 的访客当作已登录弹回首页，
  // 首页校验失败又会弹回登录页，来回不停。已登录者由登录页自己校验会话后跳走。
  if (pathname === "/login") return null;
  if (hasSessionCookie) return null;
  return `/login?next=${encodeURIComponent(safeNextPath(pathname + search))}`;
}
