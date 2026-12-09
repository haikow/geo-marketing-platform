// 智能推广短链跳转：设备识别 → 渠道分流 → iOS/Android 商店直跳，或双店落地页兜底（PRD 3.5.5）。
// 访客不需要登录；响应不能被缓存（UA 决定跳转目标，缓存会让设备识别失效）。
import { getCore } from "@geo-platform/core";
import { publicRoute } from "@/lib/server/http";

export const GET = publicRoute<{ slug: string }>({
  handler: async ({ request, params }) => {
    const url = new URL(request.url);
    const webOrigin = url.origin;
    const result = await getCore().promotion.resolveSmartRedirect({
      slug: params.slug,
      src: url.searchParams.get("src"),
      pub: url.searchParams.get("pub"),
      test: url.searchParams.get("test") === "1",
      userAgent: request.headers.get("user-agent"),
      referer: request.headers.get("referer"),
      webOrigin,
    });
    return new Response(null, {
      status: 302,
      headers: { location: result.location, "cache-control": "no-store" },
    });
  },
});
