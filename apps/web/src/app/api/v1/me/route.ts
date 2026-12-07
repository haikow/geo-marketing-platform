// 当前身份。bot 客户端接入后建议先调用它，确认自己以谁的身份行动、有哪些权限。
import { getCore } from "@geo-platform/core";
import { SCOPE_LABELS } from "@geo-platform/shared";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => {
    const core = getCore();
    const canConfirmPublish = actor.scopes.includes("publish:confirm");
    const [employee, quota] = await Promise.all([
      core.identity.getEmployee(actor.userId),
      core.generation.getQuota(actor),
    ]);

    return {
      user: employee
        ? {
            id: employee.id,
            username: employee.username,
            name: employee.name,
            role: employee.role,
            postingEligible: employee.postingEligible,
          }
        : null,
      /** via：web 浏览器会话；api / mcp bot 令牌。审计记录按这个区分“本人操作”和“某人经 bot 操作”。 */
      actingVia: actor.via,
      scopes: actor.scopes.map((scope) => ({ scope, label: SCOPE_LABELS[scope] })),
      /** 今日 AI 请求用量：day 为上海自然日；remaining 为 0 时再请求会返回 QUOTA_EXCEEDED。 */
      quota,
      canConfirmPublish,
      note: canConfirmPublish
        ? undefined
        : "当前身份不能确认发布：AI 生成的稿件需要由有发帖资格的员工在页面上确认。",
      hints: [
        "写稿只能依据 /api/v1/catalog 返回的产品事实，不要编造规格、价格或评价。",
        "所有创建类请求都要带一个 UUID 作为 requestId，重试时沿用同一个。",
      ],
    };
  },
});
