// 通过本机 instaHub 驱动 USB 连接手机发送已获人工确认的发布任务（支持推到确认页 --stay 或一键直发并回填回执 --publish）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute<{ id: string }>({
  handler: ({ actor, params, body }) => getCore().publishing.publishOnPhone(actor, params.id, body),
});
