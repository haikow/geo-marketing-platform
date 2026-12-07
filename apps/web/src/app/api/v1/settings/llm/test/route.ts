// 用页面上填的值（还没保存也行）真的调用一次模型。本地大模型第一次加载可能要几分钟，所以不设短超时。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().settings.testLlm(body, actor),
});
