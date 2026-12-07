// 本人的内容列表与状态卡计数；新建草稿或保存已有稿件。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().content.listContents(actor, queryInput(new URL(request.url).searchParams, ["limit", "cursor"])),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => getCore().content.saveDraft(actor, body),
});
