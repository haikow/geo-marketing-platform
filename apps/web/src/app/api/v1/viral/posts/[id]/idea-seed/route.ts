// “参考它创作”带进创作入口的那句话：可以直接交给“按创作想法生成英文稿”的接口（AI 稿，待确认）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => getCore().viral.getIdeaSeed(actor, params.id),
});
