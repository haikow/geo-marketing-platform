// 粘贴单帖链接秒抓无水印原片/图片与评论入库，并自动沉淀作者进达人候选池（带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().viral.ingestUrl(actor, body),
});
