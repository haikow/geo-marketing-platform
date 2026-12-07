// 修改创作想法：只为预览生成一份候选，不新建稿件、不动现有版本。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.requestIdeaCandidate(actor, body),
});
