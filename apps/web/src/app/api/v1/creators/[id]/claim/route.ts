// 认领一位还没人负责的达人。认领后建联记录归认领的人。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().creators.claim(actor, params.id),
});
