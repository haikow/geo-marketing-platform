// 访客打开帖子里的推广链接：记一次入口访问，跳到带推广编号的落地页。访客没有登录。
// 入口访问每次都经过这里，响应不能被缓存。
import { getCore } from "@geo-platform/core";
import { publicRoute } from "@/lib/server/http";

export const GET = publicRoute<{ code: string }>({
  handler: async ({ params }) => {
    const { landingUrl } = await getCore().promotion.recordEntryVisit({ entryCode: params.code });
    return new Response(null, {
      status: 302,
      headers: { location: landingUrl, "cache-control": "no-store" },
    });
  },
});
