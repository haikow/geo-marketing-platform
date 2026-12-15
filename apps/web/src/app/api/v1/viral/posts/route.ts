// 爆款库列表：采集到的帖子、媒体和我的拆解。帖子是全公司共享的资料，登录后人人可看。
import { getCore } from "@geo-platform/core";
import { apiRoute, queryInput } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) =>
    getCore().viral.listPosts(
      actor,
      queryInput(
        new URL(request.url).searchParams,
        ["limit", "cursor"],
        ["hasComments", "lowFollowerViral", "hasCommerceCta"],
      ),
    ),
});
