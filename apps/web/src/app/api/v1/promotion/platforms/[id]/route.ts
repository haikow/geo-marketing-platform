// 推广平台字典：改名或启用/停用（管理员，source_code 不可修改）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const PATCH = apiRoute<{ id: string }>({
  handler: async ({ actor, body, params }) => {
    const platformId = uuidParam(params.id, "推广平台编号");
    const payload =
      typeof body === "object" && body !== null ? { ...(body as Record<string, unknown>), platformId } : body;
    return getCore().promotion.updatePlatform(actor, payload);
  },
});
