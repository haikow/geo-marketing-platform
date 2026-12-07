// 受控后台的员工管理：开通、停用、重设密码、发帖资格。没有独立管理页面，
// 由后台脚本或具 admin 范围的身份调用，全部留痕。

import { authAccount, authSession, authUser, type Db, type EmployeeRole } from "@geo-platform/db";
import { DomainError } from "@geo-platform/shared";
import { isAPIError } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { type Actor, systemActor } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { pauseUnpublishedTasksForOwner } from "../tasks.ts";
import { parseInput } from "../validate.ts";
import type { Auth } from "./auth.ts";

const usernameSchema = z
  .string()
  .trim()
  .min(3, "登录账号至少 3 个字符")
  .max(30, "登录账号最多 30 个字符")
  .regex(/^[a-z0-9_]+$/i, "登录账号只能包含字母、数字和下划线");
const passwordSchema = z.string().min(8, "密码至少 8 位").max(128, "密码最多 128 位");

export interface CreateEmployeeInput {
  username: string;
  name: string;
  password: string;
  role?: EmployeeRole;
  postingEligible?: boolean;
}

export interface EmployeeView {
  id: string;
  username: string;
  name: string;
  role: EmployeeRole;
  banned: boolean;
  postingEligible: boolean;
  createdAt: Date;
}

const viewColumns = {
  id: authUser.id,
  username: authUser.username,
  name: authUser.name,
  role: authUser.role,
  banned: authUser.banned,
  postingEligible: authUser.postingEligible,
  createdAt: authUser.createdAt,
};

/** 登录不使用邮箱；按登录名生成一个保证唯一的占位值。 */
export function placeholderEmail(username: string): string {
  return `${username.toLowerCase()}@geo.local`;
}

/**
 * 登录名对应一个占位邮箱，重复时 Better Auth 按邮箱报“用户已存在”。
 * 这句话对开通账号的人没有意义，换成说得通的说法；其余错误原样抛出。
 */
function duplicateUsername(error: unknown, username: string): never {
  if (isAPIError(error) && error.body?.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
    throw new DomainError("CONFLICT", `登录名“${username}”已被使用，换一个试试`);
  }
  throw error;
}

export async function getEmployee(db: Db, userId: string): Promise<EmployeeView | null> {
  const [row] = await db.select(viewColumns).from(authUser).where(eq(authUser.id, userId));
  return row ?? null;
}

export async function findEmployeeByUsername(db: Db, username: string): Promise<EmployeeView | null> {
  const [row] = await db
    .select(viewColumns)
    .from(authUser)
    .where(eq(authUser.username, username.toLowerCase()));
  return row ?? null;
}

export async function listEmployees(db: Db): Promise<EmployeeView[]> {
  return db.select(viewColumns).from(authUser).orderBy(authUser.createdAt);
}

/** 开通账号。重设密码或停用不会改变员工 ID。 */
export async function createEmployee(
  db: Db,
  auth: Auth,
  input: CreateEmployeeInput,
  actor: Actor = systemActor(),
): Promise<EmployeeView> {
  const username = parseInput(usernameSchema, input.username).toLowerCase();
  parseInput(passwordSchema, input.password);
  const name = input.name.trim();
  if (!name) throw new DomainError("VALIDATION", "请填写姓名");

  // 不带请求上下文调用时，这是服务端可信调用，不要求管理员会话。
  const result = await auth.api
    .createUser({
      body: {
        email: placeholderEmail(username),
        password: input.password,
        name,
        role: input.role ?? "member",
        data: { username },
      },
    })
    .catch((error: unknown) => duplicateUsername(error, username));
  const user = result.user;

  if (input.postingEligible) {
    await db.update(authUser).set({ postingEligible: true }).where(eq(authUser.id, user.id));
  }
  await db.transaction((tx) =>
    writeAudit(tx, {
      actor,
      objectType: "employee",
      objectId: user.id,
      action: "employee.create",
      metadata: { username, role: input.role ?? "member", postingEligible: input.postingEligible === true },
    }),
  );
  const view = await getEmployee(db, user.id);
  if (!view) throw new DomainError("INTERNAL", "账号已创建但读取失败");
  return view;
}

/** 停用：拒绝登录、注销会话，并暂停尚未开始的任务；已开始或结果未知的留给对账。 */
export async function disableEmployee(
  db: Db,
  userId: string,
  reason: string,
  actor: Actor = systemActor(),
): Promise<{ pausedTasks: number }> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(authUser).where(eq(authUser.id, userId)).for("update");
    if (!user) throw new DomainError("NOT_FOUND", "员工不存在");

    await tx
      .update(authUser)
      .set({ banned: true, banReason: reason, banExpires: null })
      .where(eq(authUser.id, userId));
    await tx.delete(authSession).where(eq(authSession.userId, userId));
    const pausedTasks = await pauseUnpublishedTasksForOwner(tx, userId, actor, "员工已停用，任务暂停待复核");
    await writeAudit(tx, {
      actor,
      objectType: "employee",
      objectId: userId,
      action: "employee.disable",
      toStatus: "banned",
      reason,
      metadata: { pausedTasks },
    });
    return { pausedTasks };
  });
}

/** 恢复登录。被暂停的任务不会自动恢复，需要有权限的人逐个确认后恢复。 */
export async function enableEmployee(db: Db, userId: string, actor: Actor = systemActor()): Promise<void> {
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(authUser).where(eq(authUser.id, userId)).for("update");
    if (!user) throw new DomainError("NOT_FOUND", "员工不存在");
    await tx
      .update(authUser)
      .set({ banned: false, banReason: null, banExpires: null })
      .where(eq(authUser.id, userId));
    await writeAudit(tx, { actor, objectType: "employee", objectId: userId, action: "employee.enable" });
  });
}

/** 管理员重设密码。重设后旧密码与旧会话全部失效。 */
export async function resetPassword(
  db: Db,
  userId: string,
  newPassword: string,
  actor: Actor = systemActor(),
): Promise<void> {
  parseInput(passwordSchema, newPassword);
  // 与登录接口使用同一套哈希（Scrypt）。
  const hashed = await hashPassword(newPassword);
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(authUser).where(eq(authUser.id, userId)).for("update");
    if (!user) throw new DomainError("NOT_FOUND", "员工不存在");
    const updated = await tx
      .update(authAccount)
      .set({ password: hashed, updatedAt: new Date() })
      .where(and(eq(authAccount.userId, userId), eq(authAccount.providerId, "credential")))
      .returning({ id: authAccount.id });
    if (updated.length === 0) {
      throw new DomainError("CONFLICT", "该账号没有密码登录方式");
    }
    await tx.delete(authSession).where(eq(authSession.userId, userId));
    await writeAudit(tx, {
      actor,
      objectType: "employee",
      objectId: userId,
      action: "employee.reset_password",
    });
  });
}

/** 发帖资格独立于登录权限。取消资格时暂停尚未开始的任务。 */
export async function setPostingEligible(
  db: Db,
  userId: string,
  eligible: boolean,
  actor: Actor = systemActor(),
): Promise<{ pausedTasks: number }> {
  return db.transaction(async (tx) => {
    const [user] = await tx.select().from(authUser).where(eq(authUser.id, userId)).for("update");
    if (!user) throw new DomainError("NOT_FOUND", "员工不存在");
    await tx.update(authUser).set({ postingEligible: eligible }).where(eq(authUser.id, userId));
    const pausedTasks = eligible
      ? 0
      : await pauseUnpublishedTasksForOwner(tx, userId, actor, "发帖资格已取消，任务暂停待复核");
    await writeAudit(tx, {
      actor,
      objectType: "employee",
      objectId: userId,
      action: "employee.set_posting_eligible",
      toStatus: eligible ? "eligible" : "ineligible",
      metadata: { pausedTasks },
    });
    return { pausedTasks };
  });
}
