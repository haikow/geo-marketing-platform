// 一位达人的详情（资料、名下帖子、建联时间线）；修改资料只有负责人和管理员可以。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().creators.get(actor, params.id),
});

export const PATCH = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().creators.update(actor, params.id, body),
});
