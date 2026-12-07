// bot 令牌：给 Grok bot 之类的 AI 客户端用的长期凭证。只存哈希，带独立权限范围。
import { createHash, randomBytes } from "node:crypto";
import { apiTokenTable, authUser, type Db } from "@geo-platform/db";
import { DomainError, SCOPES, type Scope } from "@geo-platform/shared";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import { type Actor, requireScope, sessionActor } from "../actor.ts";
import { writeAudit } from "../audit.ts";

export const BOT_TOKEN_PREFIX = "geobot_";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function generateBotToken(): { token: string; hash: string; prefix: string } {
  const token = `${BOT_TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
  return { token, hash: hashToken(token), prefix: token.slice(0, BOT_TOKEN_PREFIX.length + 6) };
}

function assertScopes(scopes: readonly string[]): void {
  for (const scope of scopes) {
    if (!(SCOPES as readonly string[]).includes(scope)) {
      throw new DomainError("VALIDATION", `未知的权限范围：${scope}`);
    }
  }
}

export interface BotTokenView {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** 对外的列：不含哈希。哈希只用于服务端比对，不出现在任何返回值里。 */
const viewColumns = {
  id: apiTokenTable.id,
  name: apiTokenTable.name,
  prefix: apiTokenTable.prefix,
  scopes: apiTokenTable.scopes,
  createdAt: apiTokenTable.createdAt,
  expiresAt: apiTokenTable.expiresAt,
  lastUsedAt: apiTokenTable.lastUsedAt,
  revokedAt: apiTokenTable.revokedAt,
};

/** 受控操作：由后台脚本或具 admin 范围的身份调用。明文令牌只在这里返回一次。 */
export async function createBotToken(
  db: Db,
  input: {
    ownerId: string;
    name: string;
    scopes: readonly string[];
    expiresAt?: Date | null;
    createdBy: string;
  },
): Promise<{ token: string; view: BotTokenView }> {
  assertScopes(input.scopes);
  const name = input.name.trim();
  if (!name) throw new DomainError("VALIDATION", "请填写令牌名称");
  const generated = generateBotToken();
  const view = (
    await db
      .insert(apiTokenTable)
      .values({
        ownerId: input.ownerId,
        name,
        tokenHash: generated.hash,
        prefix: generated.prefix,
        scopes: input.scopes as Scope[],
        expiresAt: input.expiresAt ?? null,
        createdBy: input.createdBy,
      })
      .returning(viewColumns)
  )[0];
  if (!view) throw new DomainError("INTERNAL", "令牌写入失败");
  return { token: generated.token, view };
}

/** 令牌管理只对登录员工开放：bot 令牌不能查看、派生或吊销令牌，一次泄露才不会扩散。 */
function requireTokenManager(actor: Actor): void {
  if (actor.tokenId) {
    throw new DomainError("FORBIDDEN", "bot 令牌不能管理令牌，请用员工账号登录后再试");
  }
}

/**
 * 员工自助创建自己的 bot 令牌。范围不能超过本人此刻拥有的。
 */
export async function createOwnBotToken(
  db: Db,
  actor: Actor,
  input: { name: string; scopes: readonly string[]; expiresAt?: Date | null },
): Promise<{ token: string; view: BotTokenView }> {
  requireTokenManager(actor);
  const allowed = new Set<Scope>(actor.scopes);
  for (const scope of input.scopes) {
    if (!allowed.has(scope as Scope)) {
      throw new DomainError("FORBIDDEN", `不能授予本人没有的范围：${scope}`);
    }
  }
  return createBotToken(db, {
    ownerId: actor.userId,
    name: input.name,
    scopes: input.scopes,
    expiresAt: input.expiresAt ?? null,
    createdBy: actor.userId,
  });
}

/** 本人可以撤销自己的令牌；撤销他人的需要 admin 范围。 */
export async function revokeBotToken(db: Db, actor: Actor, tokenId: string): Promise<void> {
  requireTokenManager(actor);
  const [token] = await db
    .select({ id: apiTokenTable.id, ownerId: apiTokenTable.ownerId, revokedAt: apiTokenTable.revokedAt })
    .from(apiTokenTable)
    .where(eq(apiTokenTable.id, tokenId));
  if (!token || (token.ownerId !== actor.userId && !actor.scopes.includes("admin"))) {
    throw new DomainError("NOT_FOUND", "令牌不存在或无权操作");
  }
  if (token.revokedAt) return;
  await db.transaction(async (tx) => {
    await tx.update(apiTokenTable).set({ revokedAt: new Date() }).where(eq(apiTokenTable.id, tokenId));
    await writeAudit(tx, {
      actor,
      objectType: "api_token",
      objectId: tokenId,
      action: "revoke",
      metadata: { ownerId: token.ownerId },
    });
  });
}

/** 查看本人的令牌；查看他人的需要 admin 范围。 */
export async function listBotTokens(
  db: Db,
  actor: Actor,
  ownerId: string = actor.userId,
): Promise<BotTokenView[]> {
  requireTokenManager(actor);
  if (ownerId !== actor.userId) requireScope(actor, "admin");
  return db
    .select(viewColumns)
    .from(apiTokenTable)
    .where(eq(apiTokenTable.ownerId, ownerId))
    .orderBy(desc(apiTokenTable.createdAt));
}

/** 校验 bot 令牌并返回对应的操作者。令牌权限永远不超过所属员工此刻的能力。 */
export async function authenticateBotToken(db: Db, token: string, via: "api" | "mcp"): Promise<Actor | null> {
  const now = new Date();
  const [row] = await db
    .select({
      token: apiTokenTable,
      user: {
        id: authUser.id,
        role: authUser.role,
        postingEligible: authUser.postingEligible,
        banned: authUser.banned,
      },
    })
    .from(apiTokenTable)
    .innerJoin(authUser, eq(authUser.id, apiTokenTable.ownerId))
    .where(eq(apiTokenTable.tokenHash, hashToken(token)))
    .limit(1);
  if (!row) return null;

  const { token: record, user } = row;
  const usable =
    !user.banned && record.revokedAt === null && (record.expiresAt === null || record.expiresAt > now);
  if (!usable) return null;

  // 最近使用时间最多每分钟写一次，避免每个请求都写库。
  const minuteAgo = new Date(now.getTime() - 60_000);
  await db
    .update(apiTokenTable)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(apiTokenTable.id, record.id),
        or(isNull(apiTokenTable.lastUsedAt), lt(apiTokenTable.lastUsedAt, minuteAgo)),
      ),
    );

  // 员工被取消发帖资格或被降级后，令牌里多出来的范围立即失效。
  const ownerScopes = new Set(sessionActor(user).scopes);
  const scopes = record.scopes.filter((scope) => ownerScopes.has(scope));
  return { userId: record.ownerId, via, scopes, tokenId: record.id };
}
