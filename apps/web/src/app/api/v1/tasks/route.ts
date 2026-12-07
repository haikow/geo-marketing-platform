// 本人的发布任务列表。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().publishing.listTasks(actor, queryInput(new URL(request.url).searchParams, ["limit", "cursor"])),
});
