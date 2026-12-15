// 渠道与采集词入池转化漏斗报告（各平台/关键词的低粉爆款入池率、转化钩子命中率与零产出低效词预警）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().viral.getFunnelReport(actor),
});
