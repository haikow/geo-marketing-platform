// 保存优化建议与实际执行证据（带 requestId）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().geo.saveEvidenceNote(actor, body),
});
