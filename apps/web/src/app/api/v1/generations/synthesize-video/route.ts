// 基于稿件分镜脚本与已获授权的产品图片，一键合成 9:16 竖屏推广短视频 MP4 并挂入稿件（按 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().generation.synthesizeVideo(actor, body),
});
