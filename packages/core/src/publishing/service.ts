// 发布任务：列表、详情与人工办理动作（开始办理、登记回执、对账、取消、检查到期、更正回执）。
// 确认发布与改期见 confirm.ts；
// 状态能怎么变只在 shared 的状态机里定义，这里负责把规则落到数据库。

import {
  assetTable,
  auditLogTable,
  channelAccountTable,
  confirmationTable,
  contentAssetTable,
  contentTable,
  contentVersionTable,
  type Db,
  promotionBindingTable,
  promotionMasterLinkTable,
  promotionMasterLinkVersionTable,
  publishPlanTable,
  publishTaskTable,
  receiptTable,
  type Tx,
  taskEventTable,
} from "@geo-platform/db";
import {
  type AppPromotionConfig,
  type ApprovalStatus,
  appPromotionConfigInput,
  businessDayRange,
  correctReceiptInput,
  DomainError,
  formatCode,
  type IosFallbackMode,
  isDomainError,
  type ListTasksQuery,
  listTasksQuery,
  operateTaskInput,
  type PromotionEntryType,
  type PromotionMode,
  type PublishMode,
  type PublishPlacement,
  publishTaskOnPhoneInput,
  type SourceType,
  type TaskStatus,
  type TrafficType,
} from "@geo-platform/shared";
import { and, desc, eq, inArray, lt, type SQL, sql } from "drizzle-orm";
import { type Actor, assertOwned, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import type { AssetStore } from "../catalog.ts";
import { assertAssetsUsable, type ContentAssetView, loadVersionAssets } from "../content/service.ts";
import { resolveMasterUrl } from "../promotion/master-links.ts";
import { applyTaskEvent } from "../tasks.ts";
import { withUsbPhoneLock } from "../usb-phone-lock.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";
import { resolveConfiguredInstaHubDir } from "../viral/service.ts";
import {
  defaultPhonePublisher,
  isPhonePublishablePlatform,
  type PhonePublisher,
  type PhonePublishMedia,
} from "./phone-publisher.ts";
import { assertReceiptAccount, assertReceiptTime, normalizePostUrl, receiptRejected } from "./receipts.ts";

export interface PublishTaskEventView {
  id: number;
  event: string;
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus | null;
  reason: string;
  actorVia: string;
  createdAt: Date;
}

export interface TaskPromotionSummary {
  bindingId: string;
  entryType: PromotionEntryType;
  trackingId: string;
  mode: PromotionMode;
  masterLinkId: string | null;
  promotionCode: string | null;
  masterUrl: string | null;
  derivedUrl: string | null;
  configVersion: number | null;
  iosFallbackMode: IosFallbackMode;
}

export interface PublishTaskSummary {
  id: string;
  /** 展示用业务编号 PUB-1003 */
  code: string;
  contentId: string;
  contentCode: string;
  versionId: string;
  versionNo: number;
  title: string;
  topic: string;
  sourceType: SourceType;
  status: TaskStatus;
  publishMode: PublishMode;
  placement: PublishPlacement;
  trafficType: TrafficType;
  storySemiAuto: boolean;
  approvalStatus: ApprovalStatus;
  approvalNote: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  /** 发布账号所在地的日期与时间；立即办理为空 */
  localDate: string | null;
  localTime: string | null;
  timezone: string;
  /** 统一换算后的 UTC 时点；立即办理记的是确认的那一刻 */
  scheduledAt: Date;
  attemptNo: number;
  pauseReason: string | null;
  failureKind: string | null;
  failureReason: string | null;
  retryable: boolean;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  account: { id: string; platform: string; handle: string; displayName: string };
  receipt: { postUrl: string; postId: string | null; actualAt: Date } | null;
  /** 确认发布那一刻锁定的推广主链接与本平台专属派生地址 */
  promotion: TaskPromotionSummary | null;
}

export interface ReceiptView {
  id: string;
  postUrl: string;
  postId: string | null;
  actualAt: Date;
  status: "valid" | "corrected" | "void";
  /** 更正或撤销时填写的原因 */
  reason: string;
  createdAt: Date;
  /** 更正前的原回执 */
  previous: { postUrl: string; actualAt: Date } | null;
}

/** 任务锁定的稿件：确认那一刻的图文，以及它最近一次的确认记录。 */
export interface LockedVersionView {
  versionNo: number;
  topic: string;
  title: string;
  body: string;
  hashtags: string[];
  assets: ContentAssetView[];
  /** 核对依据：确认清单的结论和当时留下的说明 */
  confirmation: { at: Date; result: string; note: string } | null;
}

export interface PublishTaskView extends PublishTaskSummary {
  /** 状态流水，按发生顺序 */
  events: PublishTaskEventView[];
  version: LockedVersionView;
  /** 这个任务的全部回执，新的在前；更正与撤销的记录也在这里 */
  receipts: ReceiptView[];
  /** 改期或重新确认之后：被它替代的任务、替代它的新任务 */
  replaced: { supersedesCode: string | null; supersededByCode: string | null };
}

/** 办理结果：任务当前的状态，加上给人看的一句话说明（例如“尚未到期”）。 */
export type OperateTaskResult = PublishTaskView & { notice: string | null };

export interface PhonePublishTaskResult extends OperateTaskResult {
  phoneState: "dry_run" | "published" | "submitted";
  instaHubTaskId: string;
  permalink: string | null;
  screenshotPath: string | null;
}

/** 任务、计划、稿件、版本、账号五张表联查后的一行。 */
interface SummaryRow {
  id: string;
  serial: number;
  ownerId: string;
  contentId: string;
  contentSerial: number;
  versionId: string;
  versionNo: number;
  title: string;
  topic: string;
  sourceType: SourceType;
  status: TaskStatus;
  publishMode: PublishMode;
  placement: string;
  trafficType: string;
  storySemiAuto: boolean;
  approvalStatus: string;
  approvalNote: string;
  approvedBy: string | null;
  approvedAt: Date | null;
  localDate: string | null;
  localTime: string | null;
  timezone: string;
  /** 人工任务确认即排期，API 任务可能尚未排期；统一按可空处理 */
  scheduledAt: Date | null;
  attemptNo: number;
  pauseReason: string | null;
  failureKind: string | null;
  failureReason: string | null;
  retryable: boolean;
  startedAt: Date | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  supersedesTaskId: string | null;
  promotionBindingId: string | null;
  masterLinkVersionId: string | null;
  accountId: string;
  platform: string;
  handle: string;
  displayName: string;
}

const taskCode = "PUB";

/** 任务页的分组。与首页状态卡的口径对应：办理中包含执行中与待对账，异常包含失败与暂停。 */
const TAB_STATUSES: Record<NonNullable<ListTasksQuery["tab"]>, readonly TaskStatus[]> = {
  pending: ["pending", "pending_manual"],
  processing: ["executing", "reconciling"],
  succeeded: ["succeeded"],
  abnormal: ["failed", "paused"],
};

const summaryColumns = {
  id: publishTaskTable.id,
  serial: publishTaskTable.serial,
  ownerId: contentTable.ownerId,
  contentId: publishTaskTable.contentId,
  contentSerial: contentTable.serial,
  versionId: publishTaskTable.versionId,
  versionNo: contentVersionTable.versionNo,
  title: contentVersionTable.title,
  topic: contentVersionTable.topic,
  sourceType: contentTable.sourceType,
  status: publishTaskTable.status,
  publishMode: publishTaskTable.publishMode,
  placement: publishTaskTable.placement,
  trafficType: publishTaskTable.trafficType,
  storySemiAuto: publishTaskTable.storySemiAuto,
  approvalStatus: publishTaskTable.approvalStatus,
  approvalNote: publishTaskTable.approvalNote,
  approvedBy: publishTaskTable.approvedBy,
  approvedAt: publishTaskTable.approvedAt,
  localDate: publishPlanTable.localDate,
  localTime: publishPlanTable.localTime,
  timezone: publishPlanTable.timezone,
  scheduledAt: publishTaskTable.scheduledAt,
  attemptNo: publishTaskTable.attemptNo,
  pauseReason: publishTaskTable.pauseReason,
  failureKind: publishTaskTable.failureKind,
  failureReason: publishTaskTable.failureReason,
  retryable: publishTaskTable.retryable,
  startedAt: publishTaskTable.startedAt,
  finishedAt: publishTaskTable.finishedAt,
  createdAt: publishTaskTable.createdAt,
  updatedAt: publishTaskTable.updatedAt,
  supersedesTaskId: publishTaskTable.supersedesTaskId,
  promotionBindingId: publishTaskTable.promotionBindingId,
  masterLinkVersionId: publishTaskTable.masterLinkVersionId,
  accountId: publishTaskTable.accountId,
  platform: channelAccountTable.platform,
  handle: channelAccountTable.handle,
  displayName: channelAccountTable.displayName,
};

/** 任务、计划、稿件、版本、账号联查；调用方必须加上按负责人过滤的条件。 */
function summaryQuery(db: Db, where: SQL | undefined, limit?: number) {
  const base = db
    .select(summaryColumns)
    .from(publishTaskTable)
    .innerJoin(publishPlanTable, eq(publishPlanTable.id, publishTaskTable.planId))
    .innerJoin(contentTable, eq(contentTable.id, publishTaskTable.contentId))
    .innerJoin(contentVersionTable, eq(contentVersionTable.id, publishTaskTable.versionId))
    .innerJoin(channelAccountTable, eq(channelAccountTable.id, publishTaskTable.accountId))
    .where(where)
    .orderBy(desc(publishTaskTable.serial));
  if (limit === undefined) return base;
  return base.limit(limit);
}

/** 补上有效回执并整理成对外的结构。 */
async function toSummaries(db: Db, rows: SummaryRow[]): Promise<PublishTaskSummary[]> {
  const taskIds = rows.map((row) => row.id);
  const receipts =
    taskIds.length === 0
      ? []
      : await db
          .select({
            taskId: receiptTable.taskId,
            postUrl: receiptTable.postUrl,
            postId: receiptTable.postId,
            actualAt: receiptTable.actualAt,
          })
          .from(receiptTable)
          .where(and(inArray(receiptTable.taskId, taskIds), eq(receiptTable.status, "valid")))
          .orderBy(desc(receiptTable.actualAt));
  // 一个任务最多一条有效回执；万一出现多条，取最近的一条。
  const receiptByTask = new Map(receipts.map((receipt) => [receipt.taskId, receipt]));

  const bindingIds = [
    ...new Set(rows.map((r) => r.promotionBindingId).filter((id): id is string => id !== null)),
  ];
  const bindings =
    bindingIds.length > 0
      ? await db.select().from(promotionBindingTable).where(inArray(promotionBindingTable.id, bindingIds))
      : [];
  const bindingById = new Map(bindings.map((b) => [b.id, b]));

  const masterLinkIds = [
    ...new Set(bindings.map((b) => b.masterLinkId).filter((id): id is string => id !== null)),
  ];
  const [masterLinks, masterVersions] = await Promise.all([
    masterLinkIds.length > 0
      ? db.select().from(promotionMasterLinkTable).where(inArray(promotionMasterLinkTable.id, masterLinkIds))
      : Promise.resolve([]),
    masterLinkIds.length > 0
      ? db
          .select()
          .from(promotionMasterLinkVersionTable)
          .where(inArray(promotionMasterLinkVersionTable.masterLinkId, masterLinkIds))
      : Promise.resolve([]),
  ]);
  const linkById = new Map(masterLinks.map((m) => [m.id, m]));
  const versionById = new Map(masterVersions.map((v) => [v.id, v]));

  return rows.map((row) => {
    const receipt = receiptByTask.get(row.id);
    const code = formatCode(taskCode, row.serial);
    let promotion: TaskPromotionSummary | null = null;
    if (row.promotionBindingId) {
      const binding = bindingById.get(row.promotionBindingId);
      if (binding) {
        const rawCfg = (binding.config ?? {}) as Record<string, unknown>;
        const parsedCfg = appPromotionConfigInput.safeParse(binding.config);
        const appCfg: AppPromotionConfig | null = parsedCfg.success ? parsedCfg.data : null;
        const mode: PromotionMode =
          rawCfg.promotionMode === "direct" || rawCfg.promotionMode === "landing"
            ? rawCfg.promotionMode
            : binding.masterLinkId
              ? "direct"
              : "landing";
        const link = binding.masterLinkId ? linkById.get(binding.masterLinkId) : undefined;
        const verId = row.masterLinkVersionId ?? binding.masterLinkVersionId;
        const ver =
          (verId ? versionById.get(verId) : undefined) ??
          (link
            ? masterVersions.find((v) => v.masterLinkId === link.id && v.versionNo === link.activeVersionNo)
            : undefined);
        const masterUrl = link ? resolveMasterUrl(link, appCfg) : null;
        let derivedUrl: string | null = null;
        if (masterUrl) {
          const u = new URL(masterUrl);
          u.searchParams.set("src", row.platform.toLowerCase());
          u.searchParams.set("pub", code);
          derivedUrl = u.toString();
        }
        promotion = {
          bindingId: binding.id,
          entryType: binding.entryType,
          trackingId: link?.trackingId ?? binding.entryCode,
          mode,
          masterLinkId: link?.id ?? null,
          promotionCode: link?.promotionCode ?? null,
          masterUrl,
          derivedUrl,
          configVersion: ver?.versionNo ?? link?.activeVersionNo ?? null,
          iosFallbackMode:
            ver?.iosFallbackMode === "plain_store_clicks_only" ? "plain_store_clicks_only" : "campaign",
        };
      }
    }

    return {
      id: row.id,
      code,
      contentId: row.contentId,
      contentCode: formatCode("CT", row.contentSerial),
      versionId: row.versionId,
      versionNo: row.versionNo,
      title: row.title,
      topic: row.topic,
      sourceType: row.sourceType,
      status: row.status,
      publishMode: row.publishMode,
      placement: (row.placement as PublishPlacement) || "feed",
      trafficType: (row.trafficType as TrafficType) || "organic",
      storySemiAuto: row.storySemiAuto,
      approvalStatus: (row.approvalStatus as ApprovalStatus) || "approved",
      approvalNote: row.approvalNote,
      approvedBy: row.approvedBy,
      approvedAt: row.approvedAt,
      localDate: row.localDate,
      localTime: row.localTime,
      timezone: row.timezone,
      scheduledAt: row.scheduledAt ?? row.createdAt,
      attemptNo: row.attemptNo,
      pauseReason: row.pauseReason,
      failureKind: row.failureKind,
      failureReason: row.failureReason,
      retryable: row.retryable,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      account: {
        id: row.accountId,
        platform: row.platform,
        handle: row.handle,
        displayName: row.displayName,
      },
      receipt: receipt
        ? { postUrl: receipt.postUrl, postId: receipt.postId, actualAt: receipt.actualAt }
        : null,
      promotion,
    };
  });
}

/**
 * 本人的发布任务。只返回负责人本人的数据，越权 ID 一律查不到。
 * V4.11.6 支持按自定义日期（上海自然日，已发布取有效回执 actualAt，未发布取 scheduledAt，支持未来计划日期）、
 * 任务状态与发布平台独立筛选。
 */
export async function listPublishTasks(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<{ items: PublishTaskSummary[]; nextCursor: number | null }> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(listTasksQuery, raw);
  const startBound = input.startDate ? businessDayRange(input.startDate)?.start : undefined;
  const endBound = input.endDate ? businessDayRange(input.endDate)?.end : undefined;

  const applicableAtSql = sql<Date | null>`(
    case
      when ${publishTaskTable.status} = 'succeeded' then (
        select r.actual_at
        from receipt r
        where r.task_id = ${publishTaskTable.id} and r.status = 'valid'
        order by r.actual_at desc
        limit 1
      )
      else ${publishTaskTable.scheduledAt}
    end
  )`;

  const rows = await summaryQuery(
    db,
    and(
      eq(contentTable.ownerId, actor.userId),
      input.tab ? inArray(publishTaskTable.status, [...TAB_STATUSES[input.tab]]) : undefined,
      input.status ? eq(publishTaskTable.status, input.status) : undefined,
      input.platform ? sql`lower(${channelAccountTable.platform}) = ${input.platform}` : undefined,
      startBound ? sql`${applicableAtSql} >= ${startBound}` : undefined,
      endBound ? sql`${applicableAtSql} < ${endBound}` : undefined,
      input.contentId ? eq(publishTaskTable.contentId, input.contentId) : undefined,
      input.cursor ? lt(publishTaskTable.serial, input.cursor) : undefined,
    ),
    input.limit + 1,
  );
  const page = rows.slice(0, input.limit);
  return {
    items: await toSummaries(db, page),
    nextCursor: rows.length > input.limit ? (page.at(-1)?.serial ?? null) : null,
  };
}

export async function getPublishTask(db: Db, actor: Actor, taskId: string): Promise<PublishTaskView> {
  requireScope(actor, "publish:confirm");
  const [row] = await summaryQuery(db, eq(publishTaskTable.id, taskId), 1);
  // 不属于本人的任务与不存在的任务返回相同结果，不泄露它是否存在。
  if (!row) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
  assertOwned(actor, row.ownerId);

  const [summary] = await toSummaries(db, [row]);
  const events = await db
    .select({
      id: taskEventTable.id,
      event: taskEventTable.event,
      fromStatus: taskEventTable.fromStatus,
      toStatus: taskEventTable.toStatus,
      reason: taskEventTable.reason,
      actorVia: taskEventTable.actorVia,
      createdAt: taskEventTable.createdAt,
    })
    .from(taskEventTable)
    .where(eq(taskEventTable.taskId, taskId))
    .orderBy(taskEventTable.id);
  if (!summary) throw new DomainError("INTERNAL", "任务读取失败");

  // 锁定的稿件：版本行不再变化（改稿会新建版本），直接读它和确认那一刻的图片。
  const [version] = await db
    .select({
      versionNo: contentVersionTable.versionNo,
      topic: contentVersionTable.topic,
      title: contentVersionTable.title,
      body: contentVersionTable.body,
      hashtags: contentVersionTable.hashtags,
    })
    .from(contentVersionTable)
    .where(eq(contentVersionTable.id, row.versionId));
  const [confirmation] = await db
    .select({
      createdAt: confirmationTable.createdAt,
      result: confirmationTable.result,
      checklist: confirmationTable.checklist,
    })
    .from(confirmationTable)
    .where(eq(confirmationTable.versionId, row.versionId))
    .orderBy(desc(confirmationTable.createdAt), desc(confirmationTable.id))
    .limit(1);
  const assets = version ? await db.transaction((tx) => loadVersionAssets(tx, row.versionId)) : [];

  const receiptRows = await db
    .select({
      id: receiptTable.id,
      postUrl: receiptTable.postUrl,
      postId: receiptTable.postId,
      actualAt: receiptTable.actualAt,
      status: receiptTable.status,
      reason: receiptTable.reason,
      correctionOfId: receiptTable.correctionOfId,
      createdAt: receiptTable.createdAt,
    })
    .from(receiptTable)
    .where(eq(receiptTable.taskId, taskId))
    .orderBy(desc(receiptTable.createdAt), desc(receiptTable.id));
  const receiptById = new Map(receiptRows.map((receipt) => [receipt.id, receipt]));

  const supersedes = row.supersedesTaskId
    ? await db
        .select({ serial: publishTaskTable.serial })
        .from(publishTaskTable)
        .where(eq(publishTaskTable.id, row.supersedesTaskId))
    : [];
  const [supersededBy] = await db
    .select({ serial: publishTaskTable.serial })
    .from(publishTaskTable)
    .where(eq(publishTaskTable.supersedesTaskId, taskId))
    .orderBy(desc(publishTaskTable.serial))
    .limit(1);

  return {
    ...summary,
    events,
    version: {
      versionNo: version?.versionNo ?? row.versionNo,
      topic: version?.topic ?? "",
      title: version?.title ?? row.title,
      body: version?.body ?? "",
      hashtags: version?.hashtags ?? [],
      assets,
      confirmation: confirmation
        ? {
            at: confirmation.createdAt,
            result: confirmation.result,
            note: typeof confirmation.checklist.note === "string" ? confirmation.checklist.note : "",
          }
        : null,
    },
    receipts: receiptRows.map((receipt) => {
      const previous = receipt.correctionOfId ? receiptById.get(receipt.correctionOfId) : undefined;
      return {
        id: receipt.id,
        postUrl: receipt.postUrl,
        postId: receipt.postId,
        actualAt: receipt.actualAt,
        status: receipt.status,
        reason: receipt.reason,
        createdAt: receipt.createdAt,
        previous: previous ? { postUrl: previous.postUrl, actualAt: previous.actualAt } : null,
      };
    }),
    replaced: {
      supersedesCode: supersedes[0] ? formatCode(taskCode, supersedes[0].serial) : null,
      supersededByCode: supersededBy ? formatCode(taskCode, supersededBy.serial) : null,
    },
  };
}

/** 锁定任务行并核对归属；不属于本人的任务与不存在的任务返回相同结果。 */
async function lockOwnedTask(tx: Tx, actor: Actor, taskId: string) {
  const [task] = await tx
    .select()
    .from(publishTaskTable)
    .where(eq(publishTaskTable.id, taskId))
    .for("update");
  if (!task) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
  const [content] = await tx
    .select({ ownerId: contentTable.ownerId })
    .from(contentTable)
    .where(eq(contentTable.id, task.contentId));
  if (!content) throw new DomainError("NOT_FOUND", "任务不存在或无权访问");
  assertOwned(actor, content.ownerId);
  return task;
}

/** 发布账号的链接规则用到的两项。 */
async function accountIdentity(tx: Tx, accountId: string) {
  const [account] = await tx
    .select({ platform: channelAccountTable.platform, handle: channelAccountTable.handle })
    .from(channelAccountTable)
    .where(eq(channelAccountTable.id, accountId));
  return account ?? { platform: "", handle: "" };
}

/**
 * 人工办理发布任务。任务页的按钮都走这里：
 * 开始办理、登记原帖回执、对账确认未发或仍未知、取消、恢复、检查是否到期。
 */
export async function operateTask(
  db: Db,
  actor: Actor,
  taskId: string,
  raw: unknown,
): Promise<OperateTaskResult> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(operateTaskInput, raw);
  const now = new Date();
  let notice: string | null = null;

  await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, actor, taskId);

    switch (input.action) {
      case "start":
        if (task.approvalStatus !== "approved") {
          throw new DomainError("CONFLICT", "该发布目标尚未通过人工审批，请先完成审批核验");
        }
        await applyTaskEvent(tx, { taskId, event: "start_manual", actor });
        break;
      case "record_receipt": {
        if (task.approvalStatus !== "approved") {
          throw new DomainError("CONFLICT", "该发布目标尚未通过人工审批，请先完成审批核验");
        }
        const actualAt = new Date(input.actualAt);
        assertReceiptTime(actualAt, task.createdAt, now);
        const rawUrl = input.postUrl.trim();
        const trimmedPostId = input.postId?.trim() || null;
        let postUrl = "";
        let dedupKey = "";
        if (!rawUrl) {
          if (task.placement !== "story") {
            throw new DomainError("VALIDATION", "非 Story 版位必须提供有效的原帖 HTTPS 链接");
          }
          if (!trimmedPostId || !input.reason.trim()) {
            throw new DomainError(
              "VALIDATION",
              "Story 到期无公开链接时，必须填写唯一证据键（Story ID）与真实发布证据说明",
            );
          }
          dedupKey = `story:${trimmedPostId}`;
        } else {
          postUrl = normalizePostUrl(rawUrl);
          const account = await accountIdentity(tx, task.accountId);
          assertReceiptAccount(account.platform, account.handle, postUrl);
          dedupKey = trimmedPostId ?? postUrl;
        }
        try {
          await tx.insert(receiptTable).values({
            taskId: task.id,
            accountId: task.accountId,
            postId: trimmedPostId,
            postUrl,
            dedupKey,
            actualAt,
            operatorId: actor.userId,
            reason: input.reason,
          });
        } catch (error) {
          if (isUniqueViolation(error)) throw receiptRejected("duplicate");
          throw error;
        }
        // 还没点“开始办理”就直接登记：补记办理过程，流水里两步都在。
        if (task.status === "pending_manual") {
          await applyTaskEvent(tx, { taskId, event: "start_manual", actor });
        }
        await applyTaskEvent(tx, {
          taskId,
          event: "reconcile_published",
          evidence: { verifiedReceipt: true },
          actor,
          reason: input.reason,
        });
        break;
      }
      case "approve": {
        if (task.status !== "paused" || task.startedAt !== null) {
          throw new DomainError("INVALID_TRANSITION", "只有尚未执行且处于待审批/暂停状态的目标可以办理审批");
        }
        await assertResumable(tx, actor, task.versionId, task.publishMode, task.accountId);
        await tx
          .update(publishTaskTable)
          .set({
            approvalStatus: "approved",
            approvalNote: input.note,
            approvedBy: actor.userId,
            approvedAt: now,
          })
          .where(eq(publishTaskTable.id, task.id));
        await applyTaskEvent(tx, {
          taskId,
          event: "resume",
          evidence: { neverStartedOrConfirmedNotPublished: true, precheckPassed: true },
          actor,
          reason: `审批通过：${input.note}`,
        });
        notice = "人工审批已通过，任务已进入待发布排期。";
        break;
      }
      case "reject_approval": {
        if (
          task.startedAt !== null ||
          (task.status !== "paused" && task.status !== "pending" && task.status !== "pending_manual")
        ) {
          throw new DomainError("INVALID_TRANSITION", "已开始执行或已结束的任务不能退回审批");
        }
        const rejectReason = `审批退回：${input.note}`;
        if (task.status !== "paused") {
          await applyTaskEvent(tx, { taskId, event: "pause", actor, reason: rejectReason });
        } else {
          await tx
            .update(publishTaskTable)
            .set({ pauseReason: rejectReason })
            .where(eq(publishTaskTable.id, task.id));
          await tx.insert(taskEventTable).values({
            taskId: task.id,
            fromStatus: "paused",
            toStatus: "paused",
            event: "pause",
            actorId: actor.userId,
            actorVia: actor.via,
            reason: rejectReason,
          });
          await writeAudit(tx, {
            actor,
            objectType: "publish_task",
            objectId: task.id,
            action: "task.reject_approval",
            fromStatus: "paused",
            toStatus: "paused",
            reason: rejectReason,
          });
        }
        await tx
          .update(publishTaskTable)
          .set({
            approvalStatus: "rejected",
            approvalNote: input.note,
            approvedBy: null,
            approvedAt: null,
          })
          .where(eq(publishTaskTable.id, task.id));
        notice = "该目标已退回审批，修改或重新核验前不会执行发布。";
        break;
      }
      case "not_published":
        await applyTaskEvent(tx, {
          taskId,
          event: "reconcile_not_published",
          evidence: { confirmedNotPublished: true },
          actor,
          reason: input.reason,
        });
        break;
      case "still_unknown":
        await applyTaskEvent(tx, { taskId, event: "reconcile_unknown", actor, reason: input.reason });
        break;
      case "cancel":
        await applyTaskEvent(tx, { taskId, event: "cancel", actor, reason: input.reason });
        break;
      case "resume":
        await assertResumable(tx, actor, task.versionId, task.publishMode, task.accountId);
        if (task.approvalStatus !== "approved") {
          throw new DomainError("CONFLICT", "该发布目标尚未通过人工审批（或需重新审批），请先完成审批核验");
        }
        await applyTaskEvent(tx, {
          taskId,
          event: "resume",
          // 只有从未开始执行的暂停任务才能直接恢复；开始过的必须先对账确认未发。
          evidence: { neverStartedOrConfirmedNotPublished: task.startedAt === null, precheckPassed: true },
          actor,
        });
        break;
      case "check_due": {
        if (task.status !== "pending") {
          throw new DomainError("INVALID_TRANSITION", "只有待执行的任务需要检查是否到期");
        }
        if ((task.scheduledAt?.getTime() ?? 0) > now.getTime()) {
          notice = "尚未到期。到了计划时间会自动检查并执行。";
          break;
        }
        // 到期后先做发布前复查，和自动派发前的检查一致：不通过就转为暂停待复核，不自动补发。
        try {
          await assertResumable(tx, actor, task.versionId, task.publishMode, task.accountId);
        } catch (error) {
          if (!isDomainError(error)) throw error;
          // 复查的报错本身已经写明“复查未通过：原因”。
          const reason = error.message;
          await applyTaskEvent(tx, {
            taskId,
            event: "dispatch",
            evidence: { precheckPassed: false },
            actor,
            reason,
          });
          notice = `${reason}。任务已转为暂停待复核。`;
          break;
        }
        // 这里只做检查，不执行发布：自动发帖的执行器还没有接通，接通后由它按计划时间派发。
        notice = "已到期，复查通过。自动发帖还没有接通执行，暂时不会自动发布；可以改用人工发帖。";
        break;
      }
    }
  });

  return { ...(await getPublishTask(db, actor, taskId)), notice };
}

/**
 * 更正发布回执（PRD 3.5.4 / 4.4“成功 → 更正回执”）。
 * 链接或时间录错：旧回执标为已更正，新回执接替，任务仍是成功，原值和新值都留着。
 * 误记成功：撤销有效成功标记，任务回到待对账，确认未发后才能重新办理。
 */
export async function correctReceipt(
  db: Db,
  actor: Actor,
  taskId: string,
  raw: unknown,
): Promise<PublishTaskView> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(correctReceiptInput, raw);
  const now = new Date();

  await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, actor, taskId);
    if (task.status !== "succeeded") {
      throw new DomainError("INVALID_TRANSITION", "只有成功的任务可以更正回执");
    }
    const [current] = await tx
      .select()
      .from(receiptTable)
      .where(and(eq(receiptTable.taskId, task.id), eq(receiptTable.status, "valid")))
      .for("update");
    if (!current) throw new DomainError("CONFLICT", "这个任务没有有效的成功回执，无法更正");

    if (input.kind === "link_or_time") {
      const actualAt = new Date(input.actualAt);
      assertReceiptTime(actualAt, task.createdAt, now);
      const rawUrl = input.postUrl.trim();
      const trimmedPostId = input.postId?.trim() || null;
      let postUrl = "";
      let dedupKey = "";
      if (!rawUrl) {
        if (task.placement !== "story") {
          throw new DomainError("VALIDATION", "非 Story 版位必须提供有效的原帖 HTTPS 链接");
        }
        if (!trimmedPostId) {
          throw new DomainError("VALIDATION", "Story 到期无公开链接时，必须填写唯一证据键（Story ID）");
        }
        dedupKey = `story:${trimmedPostId}`;
      } else {
        postUrl = normalizePostUrl(rawUrl);
        const account = await accountIdentity(tx, task.accountId);
        assertReceiptAccount(account.platform, account.handle, postUrl);
        dedupKey = trimmedPostId ?? postUrl;
      }
      // 先让旧回执让出唯一键，再写新回执：同一个任务自始至终只有一条有效成功回执。
      await tx.update(receiptTable).set({ status: "corrected" }).where(eq(receiptTable.id, current.id));
      try {
        await tx.insert(receiptTable).values({
          taskId: task.id,
          accountId: task.accountId,
          postId: trimmedPostId,
          postUrl,
          dedupKey,
          actualAt,
          operatorId: actor.userId,
          correctionOfId: current.id,
          reason: input.reason,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw receiptRejected("duplicate");
        throw error;
      }
      await writeAudit(tx, {
        actor,
        objectType: "publish_receipt",
        objectId: current.id,
        action: "receipt.correct",
        reason: input.reason,
        metadata: {
          taskId: task.id,
          previous: { postUrl: current.postUrl, actualAt: current.actualAt.toISOString() },
          next: { postUrl, actualAt: actualAt.toISOString() },
        },
      });
    } else {
      await tx
        .update(receiptTable)
        .set({
          status: "void",
          // 这条回执本身是更正得来的时，它记着当时更正的原因，不能被撤销原因盖掉（PRD 4.4）。
          // 撤销的原因另有去处：下面的状态流水和审计记录。
          ...(current.correctionOfId ? {} : { reason: input.reason }),
        })
        .where(eq(receiptTable.id, current.id));
      await applyTaskEvent(tx, { taskId, event: "revoke_success", actor, reason: input.reason });
      await writeAudit(tx, {
        actor,
        objectType: "publish_receipt",
        objectId: current.id,
        action: "receipt.revoke",
        fromStatus: "valid",
        toStatus: "void",
        reason: input.reason,
        metadata: {
          taskId: task.id,
          receiptId: current.id,
          postUrl: current.postUrl,
          actualAt: current.actualAt.toISOString(),
        },
      });
    }
  });

  return getPublishTask(db, actor, taskId);
}

/** 恢复或到期检查前的复查：稿件没有新版本、账号仍可用于该发布方式、素材许可仍然有效。 */
async function assertResumable(
  tx: Tx,
  actor: Actor,
  versionId: string,
  publishMode: PublishMode,
  accountId: string,
): Promise<void> {
  const [version] = await tx
    .select({ contentId: contentVersionTable.contentId })
    .from(contentVersionTable)
    .where(eq(contentVersionTable.id, versionId));
  const [content] = await tx
    .select({ currentVersionId: contentTable.currentVersionId })
    .from(contentTable)
    .where(eq(contentTable.id, version?.contentId ?? ""));
  if (!version || !content || content.currentVersionId !== versionId) {
    throw new DomainError("INVALID_TRANSITION", "复查未通过：稿件已有更新的版本，请重新确认发布");
  }
  const [account] = await tx
    .select({ manualEnabled: channelAccountTable.manualEnabled, apiStatus: channelAccountTable.apiStatus })
    .from(channelAccountTable)
    .where(eq(channelAccountTable.id, accountId))
    .limit(1);
  if (!account) throw new DomainError("INVALID_TRANSITION", "复查未通过：发布账号未配置");
  if (publishMode === "api" ? account.apiStatus !== "admitted" : !account.manualEnabled) {
    throw new DomainError("INVALID_TRANSITION", "复查未通过：该账号现在不能用于这种发布方式");
  }
  const linked = await tx
    .select({ assetId: contentAssetTable.assetId })
    .from(contentAssetTable)
    .where(eq(contentAssetTable.versionId, versionId));
  const assetIds = linked.map((row) => row.assetId);
  if (assetIds.length === 0) return;
  const assets = await tx
    .select({ id: assetTable.id })
    .from(assetTable)
    .where(inArray(assetTable.id, assetIds));
  await assertAssetsUsable(
    tx,
    actor,
    assets.map((asset) => asset.id),
    new Date(),
  );
}

function extensionForMime(mimeType: string): string {
  switch (mimeType.toLowerCase()) {
    case "video/mp4":
      return ".mp4";
    case "video/quicktime":
      return ".mov";
    case "image/png":
      return ".png";
    case "image/webp":
      return ".webp";
    default:
      return ".jpg";
  }
}

/**
 * 通过本机 instaHub 插件驱动已连接的 USB 手机发送已获人工确认的锁定发布任务（带 requestId 幂等）。
 * 坚守 PRD 2.1 人工门禁：
 * 1. 调用者必须持有 publish:confirm 范围（Bot 令牌默认不含此范围）；
 * 2. 任务必须属于本人、处于待发布或待对账状态、目标审批已通过（approved），且锁定素材许可在当前时刻仍有效；
 * 3. dry_run_stay 推到手机停在发布确认页并转入“待对账”；publish 直接点击发送，仅当拿到可验证的真实 permalink 时才自动记为“成功”。
 */
export async function publishTaskOnPhone(
  db: Db,
  assetStore: AssetStore | null,
  actor: Actor,
  taskId: string,
  raw: unknown,
  publisher: PhonePublisher = defaultPhonePublisher,
): Promise<PhonePublishTaskResult> {
  requireScope(actor, "publish:confirm");
  const input = parseInput(publishTaskOnPhoneInput, raw);

  // 先核对归属与可读性（越权统一报 NOT_FOUND）
  const currentView = await getPublishTask(db, actor, taskId);

  const [existingAudit] = await db
    .select()
    .from(auditLogTable)
    .where(
      and(
        eq(auditLogTable.objectType, "publish_task"),
        eq(auditLogTable.objectId, taskId),
        eq(auditLogTable.action, "task.phone_publish"),
        eq(auditLogTable.requestId, input.requestId),
      ),
    )
    .limit(1);
  if (existingAudit) {
    const meta = (existingAudit.metadata ?? {}) as {
      phoneState?: "dry_run" | "published" | "submitted";
      instaHubTaskId?: string;
      permalink?: string | null;
      screenshotPath?: string | null;
      notice?: string | null;
    };
    return {
      ...currentView,
      notice: typeof meta.notice === "string" ? meta.notice : null,
      phoneState: meta.phoneState ?? "dry_run",
      instaHubTaskId: meta.instaHubTaskId ?? "replayed",
      permalink: meta.permalink ?? currentView.receipt?.postUrl ?? null,
      screenshotPath: meta.screenshotPath ?? null,
    };
  }

  if (currentView.approvalStatus !== "approved") {
    throw new DomainError("CONFLICT", "该发布目标尚未通过人工审批，请先审批通过后再推送手机发送");
  }
  if (
    currentView.status !== "pending_manual" &&
    currentView.status !== "pending" &&
    currentView.status !== "reconciling"
  ) {
    throw new DomainError(
      "INVALID_TRANSITION",
      "只有处于待发布或待对账状态的任务可以推送手机发送（已成功、暂停或已取消的任务不能重复发送）",
    );
  }

  const platformKey = currentView.account.platform.toLowerCase();
  if (!isPhonePublishablePlatform(platformKey)) {
    throw new DomainError(
      "VALIDATION",
      `instaHub 手机发帖目前支持 Instagram、X 与 YouTube，当前平台（${currentView.account.platform}）请按人工方式发布`,
    );
  }
  if (currentView.placement === "story" || currentView.storySemiAuto) {
    throw new DomainError(
      "VALIDATION",
      "Instagram Story 需在手机端手动添加链接贴纸（Link Sticker），请按页面上的 Story 半自动指引操作",
    );
  }

  const instaHubDir = await resolveConfiguredInstaHubDir(db);
  if (!instaHubDir) {
    throw new DomainError(
      "VALIDATION",
      "还没有配置 instaHub 目录：请先由管理员在“爆款库”页面底部保存 instaHub 的 pc 目录",
    );
  }

  // 发送前再次复查：确认期间至今素材授权没有过期、版本没有被篡改
  const lockedAssetRow = await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, actor, taskId);
    await assertResumable(tx, actor, task.versionId, task.publishMode, task.accountId);

    const linked = await tx
      .select({
        id: assetTable.id,
        kind: assetTable.kind,
        storageKey: assetTable.storageKey,
        mimeType: assetTable.mimeType,
        sortOrder: contentAssetTable.sortOrder,
      })
      .from(contentAssetTable)
      .innerJoin(assetTable, eq(assetTable.id, contentAssetTable.assetId))
      .where(eq(contentAssetTable.versionId, task.versionId))
      .orderBy(contentAssetTable.sortOrder);

    // 视频优先（适配 Reels / Shorts / X 视频帖），否则取第一张授权图片
    const videoAsset = linked.find((item) => item.kind === "video" || item.mimeType.startsWith("video/"));
    return videoAsset ?? linked[0] ?? null;
  });

  if (platformKey === "instagram" && !lockedAssetRow) {
    throw new DomainError("VALIDATION", "Instagram 发帖必须至少绑定一张已授权图片或一段短视频素材");
  }
  if (platformKey === "youtube" && !lockedAssetRow?.mimeType.startsWith("video/")) {
    throw new DomainError("VALIDATION", "YouTube / Shorts 发帖必须绑定一段已授权的短视频素材（MP4）");
  }

  let mediaPayload: PhonePublishMedia | null = null;
  if (lockedAssetRow) {
    if (!assetStore) {
      throw new DomainError("INTERNAL", "素材存储未初始化，无法读取锁定素材文件");
    }
    const opened = await assetStore.open(lockedAssetRow.storageKey);
    if (!opened || opened.size <= 0) {
      throw new DomainError("VALIDATION", "无法读取任务锁定的授权素材文件，请检查素材库文件是否存在");
    }
    const bytes = await opened.read({ start: 0, end: opened.size - 1 });
    mediaPayload = {
      bytes,
      mimeType: lockedAssetRow.mimeType,
      extension: extensionForMime(lockedAssetRow.mimeType),
    };
  }

  // 组装锁定文案：若任务绑定了专属 ?src= 智能推广短链且正文中尚未包含，自动附在正文末尾，确保归因闭环不断链
  const derivedUrl = currentView.promotion?.derivedUrl ?? null;
  let bodyText = currentView.version.body.trim();
  if (derivedUrl && !bodyText.includes(derivedUrl)) {
    bodyText = bodyText ? `${bodyText}\n\n${derivedUrl}` : derivedUrl;
  }
  if (platformKey === "youtube" && currentView.version.title.trim()) {
    const ytTitle = currentView.version.title.trim();
    if (!bodyText.startsWith(ytTitle)) {
      bodyText = `${ytTitle}\n\n${bodyText}`;
    }
  }

  const phoneResult = await withUsbPhoneLock(
    input.mode === "publish" ? `手机直发 ${currentView.code}` : `推送 ${currentView.code} 到手机确认页`,
    () =>
      publisher({
        instaHubDir,
        platform: platformKey,
        mode: input.mode,
        caption: bodyText,
        hashtags: currentView.version.hashtags,
        media: mediaPayload,
      }),
  );

  let notice: string | null = null;
  await db.transaction(async (tx) => {
    const task = await lockOwnedTask(tx, actor, taskId);
    const now = new Date();
    const fromStatus = task.status;

    let autoRecordedReceipt = false;
    let receiptFallbackWarning: string | null = null;

    if (input.mode === "publish" && phoneResult.state === "published" && phoneResult.permalink) {
      try {
        const normalizedUrl = normalizePostUrl(phoneResult.permalink);
        const account = await accountIdentity(tx, task.accountId);
        assertReceiptAccount(account.platform, account.handle, normalizedUrl);
        await tx.insert(receiptTable).values({
          taskId: task.id,
          accountId: task.accountId,
          postId: phoneResult.instaHubTaskId || null,
          postUrl: normalizedUrl,
          dedupKey: normalizedUrl,
          actualAt: now,
          operatorId: actor.userId,
          reason: "经 instaHub 手机直发并自动核验回填原帖链接",
        });
        autoRecordedReceipt = true;
      } catch (err) {
        if (isDomainError(err)) {
          receiptFallbackWarning = `手机端已完成发送（返回链接 ${phoneResult.permalink}），但自动登记回执未通过账号核验（${err.message}），已转入待对账供你核对确认。`;
        } else {
          throw err;
        }
      }
    }

    if (autoRecordedReceipt) {
      if (task.status === "pending_manual") {
        await applyTaskEvent(tx, {
          taskId,
          event: "start_manual",
          actor,
          reason: "启动 instaHub 真机发布",
        });
        await applyTaskEvent(tx, {
          taskId,
          event: "reconcile_published",
          evidence: { verifiedReceipt: true },
          actor,
          reason: `instaHub 手机直发成功：${phoneResult.permalink}`,
        });
      } else if (task.status === "pending") {
        await applyTaskEvent(tx, {
          taskId,
          event: "dispatch",
          evidence: { precheckPassed: true },
          actor,
          reason: "启动 instaHub 真机发布",
        });
        await applyTaskEvent(tx, {
          taskId,
          event: "api_succeeded",
          evidence: { verifiedReceipt: true },
          actor,
          reason: `instaHub 手机直发成功：${phoneResult.permalink}`,
        });
      } else if (task.status === "reconciling") {
        await applyTaskEvent(tx, {
          taskId,
          event: "reconcile_published",
          evidence: { verifiedReceipt: true },
          actor,
          reason: `instaHub 手机直发成功：${phoneResult.permalink}`,
        });
      }
      notice = `真机已完成发布，并自动登记了原帖回执（${phoneResult.permalink}）。`;
    } else {
      const reason =
        input.mode === "dry_run_stay"
          ? "已通过 instaHub 将锁定素材、文案与推广短链推送到手机发布确认页（--stay）"
          : (receiptFallbackWarning ??
            `instaHub 手机已点击发布（状态：${phoneResult.state}${phoneResult.detail ? `，${phoneResult.detail}` : ""}），待人工核对原帖链接`);

      if (task.status === "pending_manual") {
        await applyTaskEvent(tx, { taskId, event: "start_manual", actor, reason });
      } else if (task.status === "pending") {
        await applyTaskEvent(tx, {
          taskId,
          event: "dispatch",
          evidence: { precheckPassed: true },
          actor,
          reason: "启动 instaHub 手机推送",
        });
        await applyTaskEvent(tx, { taskId, event: "api_unknown", actor, reason });
      } else if (task.status === "reconciling") {
        await applyTaskEvent(tx, { taskId, event: "reconcile_unknown", actor, reason });
      }

      notice =
        receiptFallbackWarning ??
        (input.mode === "dry_run_stay"
          ? "已在手机上打开应用并自动填好素材、文案、标签与专属推广短链，停留在最终发布确认页。请在手机上核对后点击发布，再到本页登记原帖链接。"
          : "手机端已点击发布并提交上传（平台尚未同步公开原帖链接），请稍后到平台确认发布成功并在本页登记原帖链接。");
    }

    const finalState =
      phoneResult.state === "published" || phoneResult.state === "submitted" ? phoneResult.state : "dry_run";
    await writeAudit(tx, {
      actor,
      objectType: "publish_task",
      objectId: task.id,
      action: "task.phone_publish",
      fromStatus,
      toStatus: autoRecordedReceipt ? "succeeded" : "reconciling",
      requestId: input.requestId,
      reason: phoneResult.detail,
      metadata: {
        mode: input.mode,
        phoneState: finalState,
        instaHubTaskId: phoneResult.instaHubTaskId,
        permalink: phoneResult.permalink,
        screenshotPath: phoneResult.screenshotPath,
        notice,
      },
    });
  });

  const finalState =
    phoneResult.state === "published" || phoneResult.state === "submitted" ? phoneResult.state : "dry_run";
  return {
    ...(await getPublishTask(db, actor, taskId)),
    notice,
    phoneState: finalState,
    instaHubTaskId: phoneResult.instaHubTaskId,
    permalink: phoneResult.permalink,
    screenshotPath: phoneResult.screenshotPath,
  };
}
