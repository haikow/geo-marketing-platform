// 渠道级官方活动目标：设置或更新某个平台渠道的 iOS/Android 官方目标地址（幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const PUT = apiRoute<{ id: string }>({
  handler: async ({ actor, body, params }) => {
    const masterLinkId = uuidParam(params.id, "主推广链接编号");
    const payload =
      typeof body === "object" && body !== null
        ? { ...(body as Record<string, unknown>), masterLinkId }
        : body;
    return getCore().promotion.upsertChannelTarget(actor, payload);
  },
});
