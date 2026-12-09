// 爆款库的数据来源目录（instaHub 的 pc 目录）。读取和修改都要求管理范围。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().viral.getSource(actor),
});

export const PUT = apiRoute({
  handler: async ({ actor, body }) => getCore().viral.setSource(actor, body),
});
