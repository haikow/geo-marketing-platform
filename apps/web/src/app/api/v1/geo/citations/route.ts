// 把一条监测证据整理成可以在新选题里引用的摘要。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().geo.getCitation(actor, queryInput(new URL(request.url).searchParams)),
});
