// 用 Hydrogen 诊断本人当前稿件（结合已选授权图片/视频、目标版位与产品事实）并给出优化建议（按 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.requestContentAdvice(actor, body),
});
