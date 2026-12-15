// 运营在爆款帖子详情下达看评指令，交由 Hydrogen 分析已回传评论区的用户痛点、求购信号与回应选题。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.requestViralCommentInsight(actor, body),
});
