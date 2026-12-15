// 用 Hydrogen 直接观看已选授权视频或图片素材，生成候选或新稿（按 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.requestAssetDraft(actor, body),
});
