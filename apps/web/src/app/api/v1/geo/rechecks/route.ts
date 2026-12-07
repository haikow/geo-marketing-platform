// 联网 AI 回答证据的同口径复查（带 requestId）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().geo.recheckGeo(actor, body),
});
