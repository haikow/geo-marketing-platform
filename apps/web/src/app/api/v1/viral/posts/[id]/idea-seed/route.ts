// “参考它创作”带进创作入口的那句话与推荐形态：支持通过 angle 与 format 选择 Hydrogen 推荐切入角度与创作形态。
import { getCore } from "@geo-platform/core";
import type { ContentFormat } from "@geo-platform/shared";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ id: string }>({
  handler: async ({ actor, params, request }) => {
    const url = new URL(request.url);
    const angleRaw = url.searchParams.get("angle") ?? url.searchParams.get("angleIndex");
    const angleIndex =
      angleRaw !== null && /^\d+$/.test(angleRaw) ? Number.parseInt(angleRaw, 10) : undefined;
    const insightRaw = url.searchParams.get("insightIdea") ?? url.searchParams.get("insightIdeaIndex");
    const insightIdeaIndex =
      insightRaw !== null && /^\d+$/.test(insightRaw) ? Number.parseInt(insightRaw, 10) : undefined;
    const commentRaw = url.searchParams.get("comment") ?? url.searchParams.get("commentId");
    const commentId =
      commentRaw && /^[0-9a-f-]{36}$/i.test(commentRaw.trim()) ? commentRaw.trim() : undefined;
    const formatRaw = url.searchParams.get("format");
    const format: ContentFormat | undefined =
      formatRaw === "short_video" || formatRaw === "image_post" ? formatRaw : undefined;
    return getCore().viral.getIdeaSeed(actor, params.id, {
      angleIndex,
      insightIdeaIndex,
      commentId,
      format,
    });
  },
});
