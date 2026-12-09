// 从 instaHub 导入最新数据到爆款库。requestId 是幂等键：重复提交返回同一批结果。受控操作，需要管理范围。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().viral.importFromInstaHub(actor, body),
});
