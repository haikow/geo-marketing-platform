// 稿件快照：回查某个版本当时的图文与确认记录。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string; versionId: string }>({
  handler: async ({ actor, params }) =>
    getCore().content.getVersionSnapshot(actor, params.id, params.versionId),
});
