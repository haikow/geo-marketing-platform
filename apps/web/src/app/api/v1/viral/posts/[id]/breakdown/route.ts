// 保存我对这条帖子的拆解：每人一份，再保存是覆盖，全部留空等于清掉。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const PUT = apiRoute<{ id: string }>({
  handler: async ({ actor, params, body }) => getCore().viral.saveBreakdown(actor, params.id, body),
});
