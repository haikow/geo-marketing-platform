// 读取上传的授权图片或已有视频。先按归属核对（素材库的人人可读，上传的只有上传者本人可读），再支持 HTTP Range 按字节区间读取（视频可拖进度条）。
import { getCore } from "@geo-platform/core";
import { getAssetStore } from "@/lib/server/asset-store";
import { apiRoute } from "@/lib/server/http";
import { parseByteRange } from "@/lib/server/http-range";

const BASE_HEADERS = {
  // 只有本人能看，不让共享缓存留存。
  "cache-control": "private, max-age=3600",
  "x-content-type-options": "nosniff",
  "content-disposition": "inline",
  "accept-ranges": "bytes",
} as const;

export const GET = apiRoute<{ key: string[] }>({
  handler: async ({ actor, request, params }) => {
    const key = params.key.join("/");
    const asset = await getCore().catalog.findReadableAsset(actor, key);
    // 无权访问和文件不存在返回同一个结果，不说明文件是否存在。
    if (!asset) return Response.json({}, { status: 404 });
    const file = await getAssetStore().open(key);
    if (!file) return Response.json({}, { status: 404 });

    const range = parseByteRange(request.headers.get("range"), file.size);
    const headers = new Headers({ ...BASE_HEADERS, "content-type": asset.mimeType });
    if (range === "unsatisfiable") {
      headers.set("content-range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    const whole = { start: 0, end: file.size - 1 };
    const data = await file.read(range ?? whole);
    headers.set("content-length", String(data.byteLength));
    if (range) headers.set("content-range", `bytes ${range.start}-${range.end}/${file.size}`);
    return new Response(new Uint8Array(data), { status: range ? 206 : 200, headers });
  },
});
