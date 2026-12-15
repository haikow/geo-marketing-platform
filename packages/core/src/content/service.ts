// 内容：人工稿保存、本人列表与状态计数、详情。所有入口共用这里的规则。
import { randomUUID } from "node:crypto";
import {
  assetTable,
  confirmationTable,
  contentAssetTable,
  contentTable,
  contentVersionTable,
  type Db,
  publishTaskTable,
  receiptTable,
  type Tx,
  topicCandidateTable,
} from "@geo-platform/db";
import {
  businessDayRange,
  type ContentAdviceOutput,
  type ContentDisplayStatus,
  type ContentFormat,
  type ContentHint,
  type ContentTab,
  DomainError,
  formatCode,
  listContentsQuery,
  type PublishMode,
  type SaveDraftInput,
  type SourceType,
  saveDraftInput,
  type TaskStatus,
  type VersionStatus,
  type VideoScript,
} from "@geo-platform/shared";
import { and, asc, desc, eq, inArray, lt, ne, type SQLWrapper, sql } from "drizzle-orm";
import type { Actor } from "../actor.ts";
import { requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { getEffectiveCatalog } from "../catalog.ts";
import { pauseUnpublishedTasksForVersion } from "../tasks.ts";
import { isUniqueViolation, parseInput } from "../validate.ts";
import { refreshContentDisplay } from "./display.ts";

export interface ContentAssetView {
  id: string;
  kind?: string;
  url: string;
  mimeType: string;
  licenseSource: string;
  licenseType: "long_term" | "dated";
  licenseValidUntil: Date | null;
}

export interface ContentVersionView {
  id: string;
  versionNo: number;
  status: VersionStatus;
  sourceType: SourceType;
  /** 草稿保存时必须原样带回的并发计数 */
  revision: number;
  topic: string;
  title: string;
  body: string;
  hashtags: string[];
  factRefs: { fact: string; usedAs: string }[];
  toVerify: string[];
  contentFormat: ContentFormat;
  videoScript: VideoScript | null;
  aiAdvice: (ContentAdviceOutput & { model: string; analyzedAt: string }) | null;
  assets: ContentAssetView[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContentVersionBrief {
  id: string;
  versionNo: number;
  status: VersionStatus;
  title: string;
  topic: string;
  createdBy: string;
  createdAt: Date;
}

export interface ContentListItem {
  id: string;
  code: string;
  sourceType: SourceType;
  displayStatus: ContentDisplayStatus;
  displayHint: ContentHint | null;
  title: string;
  topic: string;
  excerpt: string;
  versionNo: number;
  versionStatus: VersionStatus;
  coverUrl: string | null;
  scheduledAt: Date | null;
  postUrl: string | null;
  publishedAt: Date | null;
  updatedAt: Date;
  /**
   * 这一行代表稿件的那条任务：按“待发布 / 已发布 / 发布异常”筛选时是命中该卡的那条，
   * 其余时候优先还没了结的。页面上按状态卡筛选时，“状态 / 时间 / 操作”三栏按它显示；没有时为空。
   */
  task: ContentListTask | null;
}

export interface ContentListTask {
  id: string;
  code: string;
  status: TaskStatus;
  publishMode: PublishMode;
  /** 任务锁定的版本号和标题。稿件后来又改出新版本时，行上仍显示发出去的那一版。 */
  versionNo: number;
  title: string;
  /** 立即办理的任务没有计划时间，用建立时间代替，页面上“时间”一栏总有值 */
  scheduledAt: Date;
  postUrl: string | null;
}

export interface ContentDetail {
  id: string;
  code: string;
  sourceType: SourceType;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
  displayStatus: ContentDisplayStatus;
  displayHint: ContentHint | null;
  hasPublishedHistory: boolean;
  currentVersion: ContentVersionView | null;
  versions: ContentVersionBrief[];
  topicCandidate: { id: string; topic: string; reason: string } | null;
  /** 按想法生成的稿件所依据的创作想法；最近一次采用的想法。不是按想法生成的为空。 */
  creativeIdea: string | null;
}

export interface ContentCounters {
  total: number;
  pendingConfirmation: number;
  pendingPublish: number;
  published: number;
  abnormal: number;
}

export interface ContentListResult {
  items: ContentListItem[];
  counters: ContentCounters;
  nextCursor: number | null;
}

const contentCode = "CT";
const taskCode = "PUB";

function excerptOf(title: string, body: string): string {
  const source = (title || body).replace(/\s+/g, " ").trim();
  return source.length > 80 ? `${source.slice(0, 80)}…` : source;
}

async function findContentByRequest(tx: Tx, ownerId: string, requestId: string): Promise<string | null> {
  const [existing] = await tx
    .select({ id: contentTable.id })
    .from(contentTable)
    .where(and(eq(contentTable.ownerId, ownerId), eq(contentTable.clientRequestId, requestId)));
  return existing?.id ?? null;
}

/** 素材必须是本人上传或素材库的、在用且许可有效的图片。 */
export async function assertAssetsUsable(tx: Tx, actor: Actor, assetIds: string[], now: Date): Promise<void> {
  if (assetIds.length === 0) return;
  const assets = await tx
    .select({
      id: assetTable.id,
      ownerId: assetTable.ownerId,
      status: assetTable.status,
      licenseType: assetTable.licenseType,
      licenseValidUntil: assetTable.licenseValidUntil,
    })
    .from(assetTable)
    .where(inArray(assetTable.id, assetIds));
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  for (const id of assetIds) {
    const asset = byId.get(id);
    if (!asset) throw new DomainError("VALIDATION", "所选图片不存在");
    // 素材库预置素材 ownerId 为空，所有人可用；上传素材只有上传者本人可用。
    if (asset.ownerId !== null && asset.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "所选图片不存在或无权使用");
    }
    if (asset.status !== "active") throw new DomainError("LICENSE_INVALID", "所选图片已停用");
    if (asset.licenseType === "dated" && (!asset.licenseValidUntil || asset.licenseValidUntil <= now)) {
      throw new DomainError("LICENSE_INVALID", "所选图片的许可已过期，请更换图片");
    }
  }
}

export async function loadVersionAssets(tx: Tx, versionId: string): Promise<ContentAssetView[]> {
  return tx
    .select({
      id: assetTable.id,
      kind: assetTable.kind,
      url: assetTable.url,
      mimeType: assetTable.mimeType,
      licenseSource: assetTable.licenseSource,
      licenseType: assetTable.licenseType,
      licenseValidUntil: assetTable.licenseValidUntil,
    })
    .from(contentAssetTable)
    .innerJoin(assetTable, eq(assetTable.id, contentAssetTable.assetId))
    .where(eq(contentAssetTable.versionId, versionId))
    .orderBy(asc(contentAssetTable.sortOrder));
}

async function replaceAssets(tx: Tx, versionId: string, assetIds: string[]): Promise<void> {
  await tx.delete(contentAssetTable).where(eq(contentAssetTable.versionId, versionId));
  if (assetIds.length > 0) {
    await tx
      .insert(contentAssetTable)
      .values(assetIds.map((assetId, index) => ({ versionId, assetId, sortOrder: index })));
  }
}

/** 保存稿件。省略 contentId 表示新建；已确认或待确认的版本不能原地修改，会新建版本。 */
export async function saveDraft(db: Db, actor: Actor, raw: unknown): Promise<ContentDetail> {
  requireScope(actor, "content:write");
  const input = parseInput(saveDraftInput, raw);

  if (!input.contentId) {
    const contentId = await createDraft(db, actor, input);
    return getContentDetail(db, actor, contentId);
  }

  // 空值守卫的结果不会带进下面的回调，先固定成局部变量。
  const targetId: string = input.contentId;
  await db.transaction(async (tx) => {
    const [content] = await tx.select().from(contentTable).where(eq(contentTable.id, targetId)).for("update");
    if (!content?.currentVersionId || content.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
    }
    const currentVersionId: string = content.currentVersionId;
    if (!input.baseVersionId) {
      throw new DomainError("VALIDATION", "保存已有稿件时必须指明基于哪个版本");
    }
    const [current] = await tx
      .select()
      .from(contentVersionTable)
      .where(eq(contentVersionTable.id, currentVersionId));
    if (!current || current.id !== input.baseVersionId) {
      throw new DomainError("CONFLICT", "稿件已有更新的版本，请刷新后基于当前版本保存");
    }

    const now = new Date();
    await assertAssetsUsable(tx, actor, input.assetIds, now);
    const nextVideoScript = input.videoScript === undefined ? current.videoScript : input.videoScript;
    const nextContentFormat: ContentFormat =
      input.contentFormat ?? (nextVideoScript ? "short_video" : current.contentFormat);
    const fields = {
      topic: input.topic,
      title: input.title,
      body: input.body,
      // 不传 hashtags 表示保持原有标签。
      ...(input.hashtags ? { hashtags: input.hashtags } : { hashtags: current.hashtags }),
      contentFormat: nextContentFormat,
      videoScript: nextVideoScript,
    };

    if (current.status === "draft") {
      // 草稿可以原地修改，用并发计数防止两处同时保存时后写覆盖先写。
      if (input.baseRevision === null) {
        throw new DomainError("VALIDATION", "保存草稿时必须带回读取时的版本计数");
      }
      const updated = await tx
        .update(contentVersionTable)
        .set({ ...fields, revision: current.revision + 1 })
        .where(
          and(eq(contentVersionTable.id, current.id), eq(contentVersionTable.revision, input.baseRevision)),
        )
        .returning({ id: contentVersionTable.id });
      if (updated.length === 0) {
        throw new DomainError("CONFLICT", "草稿刚被另一处修改，请刷新后重试");
      }
      await replaceAssets(tx, current.id, input.assetIds);
      await tx.update(contentTable).set({ updatedAt: now }).where(eq(contentTable.id, content.id));
      await writeAudit(tx, {
        actor,
        objectType: "content_version",
        objectId: current.id,
        action: "version.save",
        toStatus: "draft",
      });
    } else {
      // 已确认或待确认的版本保持不动：新建版本成为当前版本，旧版本转为已替代。
      const nextStatus: VersionStatus = content.sourceType === "ai" ? "pending_confirmation" : "draft";
      await tx
        .update(contentVersionTable)
        .set({ status: "superseded" })
        .where(eq(contentVersionTable.id, current.id));
      const [created] = await tx
        .insert(contentVersionTable)
        .values({
          id: randomUUID(),
          contentId: content.id,
          versionNo: current.versionNo + 1,
          status: nextStatus,
          sourceType: content.sourceType,
          factRefs: current.factRefs,
          toVerify: current.toVerify,
          createdBy: actor.userId,
          ...fields,
        })
        .returning({ id: contentVersionTable.id });
      if (!created) throw new DomainError("INTERNAL", "新版本写入失败");
      await replaceAssets(tx, created.id, input.assetIds);
      await tx
        .update(contentTable)
        .set({ currentVersionId: created.id, updatedAt: now })
        .where(eq(contentTable.id, content.id));
      await writeAudit(tx, {
        actor,
        objectType: "content_version",
        objectId: created.id,
        action: "version.create",
        fromStatus: current.status,
        toStatus: nextStatus,
        metadata: { supersedes: current.id },
      });
      // 内容变了，旧确认失效：暂停旧版本尚未开始的发布任务。
      await pauseUnpublishedTasksForVersion(tx, current.id, actor, "稿件内容已修改，旧确认失效");
    }

    await refreshContentDisplay(tx, content.id);
  });

  return getContentDetail(db, actor, targetId);
}

/**
 * 新建稿件。员工在页面上写的是人工稿；经 bot 令牌写入的按 AI 稿处理——
 * 直接进入“待确认”，由员工确认后才能发布（PRD 4.4），与平台自己生成的内容同一道闸门。
 */
async function createDraft(db: Db, actor: Actor, input: SaveDraftInput): Promise<string> {
  const contentId = randomUUID();
  const versionId = randomUUID();
  let resolvedId: string | null = null;
  const sourceType: SourceType = actor.tokenId ? "ai" : "manual";
  const status: VersionStatus = sourceType === "ai" ? "pending_confirmation" : "draft";

  try {
    await db.transaction(async (tx) => {
      // 同一请求重复提交只建一篇。
      if (input.requestId) {
        const existingId = await findContentByRequest(tx, actor.userId, input.requestId);
        if (existingId) {
          resolvedId = existingId;
          return;
        }
      }
      const catalog = await getEffectiveCatalog(tx);
      await assertAssetsUsable(tx, actor, input.assetIds, new Date());
      await tx.insert(contentTable).values({
        id: contentId,
        projectId: "AIGUTTA",
        brandId: catalog.brand.id,
        productId: catalog.product.id,
        ownerId: actor.userId,
        createdBy: actor.userId,
        sourceType,
        currentVersionId: versionId,
        clientRequestId: input.requestId ?? null,
      });
      await tx.insert(contentVersionTable).values({
        id: versionId,
        contentId,
        versionNo: 1,
        status,
        sourceType,
        createdBy: actor.userId,
        topic: input.topic,
        title: input.title,
        body: input.body,
        hashtags: input.hashtags ?? [],
        contentFormat: input.contentFormat ?? (input.videoScript ? "short_video" : "image_post"),
        videoScript: input.videoScript ?? null,
      });
      await replaceAssets(tx, versionId, input.assetIds);
      await refreshContentDisplay(tx, contentId);
      await writeAudit(tx, { actor, objectType: "content", objectId: contentId, action: "content.create" });
      resolvedId = contentId;
    });
  } catch (error) {
    // 并发重复提交由唯一索引兜底：回查已建的那一篇。
    if (isUniqueViolation(error) && input.requestId) {
      const requestId: string = input.requestId;
      const existingId = await db.transaction((tx) => findContentByRequest(tx, actor.userId, requestId));
      if (existingId) return existingId;
    }
    throw error;
  }
  if (!resolvedId) throw new DomainError("INTERNAL", "稿件创建失败");
  return resolvedId;
}

/** 状态卡对应的筛选条件。计数口径与 countContents 保持一致。 */
function tabCondition(tab: ContentTab) {
  switch (tab) {
    case "pending_confirmation":
      return sql`exists (select 1 from ${contentVersionTable} v
                         where v.id = ${contentTable.currentVersionId}
                           and v.status = 'pending_confirmation')`;
    case "pending_publish":
      return sql`exists (select 1 from ${publishTaskTable} t
                         where t.content_id = ${contentTable.id}
                           and t.status in ('pending', 'pending_manual'))`;
    case "published":
      return sql`exists (select 1 from ${publishTaskTable} t
                         join ${receiptTable} r on r.task_id = t.id and r.status = 'valid'
                         where t.content_id = ${contentTable.id} and t.status = 'succeeded')`;
    case "abnormal":
      return sql`exists (select 1 from ${publishTaskTable} t
                         where t.content_id = ${contentTable.id}
                           and t.status in ('failed', 'paused', 'reconciling'))`;
  }
}

/** 首页状态计数（PRD 4.5）。全部按负责人过滤；各项不能相加当作内容总数。 */
export async function countContents(db: Db, ownerId: string): Promise<ContentCounters> {
  const result = await db.execute(sql`
    select
      (select count(*)::int from ${contentTable} c where c.owner_id = ${ownerId}) as total,
      (select count(*)::int
         from ${contentTable} c join ${contentVersionTable} v on v.id = c.current_version_id
        where c.owner_id = ${ownerId} and v.status = 'pending_confirmation') as pending_confirmation,
      (select count(*)::int
         from ${publishTaskTable} t join ${contentTable} c on c.id = t.content_id
        where c.owner_id = ${ownerId} and t.status in ('pending', 'pending_manual')) as pending_publish,
      (select count(*)::int
         from ${publishTaskTable} t
         join ${contentTable} c on c.id = t.content_id
         join ${receiptTable} r on r.task_id = t.id and r.status = 'valid'
        where c.owner_id = ${ownerId} and t.status = 'succeeded') as published,
      (select count(*)::int
         from ${publishTaskTable} t join ${contentTable} c on c.id = t.content_id
        where c.owner_id = ${ownerId} and t.status in ('failed', 'paused', 'reconciling')) as abnormal
  `);
  const row = result.rows[0] as
    | {
        total: number;
        pending_confirmation: number;
        pending_publish: number;
        published: number;
        abnormal: number;
      }
    | undefined;
  if (!row) throw new DomainError("INTERNAL", "状态计数查询失败");
  return {
    total: Number(row.total),
    pendingConfirmation: Number(row.pending_confirmation),
    pendingPublish: Number(row.pending_publish),
    published: Number(row.published),
    abnormal: Number(row.abnormal),
  };
}

/** 某一列落在 [start, end) 内；两端都可以省略。 */
function between(column: SQLWrapper, range: { start: Date | null; end: Date | null }) {
  const condition = and(
    range.start ? sql`${column} >= ${range.start}` : undefined,
    range.end ? sql`${column} < ${range.end}` : undefined,
  );
  return condition ?? sql`true`;
}

/** 还没了结的任务优先代表稿件；同一优先级里取最近建立的那条。 */
const TASK_PRIORITY: Record<TaskStatus, number> = {
  reconciling: 0,
  executing: 1,
  pending_manual: 2,
  pending: 3,
  paused: 4,
  failed: 5,
  succeeded: 6,
  cancelled: 7,
  superseded: 9,
};

/** 该任务是否命中这张状态卡；不带状态卡（或按“待确认”筛选）时，除了已取消的都算。 */
function taskHitsTab(status: TaskStatus, tab: ContentTab | undefined, hasReceipt: boolean): boolean {
  switch (tab) {
    case "pending_publish":
      return status === "pending" || status === "pending_manual";
    case "published":
      return status === "succeeded" && hasReceipt;
    case "abnormal":
      return status === "failed" || status === "paused" || status === "reconciling";
    default:
      return status !== "cancelled";
  }
}

/**
 * 本人的内容列表。只返回负责人本人的数据，越权 ID 一律查不到。
 * 一行是一篇稿件；它代表哪条任务由 tab 决定：按状态卡筛选时取命中该卡的那条，其余时候优先还没了结的。
 */
export async function listContents(db: Db, actor: Actor, raw: unknown): Promise<ContentListResult> {
  requireScope(actor, "content:read");
  const input = parseInput(listContentsQuery, raw);
  const pattern = input.q ? `%${input.q.replace(/[%_\\]/g, "\\$&")}%` : null;
  // 日期不合法、或起始晚于结束：没有记录能命中，按空结果处理而不是报错。
  const from = input.from ? businessDayRange(input.from) : null;
  const to = input.to ? businessDayRange(input.to) : null;
  const range = { start: from?.start ?? null, end: to?.end ?? null };
  const invalidRange =
    (input.from !== undefined && !from) ||
    (input.to !== undefined && !to) ||
    (from !== null && to !== null && from.start > to.end);

  const where = and(
    eq(contentTable.ownerId, actor.userId),
    input.tab ? tabCondition(input.tab) : undefined,
    input.display ? eq(contentTable.displayStatus, input.display) : undefined,
    input.source ? eq(contentTable.sourceType, input.source) : undefined,
    input.cursor ? lt(contentTable.serial, input.cursor) : undefined,
    pattern
      ? sql`(exists (select 1 from ${contentVersionTable} v
                      where v.id = ${contentTable.currentVersionId}
                        and (v.title ilike ${pattern} or v.body ilike ${pattern}))
             or 'CT-' || (${contentTable.serial} + 1000)::text ilike ${pattern}
             or exists (select 1 from ${publishTaskTable} t
                          where t.content_id = ${contentTable.id}
                            and 'PUB-' || (t.serial + 1000)::text ilike ${pattern}))`
      : undefined,
    invalidRange
      ? sql`false`
      : range.start || range.end
        ? // “时间”一栏：有任务的按计划时间，没有任务的按稿件更新时间。
          sql`(exists (select 1 from ${publishTaskTable} t
                         where t.content_id = ${contentTable.id}
                           and ${between(sql`t.scheduled_at`, range)})
                or ${between(contentTable.updatedAt, range)})`
        : undefined,
  );

  const rows = await db
    .select({
      id: contentTable.id,
      serial: contentTable.serial,
      sourceType: contentTable.sourceType,
      displayStatus: contentTable.displayStatus,
      displayHint: contentTable.displayHint,
      updatedAt: contentTable.updatedAt,
      currentVersionId: contentTable.currentVersionId,
      versionNo: contentVersionTable.versionNo,
      versionStatus: contentVersionTable.status,
      title: contentVersionTable.title,
      topic: contentVersionTable.topic,
      body: contentVersionTable.body,
    })
    .from(contentTable)
    .leftJoin(contentVersionTable, eq(contentVersionTable.id, contentTable.currentVersionId))
    .where(where)
    .orderBy(desc(contentTable.serial))
    .limit(input.limit + 1);

  const page = rows.slice(0, input.limit);
  const nextCursor = rows.length > input.limit ? (page.at(-1)?.serial ?? null) : null;
  const contentIds = page.map((row) => row.id);
  const versionIds = [
    ...new Set(page.map((row) => row.currentVersionId).filter((id): id is string => id !== null)),
  ];
  const noRows = Promise.resolve([]);

  const [covers, schedules, posts, counters, taskRows] = await Promise.all([
    contentIds.length === 0
      ? noRows
      : db
          .select({
            versionId: contentAssetTable.versionId,
            url: assetTable.url,
            sortOrder: contentAssetTable.sortOrder,
          })
          .from(contentAssetTable)
          .innerJoin(assetTable, eq(assetTable.id, contentAssetTable.assetId))
          .where(inArray(contentAssetTable.versionId, versionIds))
          .orderBy(asc(contentAssetTable.sortOrder)),
    contentIds.length === 0
      ? noRows
      : db
          .select({
            contentId: publishTaskTable.contentId,
            scheduledAt: publishTaskTable.scheduledAt,
          })
          .from(publishTaskTable)
          .where(
            and(
              inArray(publishTaskTable.contentId, contentIds),
              inArray(publishTaskTable.status, ["pending", "pending_manual"]),
            ),
          ),
    contentIds.length === 0
      ? noRows
      : db
          .select({
            taskId: publishTaskTable.id,
            contentId: publishTaskTable.contentId,
            postUrl: receiptTable.postUrl,
            actualAt: receiptTable.actualAt,
          })
          .from(receiptTable)
          .innerJoin(publishTaskTable, eq(publishTaskTable.id, receiptTable.taskId))
          .where(
            and(
              inArray(publishTaskTable.contentId, contentIds),
              eq(publishTaskTable.status, "succeeded"),
              eq(receiptTable.status, "valid"),
            ),
          )
          .orderBy(desc(receiptTable.actualAt)),
    countContents(db, actor.userId),
    contentIds.length === 0
      ? noRows
      : db
          .select({
            id: publishTaskTable.id,
            serial: publishTaskTable.serial,
            contentId: publishTaskTable.contentId,
            status: publishTaskTable.status,
            publishMode: publishTaskTable.publishMode,
            scheduledAt: publishTaskTable.scheduledAt,
            createdAt: publishTaskTable.createdAt,
            versionNo: contentVersionTable.versionNo,
            versionTitle: contentVersionTable.title,
          })
          .from(publishTaskTable)
          .innerJoin(contentVersionTable, eq(contentVersionTable.id, publishTaskTable.versionId))
          .where(
            and(inArray(publishTaskTable.contentId, contentIds), ne(publishTaskTable.status, "superseded")),
          ),
  ]);

  const coverByVersion = new Map(versionIds.map((id) => [id, null as string | null]));
  for (const cover of covers) {
    if (!coverByVersion.has(cover.versionId)) coverByVersion.set(cover.versionId, cover.url);
  }
  const scheduleByContent = new Map<string, Date | null>();
  for (const task of schedules) scheduleByContent.set(task.contentId, task.scheduledAt);
  const postByContent = new Map<string, { postUrl: string; publishedAt: Date }>();
  for (const post of posts) {
    if (!postByContent.has(post.contentId)) {
      postByContent.set(post.contentId, { postUrl: post.postUrl, publishedAt: post.actualAt });
    }
  }
  const receiptUrlByTask = new Map(posts.map((post) => [post.taskId, post.postUrl]));
  const tasksByContent = new Map<string, typeof taskRows>();
  for (const row of taskRows) {
    const list = tasksByContent.get(row.contentId) ?? [];
    list.push(row);
    tasksByContent.set(row.contentId, list);
  }

  const representativeTask = (contentId: string): ContentListTask | null => {
    const candidates = (tasksByContent.get(contentId) ?? [])
      .map((row) => ({ row, hasReceipt: receiptUrlByTask.has(row.id) }))
      .filter((candidate) => taskHitsTab(candidate.row.status, input.tab, candidate.hasReceipt))
      .sort(
        (a, b) =>
          TASK_PRIORITY[a.row.status] - TASK_PRIORITY[b.row.status] ||
          b.row.createdAt.getTime() - a.row.createdAt.getTime(),
      );
    const task = candidates[0]?.row;
    if (!task) return null;
    return {
      id: task.id,
      code: formatCode(taskCode, task.serial),
      status: task.status,
      publishMode: task.publishMode,
      versionNo: task.versionNo,
      title: task.versionTitle,
      scheduledAt: task.scheduledAt ?? task.createdAt,
      postUrl: receiptUrlByTask.get(task.id) ?? null,
    };
  };

  const items: ContentListItem[] = page.map((row) => {
    const post = postByContent.get(row.id);
    return {
      id: row.id,
      code: formatCode(contentCode, row.serial),
      sourceType: row.sourceType,
      displayStatus: row.displayStatus,
      displayHint: row.displayHint as ContentHint | null,
      title: row.title ?? "",
      topic: row.topic ?? "",
      excerpt: excerptOf(row.title ?? "", row.body ?? ""),
      versionNo: row.versionNo ?? 0,
      versionStatus: row.versionStatus ?? "draft",
      coverUrl: row.currentVersionId ? (coverByVersion.get(row.currentVersionId) ?? null) : null,
      scheduledAt: scheduleByContent.get(row.id) ?? null,
      postUrl: post?.postUrl ?? null,
      publishedAt: post?.publishedAt ?? null,
      updatedAt: row.updatedAt,
      task: representativeTask(row.id),
    };
  });

  return { items, counters, nextCursor };
}

/** 稿件详情：当前版本全文、版本简表与选题来源。 */
export async function getContentDetail(db: Db, actor: Actor, contentId: string): Promise<ContentDetail> {
  requireScope(actor, "content:read");
  const [content] = await db.select().from(contentTable).where(eq(contentTable.id, contentId));
  // 不属于本人的稿件与不存在的稿件返回相同结果，不泄露是否存在。
  if (!content || content.ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
  }

  const [current, versions, candidate, history] = await Promise.all([
    content.currentVersionId
      ? db
          .select()
          .from(contentVersionTable)
          .where(eq(contentVersionTable.id, content.currentVersionId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({
        id: contentVersionTable.id,
        versionNo: contentVersionTable.versionNo,
        status: contentVersionTable.status,
        title: contentVersionTable.title,
        topic: contentVersionTable.topic,
        createdBy: contentVersionTable.createdBy,
        createdAt: contentVersionTable.createdAt,
      })
      .from(contentVersionTable)
      .where(eq(contentVersionTable.contentId, contentId))
      .orderBy(desc(contentVersionTable.versionNo)),
    content.topicCandidateId
      ? db
          .select({
            id: topicCandidateTable.id,
            topic: topicCandidateTable.topic,
            reason: topicCandidateTable.reason,
          })
          .from(topicCandidateTable)
          .where(eq(topicCandidateTable.id, content.topicCandidateId))
          .limit(1)
      : Promise.resolve([]),
    // 历史版本是否有真实、仍有效的成功回执
    db
      .select({ id: publishTaskTable.id })
      .from(publishTaskTable)
      .innerJoin(
        receiptTable,
        and(eq(receiptTable.taskId, publishTaskTable.id), eq(receiptTable.status, "valid")),
      )
      .where(and(eq(publishTaskTable.contentId, contentId), eq(publishTaskTable.status, "succeeded")))
      .limit(1),
  ]);

  const currentRow = current[0];
  const assets = currentRow ? await db.transaction((tx) => loadVersionAssets(tx, currentRow.id)) : [];

  return {
    id: content.id,
    code: formatCode(contentCode, content.serial),
    sourceType: content.sourceType,
    ownerId: content.ownerId,
    createdAt: content.createdAt,
    updatedAt: content.updatedAt,
    displayStatus: content.displayStatus,
    displayHint: content.displayHint,
    hasPublishedHistory: history.length > 0,
    currentVersion: currentRow
      ? {
          id: currentRow.id,
          versionNo: currentRow.versionNo,
          status: currentRow.status,
          sourceType: currentRow.sourceType,
          revision: currentRow.revision,
          topic: currentRow.topic,
          title: currentRow.title,
          body: currentRow.body,
          hashtags: currentRow.hashtags,
          factRefs: currentRow.factRefs,
          toVerify: currentRow.toVerify,
          contentFormat: currentRow.contentFormat,
          videoScript: currentRow.videoScript ?? null,
          aiAdvice: currentRow.aiAdvice ?? null,
          assets,
          createdBy: currentRow.createdBy,
          createdAt: currentRow.createdAt,
          updatedAt: currentRow.updatedAt,
        }
      : null,
    versions,
    topicCandidate: candidate[0] ?? null,
    creativeIdea: content.creativeIdea,
  };
}

export interface VersionSnapshot {
  id: string;
  versionNo: number;
  status: VersionStatus;
  topic: string;
  title: string;
  body: string;
  hashtags: string[];
  assets: ContentAssetView[];
  createdAt: Date;
  /** 最近一次确认发布的时间和结论；没确认过的版本为空 */
  confirmation: { at: Date; result: string } | null;
}

/**
 * 稿件快照（交互原型 03.03 历史回查）：回查某个版本当时的图文与确认记录。
 * 已确认的版本是锁定的，所以版本自身的内容就是当时确认的内容。
 */
export async function getVersionSnapshot(
  db: Db,
  actor: Actor,
  contentId: string,
  versionId: string,
): Promise<VersionSnapshot> {
  requireScope(actor, "content:read");
  const [content] = await db.select().from(contentTable).where(eq(contentTable.id, contentId));
  // 不属于本人的稿件与不存在的稿件返回相同结果，不泄露是否存在。
  if (!content || content.ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");
  }
  const [version] = await db
    .select()
    .from(contentVersionTable)
    .where(and(eq(contentVersionTable.id, versionId), eq(contentVersionTable.contentId, contentId)))
    .limit(1);
  if (!version) throw new DomainError("NOT_FOUND", "稿件不存在或无权访问");

  const [confirmation, assets] = await Promise.all([
    db
      .select({ at: confirmationTable.createdAt, result: confirmationTable.result })
      .from(confirmationTable)
      .where(eq(confirmationTable.versionId, versionId))
      .orderBy(desc(confirmationTable.createdAt))
      .limit(1),
    db.transaction((tx) => loadVersionAssets(tx, versionId)),
  ]);
  return {
    id: version.id,
    versionNo: version.versionNo,
    status: version.status,
    topic: version.topic,
    title: version.title,
    body: version.body,
    hashtags: version.hashtags,
    assets,
    createdAt: version.createdAt,
    confirmation: confirmation[0] ?? null,
  };
}
