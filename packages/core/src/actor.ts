// 操作者：所有业务函数的第一个参数。身份由入口层解析后传入，业务代码不直接读 cookie。
import type { ActorVia } from "@geo-platform/db";
import { ALL_SCOPES, DomainError, SCOPE_LABELS, type Scope } from "@geo-platform/shared";

export interface Actor {
  readonly userId: string;
  readonly via: ActorVia;
  readonly scopes: readonly Scope[];
  /** bot 令牌 ID；浏览器会话为空 */
  readonly tokenId?: string;
}

/**
 * 已登录的员工。能力由身份决定：发帖资格与登录权限分开核验（PRD 2.1），
 * 没有资格的员工可以创作，但不能确认发布；管理范围只属于管理员。
 * 监测证据人人可登记，但只能登记和查看自己的（PRD 4.4“本人业务记录读取、编辑及确认”）。
 */
export function sessionActor(
  user: { id: string; role?: string | null; postingEligible?: boolean | null },
  via: ActorVia = "web",
): Actor {
  const scopes: Scope[] = ["content:read", "content:write", "generation:request", "geo:read", "geo:write"];
  if (user.postingEligible === true) scopes.push("publish:confirm");
  if (user.role === "admin") scopes.push("admin");
  return { userId: user.id, via, scopes };
}

/**
 * 后台任务以任务发起人的身份、经 worker 执行，只用于留痕。
 * 它不携带任何权限范围：任务内部调用的是不经过范围检查的内部函数。
 */
export function workerActor(userId: string): Actor {
  return { userId, via: "worker", scopes: [] };
}

/** 系统脚本（种子、受控后台维护）。 */
export function systemActor(via: ActorVia = "system"): Actor {
  return { userId: "system", via, scopes: ALL_SCOPES };
}

export function requireScope(actor: Actor, scope: Scope): void {
  if (!actor.scopes.includes(scope)) {
    throw new DomainError("FORBIDDEN", `当前身份没有“${SCOPE_LABELS[scope]}”的权限`);
  }
}

/**
 * 负责人隔离。对不属于本人的记录统一报“不存在”，不泄露它是否存在。
 */
export function assertOwned(actor: Actor, ownerId: string | null | undefined): void {
  if (actor.userId === "system") return;
  if (ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
  }
}
