// 推广平台字典：修改（管理员）。
import { getCore } from "@geo-platform/core";
import type { PageProps } from "next/types";
import { apiRoute } from "@/lib/server/http";

export const PATCH = apiRoute({
  handler: async ({ actor, body, params }) => {
    const { id } = await (params as PageProps<"/api/v1/promotion/platforms/[id]">["params"]);
    return getCore().promotion.updatePlatform(actor, { ...body, platformId: id });
  },
});
