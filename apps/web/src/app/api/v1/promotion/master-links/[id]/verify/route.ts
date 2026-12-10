// 发前双端试跳核验：确认已在双端试跳，状态改为 verified（PRD 3.5.5.1 #7）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, body, params }) => {
    const masterLinkId = uuidParam(params.id, "主推广链接编号");
    const payload =
      typeof body === "object" && body !== null
        ? { ...(body as Record<string, unknown>), masterLinkId }
        : body;
    return getCore().promotion.verifyMasterLink(actor, payload);
  },
});
