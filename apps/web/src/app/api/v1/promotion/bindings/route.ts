// 稿件的推广入口：按 contentId 读当前生效的那一份；带 requestId 设置发布目的
// （普通内容停用入口，App 推广绑定入口；重复提交不会多建一份）。
// 普通内容要如实返回 null，不能让统一外壳把它变成 { ok: true }，AI 客户端分不清这两种结果。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    Response.json(
      await getCore().promotion.getBinding(
        actor,
        uuidParam(new URL(request.url).searchParams.get("contentId"), "稿件编号"),
      ),
    ),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().promotion.bindPromotion(actor, body),
});
