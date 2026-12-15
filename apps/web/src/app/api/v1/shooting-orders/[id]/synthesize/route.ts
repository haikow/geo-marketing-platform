// 一键用本机 FFmpeg 零 Token 合成双版成片（1:1 原款节奏复刻版 + Remix 混剪变体版，带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) =>
    getCore().shooting.synthesizeOrder(actor, uuidParam(params.id, "拍摄单编号"), body),
});
