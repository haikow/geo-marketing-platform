// 审计：关键状态变化、确认、授权及配置变更都追加一条记录。
import type { Tx } from "@geo-platform/db";
import { type ActorVia, auditLogTable } from "@geo-platform/db";
import type { Actor } from "./actor.ts";

export interface AuditEntry {
  actor: Actor | null;
  objectType: string;
  objectId: string;
  action: string;
  fromStatus?: string | null;
  toStatus?: string | null;
  reason?: string;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

function viaOf(actor: Actor | null): ActorVia {
  if (!actor) return "system";
  return actor.via;
}

/** 调用方负责处在事务内，保证审计与业务写入同成同败。 */
export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLogTable).values({
    actorId: entry.actor?.userId ?? null,
    actorVia: viaOf(entry.actor),
    objectType: entry.objectType,
    objectId: entry.objectId,
    action: entry.action,
    fromStatus: entry.fromStatus ?? null,
    toStatus: entry.toStatus ?? null,
    reason: entry.reason ?? "",
    requestId: entry.requestId ?? null,
    metadata: entry.metadata ?? {},
  });
}
