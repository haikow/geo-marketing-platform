// 撤销令牌。本人可以撤销自己的；撤销他人的需要管理范围。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const DELETE = apiRoute<{ id: string }>({
  handler: async ({ actor, params }) => {
    await getCore().identity.revokeBotToken(actor, params.id);
    return { ok: true };
  },
});
