// 发布任务状态机的落库实现：行锁 → 状态机判定 → 条件更新 → 流水与审计。

import { contentTable, publishTaskTable, type Tx, taskEventTable } from "@geo-platform/db";
import {
  assertTransition,
  DomainError,
  type TaskEvent,
  type TaskEvidence,
  type TaskStatus,
} from "@geo-platform/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { Actor } from "./actor.ts";
import { writeAudit } from "./audit.ts";
import { refreshContentDisplay } from "./content/display.ts";

export interface ApplyTaskEventInput {
  taskId: string;
  event: TaskEvent;
  evidence?: TaskEvidence;
  actor: Actor | null;
  reason?: string;
  requestId?: string;
  /** 明确失败时的归类与说明 */
  failureKind?: "permission" | "asset_expired" | "missed_window" | "api_error" | "other";
  failureReason?: string;
}

/**
 * 必须在事务内调用。条件更新保证并发下只有一个请求能把任务从原状态移走。
 */
export async function applyTaskEvent(
  tx: Tx,
  input: ApplyTaskEventInput,
): Promise<{ from: TaskStatus; to: TaskStatus }> {
  const [task] = await tx
    .select()
    .from(publishTaskTable)
    .where(eq(publishTaskTable.id, input.taskId))
    .for("update");
  if (!task) throw new DomainError("NOT_FOUND", "任务不存在");

  // 能否重试以库里记录的失败归类为准，调用方不能自己声明。
  const evidence: TaskEvidence =
    input.event === "retry"
      ? { ...input.evidence, retryableFailure: task.retryable }
      : (input.evidence ?? {});
  const { from, to } = assertTransition(task, input.event, evidence);
  const now = new Date();
  const reason = input.reason ?? "";

  const patch: Partial<typeof publishTaskTable.$inferInsert> = { status: to };
  switch (input.event) {
    case "dispatch":
      if (to === "executing") {
        patch.startedAt = now;
      } else if (to === "paused") {
        // 复查未通过转暂停：原因和其他暂停的来路一样记在任务上，详情页直接看得到。
        patch.pauseReason = reason;
      }
      break;
    case "miss_window":
      patch.pauseReason = reason || "错过获准执行时窗，未自动补发";
      patch.failureKind = "missed_window";
      break;
    case "pause":
      patch.pauseReason = reason;
      break;
    case "resume":
      patch.pauseReason = null;
      break;
    case "start_manual":
      patch.startedAt = now;
      break;
    case "api_failed":
      patch.finishedAt = now;
      patch.failureKind = input.failureKind ?? "api_error";
      patch.failureReason = input.failureReason ?? "";
      patch.retryable = input.evidence?.retryableFailure === true;
      break;
    case "api_succeeded":
    case "reconcile_published":
      patch.finishedAt = now;
      break;
    case "retry":
      // 沿用同一个任务，尝试号加一。
      patch.attemptNo = task.attemptNo + 1;
      patch.finishedAt = null;
      break;
    default:
      break;
  }

  const updated = await tx
    .update(publishTaskTable)
    .set(patch)
    .where(and(eq(publishTaskTable.id, task.id), eq(publishTaskTable.status, from)))
    .returning({ id: publishTaskTable.id });
  if (updated.length === 0) {
    throw new DomainError("CONFLICT", "任务状态刚被其他操作改变，请刷新后重试");
  }

  await tx.insert(taskEventTable).values({
    taskId: task.id,
    fromStatus: from,
    toStatus: to,
    event: input.event,
    actorId: input.actor?.userId ?? null,
    actorVia: input.actor?.via ?? "system",
    reason,
    requestId: input.requestId ?? null,
  });
  await writeAudit(tx, {
    actor: input.actor,
    objectType: "publish_task",
    objectId: task.id,
    action: `task.${input.event}`,
    fromStatus: from,
    toStatus: to,
    reason,
    requestId: input.requestId ?? null,
  });
  // 任务状态变了，稿件的易读状态在同一个事务里跟着更新。
  await refreshContentDisplay(tx, task.contentId);
  return { from, to };
}

const WAITING: readonly TaskStatus[] = ["pending", "pending_manual"];

/** 稿件修改后旧确认失效：暂停该版本所有尚未开始的任务，并将原审批标记为需重新审批。 */
export async function pauseUnpublishedTasksForVersion(
  tx: Tx,
  versionId: string,
  actor: Actor | null,
  reason: string,
): Promise<number> {
  const tasks = await tx
    .select({ id: publishTaskTable.id })
    .from(publishTaskTable)
    .where(and(eq(publishTaskTable.versionId, versionId), inArray(publishTaskTable.status, [...WAITING])));
  await pauseTasks(tx, tasks, actor, reason);
  await tx
    .update(publishTaskTable)
    .set({ approvalStatus: "invalidated" })
    .where(
      and(
        eq(publishTaskTable.versionId, versionId),
        inArray(publishTaskTable.status, ["paused", ...WAITING]),
      ),
    );
  return tasks.length;
}

/** 员工停用或失去发帖资格时：暂停其全部尚未开始的任务。已开始的留给对账。 */
export async function pauseUnpublishedTasksForOwner(
  tx: Tx,
  ownerId: string,
  actor: Actor | null,
  reason: string,
): Promise<number> {
  const tasks = await tx
    .select({ id: publishTaskTable.id })
    .from(publishTaskTable)
    .innerJoin(contentTable, eq(contentTable.id, publishTaskTable.contentId))
    .where(and(eq(contentTable.ownerId, ownerId), inArray(publishTaskTable.status, [...WAITING])));
  await pauseTasks(tx, tasks, actor, reason);
  return tasks.length;
}

async function pauseTasks(
  tx: Tx,
  tasks: readonly { id: string }[],
  actor: Actor | null,
  reason: string,
): Promise<void> {
  for (const task of tasks) {
    await applyTaskEvent(tx, { taskId: task.id, event: "pause", actor, reason });
  }
}
