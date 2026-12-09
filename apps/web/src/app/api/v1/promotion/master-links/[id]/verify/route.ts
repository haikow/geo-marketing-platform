// 发前双端试跳核验：管理员确认已在 iOS/Android 上亲自试跳，状态改为 verified。
import { getCore } from "@geo-platform/core";
import type { PageProps } from "next/types";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body, params }) => {
    const { id } = await (params as PageProps<"/api/v1/promotion/master-links/[id]/verify">["params"]);
    return getCore().promotion.verifyMasterLink(actor, { ...body, masterLinkId: id });
  },
});
