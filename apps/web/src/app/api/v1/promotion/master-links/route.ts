// 主推广链接：确保（幂等）和取当前稿件的绑定（GET ?contentId=）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

/** GET ?contentId=<uuid> 取稿件对应的主推广链接 */
export const GET = apiRoute({
  handler: async ({ actor, request }) => {
    const contentId = new URL(request.url).searchParams.get("contentId");
    if (!contentId) return null;
    return getCore().promotion.getMasterLinkForContent(actor, contentId);
  },
});

/** POST 确保一条主推广链接（幂等，带 requestId）*/
export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.ensureMasterLink(actor, body),
});
