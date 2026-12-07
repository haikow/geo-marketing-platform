// 搜索数据还没更新：记下原因和下次复查日期，标为待复测。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().geo.deferSeoRecheck(actor, body),
});
