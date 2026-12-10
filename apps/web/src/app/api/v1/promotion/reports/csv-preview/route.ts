// 官方商店报告 CSV 预览校验（不落库，返回逐行校验、重复与更正结论）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.previewStoreReportsCsv(actor, body),
});
