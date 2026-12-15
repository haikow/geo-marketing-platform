// 用 FFmpeg 画面切分自动将一段已上传的长实拍视频拆成多条 2~8 秒单镜头切片入库（带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().shooting.autoSliceClips(actor, body),
});
