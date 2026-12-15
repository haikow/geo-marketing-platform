// 剪同款拍摄单列表与新建（支持从爆款帖子一键按秒级节奏拆出分镜拍摄单，带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().shooting.listOrders(actor, queryInput(new URL(request.url).searchParams, ["limit", "cursor"])),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().shooting.createOrder(actor, body),
});
