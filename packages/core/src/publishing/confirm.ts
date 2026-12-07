// 确认发布（PRD 3.4.7 /“发布安全”）与改期 / 切换方式（PRD 3.4.8、4.4）：
// 员工确认“最终发出去的就是这一版”，服务端在这里做发布前检查，锁定版本，建立发布计划与单账号任务。
// 确认成功只代表已提交，不代表已经发布；真实发布由人工办理或渠道 API 完成。
import { randomUUID } from "node:crypto";
import {
  confirmationTable,
  contentTable,
  contentVersionTable,
  type Db,
  promotionBindingTable,
  publishPlanTable,
  publishTaskTable,
  type Tx,
} from "@geo-platform/db";
import {
  type ConfirmPublishInput,
  confirmPublishInput,
  DomainError,
  formatCode,
  isTaskBlocking,
  type PublishMode,
  parseWallTime,
  rescheduleTaskInput,
  resolveZonedTime,
  type TaskStatus,
} from "@geo-platform/shared";
import { and, eq } from "drizzle-orm";
import { type Actor, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { type ChannelAccountView, getChannelAccount } from "../catalog.ts";
import { refreshContentDisplay } from "../content/display.ts";
import { assertAssetsUsable, type ContentAssetView, loadVersionAssets } from "../content/service.ts";
import { applyTaskEvent } from "../tasks.ts";
import { parseInput } from "../validate.ts";
import { getPublishTask, type PublishTaskView } from "./service.ts";

/** 负责人隔离：不属于本人的稿件与不存在的稿件返回相同结果，不泄露它是否存在。 */
function assertCanAccess(actor: Actor, ownerId: string): void {
  if (actor.userId !== "system" && ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
  }
}

/** 计划的排期：立即办理，或账号所在地的某个时刻。 */
interface ResolvedSchedule {
  scheduleType: "now" | "at";
  localDate: string | null;
  localTime: string | null;
  timezone: string;
  /** 立即办理也记录时点 */
  scheduledAt: Date;
}

/**
 * 解析计划时间。当地时间可能是夏令时切换造成的“不存在的时刻”或“出现两次的时刻”，
 * 这两种情况都不能由系统静默决定：前者要求换时间，后者要求员工明确选较早还是较晚。
 */
function resolveSchedule(
  schedule: ConfirmPublishInput["schedule"],
  timezone: string,
  now: Date,
): ResolvedSchedule {
  if (schedule.type === "now") {
    return { scheduleType: "now", localDate: null, localTime: null, timezone, scheduledAt: now };
  }
  const wall = parseWallTime(schedule.localDate, schedule.localTime);
  if (!wall) throw new DomainError("VALIDATION", "计划时间的日期或时间不合法");

  let utc: Date;
  const resolved = resolveZonedTime(timezone, wall);
  if (resolved.kind === "nonexistent") {
    throw new DomainError("VALIDATION", "这个当地时间不存在（可能是夏令时切换），请换一个时间");
  } else if (resolved.kind === "ambiguous") {
    if (!schedule.ambiguity) {
      throw new DomainError(
        "VALIDATION",
        "这个当地时间因夏令时切换出现了两次，请选择按较早还是较晚的时间发布",
        {
          kind: "ambiguous",
          timezone,
          localDate: schedule.localDate,
          localTime: schedule.localTime,
        },
      );
    }
    utc = schedule.ambiguity === "earlier" ? resolved.earlier : resolved.later;
  } else {
    utc = resolved.utc;
  }
  if (utc.getTime() <= now.getTime()) throw new DomainError("VALIDATION", "计划时间已经过去，请重新选择");
  return {
    scheduleType: "at",
    localDate: schedule.localDate,
    localTime: schedule.localTime,
    timezone,
    scheduledAt: utc,
  };
}

/** 发布前检查。权限已在入口校验；这里检查必要内容、素材许可、账号资格与时间（服务端校验，不能靠勾选豁免）。 */
async function precheck(tx: Tx, actor: Actor, versionId: string, body: string): Promise<ContentAssetView[]> {
  if (body.trim().length === 0) throw new DomainError("VALIDATION", "正文为空，不能发布");
  const assets = await loadVersionAssets(tx, versionId);
  if (assets.length === 0) throw new DomainError("VALIDATION", "请至少选择一张图片");
  await assertAssetsUsable(
    tx,
    actor,
    assets.map((asset) => asset.id),
    new Date(),
  );
  return assets;
}

function assertAccountUsable(account: ChannelAccountView, publishMode: PublishMode): void {
  if (publishMode === "api" && account.apiStatus !== "admitted") {
    throw new DomainError("API_NOT_ADMITTED", "自动发帖尚未获准，请选择人工发帖", {
      apiStatus: account.apiStatus,
    });
  }
  if (publishMode === "manual" && !account.manualEnabled) {
    throw new DomainError("ACCOUNT_NOT_ELIGIBLE", "该发布账号没有人工发帖资格");
  }
}

/**
 * 同一个版本、同一个账号上还在占着发布位的任务：能安全替代的替代掉，其余的拒绝。
 * 返回最后被替代的那个任务，新任务用它记下“接替了谁”。
 */
async function supersedeOpenTasks(
  tx: Tx,
  actor: Actor,
  versionId: string,
  accountId: string,
  requestId: string,
  reason: string,
): Promise<string | null> {
  const open = await tx
    .select()
    .from(publishTaskTable)
    .where(and(eq(publishTaskTable.versionId, versionId), eq(publishTaskTable.accountId, accountId)));
  let supersededId: string | null = null;
  for (const task of open) {
    if (!isTaskBlocking(task.status)) continue;
    // 正在办理、执行中，或者开始执行后被暂停的任务，结果还不确定：必须先对账。
    const undecided =
      task.status === "reconciling" ||
      task.status === "executing" ||
      (task.status === "paused" && task.startedAt !== null);
    if (undecided) {
      throw new DomainError("CONFLICT", "这个版本有正在办理或结果未明的发布任务，请先在对账中处理");
    }
    await applyTaskEvent(tx, {
      taskId: task.id,
      event: "supersede",
      evidence: { neverStartedOrConfirmedNotPublished: true },
      actor,
      reason,
      requestId,
    });
    supersededId = task.id;
  }
  return supersededId;
}

/** 一次确认要发出去的内容与发布设置；确认发布和改期都整理成它，再落成计划与任务。 */
interface PlanDraft {
  requestId: string;
  contentId: string;
  version: typeof contentVersionTable.$inferSelect;
  account: ChannelAccountView;
  publishMode: PublishMode;
  schedule: ResolvedSchedule;
  checklist: ConfirmPublishInput["checklist"];
  assets: ContentAssetView[];
  /** 新任务接替的那个任务；首次确认时为空 */
  supersedesTaskId: string | null;
  /** AI 稿第一次确认时另记一条 AI 确认；改期时版本早已确认，不再记 */
  recordAiConfirmation: boolean;
  /** 新任务建立时写进流水的原因 */
  dispatchReason: string;
}

/** 建立确认记录、计划与任务，并派发人工任务。必须在事务内调用。 */
async function insertPlanWithTask(
  tx: Tx,
  actor: Actor,
  draft: PlanDraft,
): Promise<{ planId: string; taskId: string }> {
  const { version, account, schedule } = draft;

  // 不可变快照：确认的那一刻，实际要发出去的文案、素材与发布设置。
  const snapshot = {
    title: version.title,
    topic: version.topic,
    body: version.body,
    hashtags: version.hashtags,
    factRefs: version.factRefs,
    toVerify: version.toVerify,
    sourceType: version.sourceType,
    versionNo: version.versionNo,
    revision: version.revision,
    assets: draft.assets.map((asset) => ({
      id: asset.id,
      url: asset.url,
      licenseSource: asset.licenseSource,
      licenseType: asset.licenseType,
      licenseValidUntil: asset.licenseValidUntil?.toISOString() ?? null,
    })),
    account: {
      platform: account.platform,
      handle: account.handle,
      market: account.market,
      language: account.language,
    },
    publishMode: draft.publishMode,
    schedule: {
      type: schedule.scheduleType,
      localDate: schedule.localDate,
      localTime: schedule.localTime,
      timezone: schedule.timezone,
      scheduledAt: schedule.scheduledAt.toISOString(),
    },
  };

  const planId = randomUUID();
  const confirmationRows: Array<{
    objectType: "ai" | "risk" | "plan";
    objectId: string;
    checklist: Record<string, unknown>;
  }> = [];
  if (draft.recordAiConfirmation && version.sourceType === "ai") {
    confirmationRows.push({
      objectType: "ai",
      objectId: version.id,
      checklist: {
        adopted: true,
        copyReviewed: draft.checklist.copyReviewed,
        factsReviewed: draft.checklist.factsReviewed,
      },
    });
  }
  confirmationRows.push({
    objectType: "risk",
    objectId: version.id,
    checklist: {
      ...draft.checklist,
      serverChecks: { bodyPresent: true, assetsLicensed: true, accountEligible: true, scheduleValid: true },
    },
  });
  confirmationRows.push({ objectType: "plan", objectId: planId, checklist: { ...draft.checklist } });

  let planConfirmationId: string | null = null;
  for (const row of confirmationRows) {
    const [inserted] = await tx
      .insert(confirmationTable)
      .values({
        objectType: row.objectType,
        objectId: row.objectId,
        versionId: version.id,
        snapshot,
        checklist: row.checklist,
        result: "passed",
        operatorId: actor.userId,
      })
      .returning({ id: confirmationTable.id });
    if (!inserted) throw new DomainError("INTERNAL", "确认记录写入失败");
    if (row.objectType === "plan") planConfirmationId = inserted.id;
  }
  if (!planConfirmationId) throw new DomainError("INTERNAL", "确认记录写入失败");

  // 版本锁定：之后修改会新建版本，旧确认随之失效。
  if (version.status !== "confirmed") {
    await tx
      .update(contentVersionTable)
      .set({ status: "confirmed" })
      .where(and(eq(contentVersionTable.id, version.id), eq(contentVersionTable.status, version.status)));
  }

  await tx.insert(publishPlanTable).values({
    id: planId,
    contentId: draft.contentId,
    versionId: version.id,
    accountId: account.id,
    publishMode: draft.publishMode,
    scheduleType: schedule.scheduleType,
    localDate: schedule.localDate,
    localTime: schedule.localTime,
    timezone: schedule.timezone,
    scheduledAt: schedule.scheduledAt,
    confirmationId: planConfirmationId,
    requestId: draft.requestId,
    createdBy: actor.userId,
  });
  // App 推广：确认发布这一刻锁定稿件的推广入口配置，之后改配置不影响这个任务（交互原型“保存确认规则”）。
  const [promotion] = await tx
    .select({ id: promotionBindingTable.id })
    .from(promotionBindingTable)
    .where(and(eq(promotionBindingTable.contentId, draft.contentId), eq(promotionBindingTable.active, true)))
    .limit(1);
  const [created] = await tx
    .insert(publishTaskTable)
    .values({
      planId,
      contentId: draft.contentId,
      versionId: version.id,
      accountId: account.id,
      publishMode: draft.publishMode,
      scheduledAt: schedule.scheduledAt,
      supersedesTaskId: draft.supersedesTaskId,
      promotionBindingId: promotion?.id ?? null,
      createdBy: actor.userId,
    })
    .returning({ id: publishTaskTable.id });
  if (!created) throw new DomainError("INTERNAL", "发布任务写入失败");

  // 人工方式：计划成立即派单，进入“待人工发布”。自动方式要等执行进程到了时间来领。
  if (draft.publishMode === "manual") {
    await applyTaskEvent(tx, {
      taskId: created.id,
      event: "dispatch",
      evidence: { precheckPassed: true },
      actor,
      requestId: draft.requestId,
      reason: draft.dispatchReason,
    });
  }
  return { planId, taskId: created.id };
}

/** 按 requestId 找到已经建过的计划：重复提交直接返回那一次的任务。 */
async function findPlanByRequestId(
  tx: Tx,
  requestId: string,
): Promise<{ taskId: string; ownerId: string } | undefined> {
  const [replay] = await tx
    .select({ taskId: publishTaskTable.id, ownerId: contentTable.ownerId })
    .from(publishPlanTable)
    .innerJoin(contentTable, eq(contentTable.id, publishPlanTable.contentId))
    .innerJoin(publishTaskTable, eq(publishTaskTable.planId, publishPlanTable.id))
    .where(eq(publishPlanTable.requestId, requestId))
    .limit(1);
  return replay;
}

/**
 * 确认发布。requestId 是幂等键：重复提交返回同一个任务，不会重复建立计划。
 * 同一个版本可以再次确认（例如改时间、改方式），旧的未开始任务由新计划替代。
 */
export async function confirmPublish(db: Db, actor: Actor, raw: unknown): Promise<PublishTaskView> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(confirmPublishInput, raw);
  const now = new Date();

  const taskId = await db.transaction(async (tx) => {
    const replay = await findPlanByRequestId(tx, input.requestId);
    if (replay) {
      assertCanAccess(actor, replay.ownerId);
      return replay.taskId;
    }

    const [version] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, input.versionId))
      .for("update");
    // 不属于本人的稿件与不存在的稿件返回相同结果，不泄露它是否存在。
    if (!version) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    const [content] = await tx.select().from(contentTable).where(eq(contentTable.id, version.contentId));
    if (!content) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    assertCanAccess(actor, content.ownerId);
    // 持锁后再查一次：并发的重复请求拿到锁时，先到的那一个已经提交。
    const committed = await findPlanByRequestId(tx, input.requestId);
    if (committed) return committed.taskId;
    if (content.currentVersionId !== version.id || version.status === "superseded") {
      throw new DomainError("CONFLICT", "稿件已有更新的版本，请刷新后基于当前版本确认");
    }

    const assets = await precheck(tx, actor, version.id, version.body);
    const account = await getChannelAccount(tx);
    if (!account) throw new DomainError("INTERNAL", "尚未配置发布账号，请联系管理员");
    assertAccountUsable(account, input.publishMode);
    const schedule = resolveSchedule(input.schedule, account.timezone, now);
    const supersedesTaskId = await supersedeOpenTasks(
      tx,
      actor,
      version.id,
      account.id,
      input.requestId,
      "重新确认发布，原任务由新计划替代",
    );

    const created = await insertPlanWithTask(tx, actor, {
      requestId: input.requestId,
      contentId: content.id,
      version,
      account,
      publishMode: input.publishMode,
      schedule,
      checklist: input.checklist,
      assets,
      supersedesTaskId,
      recordAiConfirmation: true,
      dispatchReason: "",
    });

    await writeAudit(tx, {
      actor,
      objectType: "publish_plan",
      objectId: created.planId,
      action: "publish.confirm",
      toStatus: "confirmed",
      requestId: input.requestId,
      metadata: {
        contentId: content.id,
        versionId: version.id,
        taskId: created.taskId,
        publishMode: input.publishMode,
        supersedesTaskId,
      },
    });
    await refreshContentDisplay(tx, content.id);
    return created.taskId;
  });

  return getPublishTask(db, actor, taskId);
}

/** 任务已经不在“可以改”的状态时，说明为什么不能改。 */
function rescheduleBlockedMessage(status: TaskStatus): string {
  if (status === "reconciling" || status === "executing") return "任务已开始，请先对账。";
  if (status === "paused") return "任务已暂停待复核，恢复后才能改期。";
  if (status === "succeeded") return "任务已成功发布，不能改期或切换方式。";
  if (status === "failed") return "任务已失败，请回查稿件后重新确认发布。";
  return "任务已结束，不能改期或切换方式。";
}

/**
 * 改期 / 切换发布方式（PRD 3.4.8、4.4“切换人工/API 同样需确认未发并重新确认计划”）。
 * 只有从未开始的任务可以改：改完是一份新计划和新任务，旧任务被替代、不再执行。
 * requestId 是幂等键；已经开始或结果未明的任务要先对账。
 */
export async function rescheduleTask(
  db: Db,
  actor: Actor,
  taskId: string,
  raw: unknown,
): Promise<PublishTaskView> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(rescheduleTaskInput, raw);
  const now = new Date();

  const newTaskId = await db.transaction(async (tx) => {
    // 不属于本人的任务与不存在的任务返回相同结果，不泄露它是否存在。
    const assertOwnTask = (ownerId: string) => {
      if (actor.userId !== "system" && ownerId !== actor.userId) {
        throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
      }
    };
    const replay = await findPlanByRequestId(tx, input.requestId);
    if (replay) {
      assertOwnTask(replay.ownerId);
      return replay.taskId;
    }

    const [existing] = await tx.select().from(publishTaskTable).where(eq(publishTaskTable.id, taskId));
    if (!existing) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
    const [content] = await tx.select().from(contentTable).where(eq(contentTable.id, existing.contentId));
    if (!content) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
    assertOwnTask(content.ownerId);
    // 锁的顺序与确认发布保持一致（先版本、后任务），两个操作并发时不会互相等。
    const [version] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, existing.versionId))
      .for("update");
    const [task] = await tx
      .select()
      .from(publishTaskTable)
      .where(eq(publishTaskTable.id, taskId))
      .for("update");
    if (!task || !version) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
    // 已经开始或结果未明的任务要先对账；成功、失败、已结束的任务没有可改的计划。
    if (task.status !== "pending" && task.status !== "pending_manual") {
      throw new DomainError("INVALID_TRANSITION", rescheduleBlockedMessage(task.status));
    }
    if (content.currentVersionId !== version.id || version.status === "superseded") {
      throw new DomainError("CONFLICT", "稿件已有更新的版本，请刷新后基于当前版本确认");
    }
    const committed = await findPlanByRequestId(tx, input.requestId);
    if (committed) return committed.taskId;

    // 改期等于重新确认一次计划：发布前检查、账号资格和时间都要再过一遍。
    const assets = await precheck(tx, actor, version.id, version.body);
    const account = await getChannelAccount(tx);
    if (!account) throw new DomainError("INTERNAL", "尚未配置发布账号，请联系管理员");
    assertAccountUsable(account, input.publishMode);
    const schedule = resolveSchedule(input.schedule, account.timezone, now);

    const taskCode = formatCode("PUB", task.serial);
    // 这句话写在每一条被替代的旧任务上，所以不提具体的任务编号。
    await supersedeOpenTasks(
      tx,
      actor,
      version.id,
      account.id,
      input.requestId,
      "改期 / 切换方式：旧计划作废，由新计划接替",
    );
    const created = await insertPlanWithTask(tx, actor, {
      requestId: input.requestId,
      contentId: content.id,
      version,
      account,
      publishMode: input.publishMode,
      schedule,
      checklist: input.checklist,
      assets,
      supersedesTaskId: task.id,
      recordAiConfirmation: false,
      dispatchReason: `改期 / 切换方式，替代原任务 ${taskCode}`,
    });

    await writeAudit(tx, {
      actor,
      objectType: "publish_plan",
      objectId: created.planId,
      action: "publish.reschedule",
      toStatus: "confirmed",
      requestId: input.requestId,
      metadata: {
        contentId: content.id,
        versionId: version.id,
        taskId: created.taskId,
        replacedTaskId: task.id,
        publishMode: input.publishMode,
      },
    });
    await refreshContentDisplay(tx, content.id);
    return created.taskId;
  });

  return getPublishTask(db, actor, newTaskId);
}
