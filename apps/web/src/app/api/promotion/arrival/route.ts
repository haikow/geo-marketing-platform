// 落地页真实加载后上报到达：同一次访问（同一个访问凭据 sessionKey）只算一次。访客没有登录。
// 落地页在别的域名上，所以允许跨域；请求不带任何凭据。
import { getCore } from "@geo-platform/core";
import { publicOptionsResponse, publicRoute } from "@/lib/server/http";

export const OPTIONS = () => publicOptionsResponse();

export const POST = publicRoute({
  cors: true,
  handler: async ({ body }) => {
    await getCore().promotion.recordArrival(body);
    return Response.json({ ok: true });
  },
});
