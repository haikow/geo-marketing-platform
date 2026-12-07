// 登记搜索基线（带 requestId，重复提交返回同一条记录）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().geo.registerSeoBaseline(actor, body),
});
