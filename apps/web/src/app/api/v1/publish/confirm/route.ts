// 确认发布：发布前检查、锁定版本、建立计划与任务。确认成功只代表已提交，不代表已经发布。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().publishing.confirm(actor, body),
});
