// 采用“修改创作想法”的候选：新建待确认版本接替当前版本，保留已选图片。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  // 候选的任务 ID 在地址上；请求体里是稿件 ID 和读取时的当前版本 ID。内容是否合法由 core 校验。
  handler: async ({ actor, params, body }) =>
    getCore().generation.adoptIdeaCandidate(actor, {
      ...(body as Record<string, unknown> | null),
      jobId: params.id,
    }),
});
