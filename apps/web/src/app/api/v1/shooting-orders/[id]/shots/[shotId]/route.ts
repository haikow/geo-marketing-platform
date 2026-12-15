// 拍摄单内单个分镜槽位的修改与实拍素材/切片绑定。
import { getCore } from "@geo-platform/core";
import { apiRoute, uuidParam } from "@/lib/server/http";

export const PATCH = apiRoute<{ id: string; shotId: string }>({
  handler: async ({ actor, params, body }) =>
    getCore().shooting.updateShot(
      actor,
      uuidParam(params.id, "拍摄单编号"),
      uuidParam(params.shotId, "分镜编号"),
      body,
    ),
});
