// 主推广链接双店目标与归因配置：修改时新建版本，不覆盖历史（PRD 3.5.5.1 #8/#9）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const PUT = apiRoute<{ id: string }>({
  handler: async ({ actor, body, params }) => {
    const masterLinkId = uuidParam(params.id, "主推广链接编号");
    const payload =
      typeof body === "object" && body !== null
        ? { ...(body as Record<string, unknown>), masterLinkId }
        : body;
    return getCore().promotion.updateMasterLinkTargets(actor, payload);
  },
});
