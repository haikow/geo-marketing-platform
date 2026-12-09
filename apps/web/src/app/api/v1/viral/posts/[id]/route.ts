// 一条爆款帖子的详情：媒体、互动数、来源标签和我的拆解。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().viral.getPost(actor, params.id),
});
