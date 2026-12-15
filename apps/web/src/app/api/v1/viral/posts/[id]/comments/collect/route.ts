// 一键驱动本机已连接的 USB 采集手机打开该条爆款原帖、自动展开并下滑评论区、执行回传并同步入库（带 requestId 幂等）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: ({ actor, params, body }) => getCore().viral.collectPostCommentsOnPhone(actor, params.id, body),
});
