// 双店选择页上的用户手动选店跳转（PRD 3.5.5.2 #6 & 4.5.3）：
// 保留原始访问设备系统（other / unknown），单独记录实际选择的目标商店，不重复累计有效访问次数。
import { getCore } from "@geo-platform/core";
import { publicRoute } from "@/lib/server/http";

export const GET = publicRoute<{ trackingId: string }>({
  handler: async ({ request, params }) => {
    const url = new URL(request.url);
    const result = await getCore().promotion.resolveDualStoreChoice(
      {
        code: params.trackingId,
        targetStore: url.searchParams.get("store") ?? "",
        visitEventId: url.searchParams.get("vid") || undefined,
        src: url.searchParams.get("src") || undefined,
        pub: url.searchParams.get("pub") || undefined,
        test: url.searchParams.get("test") === "1",
      },
      {
        userAgent: request.headers.get("user-agent"),
        referer: request.headers.get("referer"),
      },
    );
    return new Response(null, {
      status: 302,
      headers: { location: result.location, "cache-control": "no-store" },
    });
  },
});
