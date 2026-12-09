// 达人库列表（含各状态计数和今日待跟进）；手工登记一位达人（带 requestId，登记的人就是负责人）。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().creators.list(actor, queryInput(new URL(request.url).searchParams, ["limit", "cursor"])),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().creators.add(actor, body),
});
