// 单镜头授权切片素材库：查看可用切片、登记新的单镜头切片（带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().shooting.listClips(actor, queryInput(new URL(request.url).searchParams, ["limit"])),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().shooting.createClip(actor, body),
});
