// 可选素材：素材库预置的与本人上传的。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().catalog.listAssets(actor.userId),
});

// 上传已获授权的图片。规则在 core（许可登记、格式与大小、幂等），这里只负责鉴权和同源校验。
export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().catalog.uploadAsset(actor, body),
});
