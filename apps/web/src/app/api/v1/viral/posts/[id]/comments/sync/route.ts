// 只读同步单条爆款帖子在采集导出目录（out/comments.jsonl）里最新回传的评论（带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) =>
    getCore().viral.syncPostComments(actor, uuidParam(params.id, "帖子编号"), body),
});
