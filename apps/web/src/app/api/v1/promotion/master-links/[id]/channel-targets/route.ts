// 渠道级官方活动目标：设置或更新某个平台渠道的 iOS/Android 官方目标地址（幂等）。
import { getCore } from "@geo-platform/core";
import type { PageProps } from "next/types";
import { apiRoute } from "@/lib/server/http";

export const PUT = apiRoute({
  handler: async ({ actor, body, params }) => {
    const { id } = await (params as PageProps<"/api/v1/promotion/master-links/[id]/channel-targets">["params"]);
    return getCore().promotion.upsertChannelTarget(actor, { ...body, masterLinkId: id });
  },
});
