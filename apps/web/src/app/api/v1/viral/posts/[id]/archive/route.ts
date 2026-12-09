// 归档或恢复一条帖子（请求体 { archived }）。受控操作，需要管理范围。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().viral.setArchived(actor, params.id, body),
});
