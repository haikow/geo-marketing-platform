// 选定一个候选选题并生成英文稿。成稿是“待确认”状态，必须由人确认后才能发布。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.acceptTopic(actor, body),
});
