// 读取上传的图片。先按归属核对（素材库的人人可读，上传的只有上传者本人可读），再从存放目录读文件。
import { getCore } from "@geo-platform/core";
import { getAssetStore } from "@/lib/server/asset-store";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute<{ key: string[] }>({
  handler: async ({ actor, params }) => {
    const key = params.key.join("/");
    const asset = await getCore().catalog.findReadableAsset(actor, key);
    // 无权访问和文件不存在返回同一个结果，不说明文件是否存在。
    if (!asset) return Response.json({}, { status: 404 });
    const file = await getAssetStore().read(key);
    if (!file) return Response.json({}, { status: 404 });
    return new Response(new Uint8Array(file), {
      headers: {
        "content-type": asset.mimeType,
        // 只有本人能看，不让共享缓存留存。
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
      },
    });
  },
});
