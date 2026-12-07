// 落地页的下载按钮指向这里：记一次商店跳转，再转往已核验的商店活动地址。访客没有登录。
// 每次点击带一个新的动作编号 a；同一次点击的重试沿用同一个编号，只计一次。
import { getCore } from "@geo-platform/core";
import { publicRoute } from "@/lib/server/http";

export const GET = publicRoute<{ code: string; platform: string }>({
  handler: async ({ params, request }) => {
    const { storeUrl } = await getCore().promotion.recordStoreClick({
      entryCode: params.code,
      platform: params.platform,
      actionKey: new URL(request.url).searchParams.get("a") ?? "",
    });
    return new Response(null, { status: 302, headers: { location: storeUrl, "cache-control": "no-store" } });
  },
});
