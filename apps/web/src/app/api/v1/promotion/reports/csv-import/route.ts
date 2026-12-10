// 官方商店报告 CSV 核验与幂等导入（带 requestId，按真实业务键去重并保留旧版历史）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.importStoreReportsCsv(actor, body),
});
