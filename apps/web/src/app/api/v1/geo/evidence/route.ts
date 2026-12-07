// 监测证据列表与详情。带 id 时返回那一条；不带时按页签返回本人的全部证据。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) => {
    const params = new URL(request.url).searchParams;
    const scope = params.get("scope") === "seo" ? "seo" : "geo";
    const id = params.get("id");
    const core = getCore();
    return id ? core.geo.getEvidence(actor, { scope, id }) : core.geo.listEvidence(actor, scope);
  },
});
