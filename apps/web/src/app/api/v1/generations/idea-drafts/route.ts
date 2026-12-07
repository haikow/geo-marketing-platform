// 按创作想法直接生成一篇英文稿。requestId 是幂等键：重复提交返回同一个任务，不重复扣配额。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.requestIdeaDraft(actor, body),
});
