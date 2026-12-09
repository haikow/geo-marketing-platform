// 主推广链接双店目标与归因配置：修改时新建版本，不覆盖历史（PRD 3.5.5.1 #8/#9）。
import { getCore } from "@geo-platform/core";
import type { PageProps } from "next/types";
import { apiRoute } from "@/lib/server/http";

export const PUT = apiRoute({
  handler: async ({ actor, body, params }) => {
    const { id } = await (params as PageProps<"/api/v1/promotion/master-links/[id]/targets">["params"]);
    return getCore().promotion.updateMasterLinkTargets(actor, { ...body, masterLinkId: id });
  },
});
