// 爆款帖子的图片和视频。先核对权限（有爆款库查看范围就能读，帖子是全公司共享的），再从存放目录读文件。
// 支持 Range：视频拖动进度条时浏览器按字节区间来要，只读那一段并回 206。
import { getCore } from "@geo-platform/core";
import { getAssetStore } from "@/lib/server/asset-store";
import { apiRoute } from "@/lib/server/http";
import { parseByteRange } from "@/lib/server/http-range";

const BASE_HEADERS = {
  // 登录后才能看，不让共享缓存留存。
  "cache-control": "private, max-age=3600",
  "x-content-type-options": "nosniff",
  "content-disposition": "inline",
  // 告诉浏览器可以按区间来要，视频才能边下边播、拖进度条。
  "accept-ranges": "bytes",
} as const;

export const GET = apiRoute<{ key: string[] }>({
  handler: async ({ actor, request, params }) => {
    const media = await getCore().viral.findReadableMedia(actor, params.key.join("/"));
    // 无权访问和文件不存在返回同一个结果，不说明文件是否存在。
    if (!media) return Response.json({}, { status: 404 });
    const file = await getAssetStore().open(media.storageKey);
    if (!file) return Response.json({}, { status: 404 });

    const range = parseByteRange(request.headers.get("range"), file.size);
    const headers = new Headers({ ...BASE_HEADERS, "content-type": media.mimeType });
    if (range === "unsatisfiable") {
      headers.set("content-range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    const whole = { start: 0, end: file.size - 1 };
    const data = await file.read(range ?? whole);
    headers.set("content-length", String(data.byteLength));
    if (range) headers.set("content-range", `bytes ${range.start}-${range.end}/${file.size}`);
    // 读出来的一段拷进一个新的字节数组：Response 只接受普通 ArrayBuffer 上的视图，和上传素材的读取路由写法一致。
    return new Response(new Uint8Array(data), { status: range ? 206 : 200, headers });
  },
});
