// 核对 / 导入官方商店数据（带 requestId）。平台、窗口、状态和指标都在请求体里；
// “保留下载归因待验”只传 pending: true。返回保存后的推广漏斗。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.saveStoreReport(actor, body),
});
