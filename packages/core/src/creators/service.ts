// 达人库与建联（PRD GEO-AIG-007 KOL 外联的延伸）。
// 达人主档全公司共享，人人可看；联系方式和建联记录属于负责人：谁先认领谁负责，
// 别人不能改，也看不到联系方式和建联经过（PRD 4.4“本人业务记录读取、编辑及确认”）。
// 系统只记录员工实际做过的事：不自动获取联系方式、不代发消息；对方拒绝后不再跟进。

import {
  authUser,
  creatorEventTable,
  creatorTable,
  type Db,
  type Tx,
  viralMediaTable,
  viralPostTable,
} from "@geo-platform/db";
import {
  addCreatorInput,
  businessDayRange,
  businessDayWindow,
  type CreatorEventKind,
  type CreatorStatus,
  creatorStatuses,
  DomainError,
  type ListCreatorsQuery,
  listCreatorsQuery,
  logCreatorEventInput,
  type UpdateCreatorInput,
  updateCreatorInput,
  type ViralPlatform,
} from "@geo-platform/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type Actor, canManageAs, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { isUniqueViolation, parseInput, recordId } from "../validate.ts";
import { comparePosts, postViewsOf, type ViralPostView, viralMediaUrl } from "../viral/service.ts";

type CreatorRow = typeof creatorTable.$inferSelect;
type EventRow = typeof creatorEventTable.$inferSelect;

/** 登记邀约之后才可以登记跟进的状态。 */
const CONTACTED_STATUSES: readonly CreatorStatus[] = ["contacted", "replied", "collaborating"];

export interface CreatorView {
  id: string;
  platform: ViralPlatform;
  username: string;
  displayName: string;
  profileUrl: string | null;
  externalId: string | null;
  followers: number | null;
  bio: string;
  tags: string[];
  /** 联系方式只由员工手工登记；只有负责人和管理员看得到，其余人为 null */
  contact: string | null;
  status: CreatorStatus;
  /** 负责人；还没人认领时为 null */
  ownerId: string | null;
  ownerName: string | null;
  /** 当前身份能不能改资料、登记建联 */
  canManage: boolean;
  /** 下次跟进的日子（上海自然日） */
  nextFollowUpDate: string | null;
  lastContactAt: Date | null;
  note: string;
  /** instahub 由爆款作者沉淀；manual 手工登记 */
  source: string;
  createdAt: Date;
  updatedAt: Date;
  /** 名下的爆款帖子和其中上了榜的条数，按帖子实时汇总 */
  postCount: number;
  hotCount: number;
  /** 上过的最好名次和最高互动总分 */
  bestRank: number | null;
  bestScore: number | null;
  /** 名下最好那条帖子的封面，列表里当头像用 */
  coverUrl: string | null;
}

export interface CreatorPostView {
  id: string;
  postType: string;
  permalink: string | null;
  caption: string;
  publishedAt: Date | null;
  hotRank: number | null;
  likeCount: number | null;
  playCount: number | null;
  hasVideo: boolean;
  coverUrl: string | null;
}

export interface CreatorEventView {
  id: string;
  kind: CreatorEventKind;
  text: string;
  happenedAt: Date;
  fromStatus: string | null;
  toStatus: string | null;
  createdBy: string;
  createdByName: string | null;
  createdAt: Date;
}

export interface CreatorDetailView extends CreatorView {
  posts: CreatorPostView[];
  /** 建联时间线，新的在前；不是负责人和管理员时为空 */
  events: CreatorEventView[];
}

export interface CreatorList {
  items: CreatorView[];
  total: number;
  nextCursor: number | null;
  /** 各状态的达人数，不随状态筛选变化 */
  counts: Record<CreatorStatus | "all", number>;
  /** 我负责的、今天该跟进的达人 */
  dueToday: CreatorView[];
}

interface CreatorQueryRow {
  creator: CreatorRow;
  ownerName: string | null;
  postCount: number;
  hotCount: number;
  bestRank: number | null;
  bestScore: number | null;
}

/** 名下的爆款数：最近一份榜单或下载清单上的帖子（带名次，或只有互动总分）。 */
const hotCountSql =
  sql<number>`count(*) filter (where ${viralPostTable.hotRank} is not null or ${viralPostTable.score} is not null)`.mapWith(
    Number,
  );

/** 达人加上名下帖子的汇总。排序：爆款多的在前，其中名次靠前的在前。 */
async function queryCreators(
  tx: Tx,
  where: SQL | undefined,
  limit: number,
  offset: number,
): Promise<CreatorQueryRow[]> {
  return tx
    .select({
      creator: getTableColumns(creatorTable),
      ownerName: authUser.name,
      postCount: sql<number>`count(${viralPostTable.id})`.mapWith(Number),
      hotCount: hotCountSql,
      bestRank: sql<number | null>`min(${viralPostTable.hotRank})`,
      bestScore: sql<number | null>`max(${viralPostTable.score})`,
    })
    .from(creatorTable)
    .leftJoin(viralPostTable, eq(viralPostTable.creatorId, creatorTable.id))
    .leftJoin(authUser, eq(authUser.id, creatorTable.ownerId))
    .where(where)
    .groupBy(creatorTable.id, authUser.name)
    .orderBy(
      desc(hotCountSql),
      sql`min(${viralPostTable.hotRank}) asc nulls last`,
      asc(creatorTable.username),
    )
    .limit(limit)
    .offset(offset);
}

/** 每位达人名下最好那条帖子的封面。 */
async function coverByCreator(tx: Tx, rows: CreatorQueryRow[]): Promise<Map<string, string>> {
  const ids = rows.map((row) => row.creator.id);
  if (ids.length === 0) return new Map();
  const posts = await tx
    .select({
      id: viralPostTable.id,
      creatorId: viralPostTable.creatorId,
      hotRank: viralPostTable.hotRank,
      score: viralPostTable.score,
      publishedAt: viralPostTable.publishedAt,
      externalId: viralPostTable.externalId,
    })
    .from(viralPostTable)
    .where(inArray(viralPostTable.creatorId, ids));
  // 和爆款库同一个排法：上了榜的按名次，其余按总分、发布时间
  const rank = (post: (typeof posts)[number]) => post.hotRank ?? Number.MAX_SAFE_INTEGER;
  posts.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.score ?? -1) - (a.score ?? -1) ||
      (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0) ||
      a.externalId.localeCompare(b.externalId),
  );
  const best = new Map<string, string>();
  for (const post of posts) {
    if (post.creatorId && !best.has(post.creatorId)) best.set(post.creatorId, post.id);
  }
  const bestIds = [...new Set(best.values())];
  if (bestIds.length === 0) return new Map();
  const covers = await tx
    .select({ postId: viralMediaTable.postId, storageKey: viralMediaTable.storageKey })
    .from(viralMediaTable)
    .where(and(inArray(viralMediaTable.postId, bestIds), eq(viralMediaTable.kind, "image")))
    .orderBy(asc(viralMediaTable.sortOrder));
  const coverOfPost = new Map<string, string>();
  for (const cover of covers) {
    if (!coverOfPost.has(cover.postId)) {
      coverOfPost.set(cover.postId, viralMediaUrl(cover.storageKey));
    }
  }
  const result = new Map<string, string>();
  for (const [creatorId, postId] of best) {
    const url = coverOfPost.get(postId);
    if (url) result.set(creatorId, url);
  }
  return result;
}

function toView(row: CreatorQueryRow, actor: Actor, coverUrl: string | null): CreatorView {
  const creator = row.creator;
  const manageable = canManageAs(actor, creator.ownerId);
  return {
    id: creator.id,
    platform: creator.platform as ViralPlatform,
    username: creator.username,
    displayName: creator.displayName,
    profileUrl: creator.profileUrl,
    externalId: creator.externalId,
    followers: creator.followers,
    bio: creator.bio,
    tags: creator.tags,
    contact: manageable ? creator.contact : null,
    status: creator.status as CreatorStatus,
    ownerId: creator.ownerId,
    ownerName: row.ownerName,
    canManage: manageable,
    nextFollowUpDate: creator.nextFollowUpDate,
    lastContactAt: creator.lastContactAt,
    note: creator.note,
    source: creator.source,
    createdAt: creator.createdAt,
    updatedAt: creator.updatedAt,
    postCount: row.postCount,
    hotCount: row.hotCount,
    bestRank: row.bestRank,
    bestScore: row.bestScore,
    coverUrl,
  };
}

async function viewsOf(tx: Tx, actor: Actor, rows: CreatorQueryRow[]): Promise<CreatorView[]> {
  const covers = await coverByCreator(tx, rows);
  return rows.map((row) => toView(row, actor, covers.get(row.creator.id) ?? null));
}

/** 百分号和下划线是 LIKE 的通配符，搜索时按字面找。 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

async function findCreator(tx: Tx, creatorId: string): Promise<CreatorRow> {
  recordId(creatorId, "达人编号");
  const [row] = await tx.select().from(creatorTable).where(eq(creatorTable.id, creatorId)).limit(1);
  if (!row) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
  return row;
}

/** 别人的达人：统一报“不存在”，不泄露它归谁。 */
function assertManager(actor: Actor, row: CreatorRow): void {
  if (!canManageAs(actor, row.ownerId)) {
    throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
  }
}

/** 跟进日期要是真实存在的日子（形如 YYYY-MM-DD）。 */
function assertRealDate(value: string, label: string): void {
  if (!businessDayRange(value)) {
    throw new DomainError("VALIDATION", `${label}不是真实存在的日子，请检查后重新填写`);
  }
}

async function loadDetailViews(tx: Tx, actor: Actor, ids: string[]): Promise<CreatorView[]> {
  const rows = await queryCreators(tx, inArray(creatorTable.id, ids), ids.length, 0);
  return viewsOf(tx, actor, rows);
}

function eventView(row: EventRow, createdByName: string | null): CreatorEventView {
  return {
    id: row.id,
    kind: row.kind as CreatorEventKind,
    text: row.text,
    happenedAt: row.happenedAt,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    createdBy: row.createdBy,
    createdByName,
    createdAt: row.createdAt,
  };
}

function postSummary(post: ViralPostView): CreatorPostView {
  return {
    id: post.id,
    postType: post.postType,
    permalink: post.permalink,
    caption: post.caption,
    publishedAt: post.publishedAt,
    hotRank: post.hotRank,
    likeCount: post.likeCount,
    playCount: post.playCount,
    hasVideo: post.media.some((item) => item.kind === "video"),
    coverUrl: post.media.find((item) => item.kind === "image")?.url ?? null,
  };
}

// ───── 查看 ─────

/** 达人库列表：各状态计数、分页，以及我今天该跟进的。 */
export async function listCreators(db: Db, actor: Actor, raw: unknown): Promise<CreatorList> {
  requireScope(actor, "viral:read");
  const query: ListCreatorsQuery = parseInput(listCreatorsQuery, raw);
  return db.transaction(async (tx) => {
    const conditions: SQL[] = [];
    if (query.q) {
      const pattern = `%${escapeLike(query.q)}%`;
      conditions.push(
        or(
          ilike(creatorTable.username, pattern),
          ilike(creatorTable.displayName, pattern),
          ilike(creatorTable.note, pattern),
        ) as SQL,
      );
    }
    if (query.owner === "mine") conditions.push(eq(creatorTable.ownerId, actor.userId));
    if (query.owner === "unassigned") conditions.push(isNull(creatorTable.ownerId));
    const base = conditions.length > 0 ? and(...conditions) : undefined;

    const counts: Record<CreatorStatus | "all", number> = {
      all: 0,
      candidate: 0,
      contacted: 0,
      replied: 0,
      collaborating: 0,
      declined: 0,
    };
    const statusRows = await tx
      .select({ status: creatorTable.status, total: count() })
      .from(creatorTable)
      .where(base)
      .groupBy(creatorTable.status);
    for (const row of statusRows) {
      const status = row.status as CreatorStatus;
      if ((creatorStatuses as readonly string[]).includes(status)) counts[status] += row.total;
      counts.all += row.total;
    }

    const rows = await queryCreators(
      tx,
      query.status ? and(...conditions, eq(creatorTable.status, query.status)) : base,
      query.limit + 1,
      query.cursor,
    );
    const hasMore = rows.length > query.limit;
    const items = await viewsOf(tx, actor, hasMore ? rows.slice(0, -1) : rows);

    // 今天该跟进的：我负责的、约在今天或以前、还没拒绝的
    const today = businessDayWindow(new Date()).day;
    const dueRows = await queryCreators(
      tx,
      and(
        eq(creatorTable.ownerId, actor.userId),
        isNotNull(creatorTable.nextFollowUpDate),
        lte(creatorTable.nextFollowUpDate, today),
        ne(creatorTable.status, "declined"),
      ),
      20,
      0,
    );
    const dueToday = await viewsOf(tx, actor, dueRows);

    return {
      items,
      total: query.status ? counts[query.status] : counts.all,
      nextCursor: hasMore ? query.cursor + items.length : null,
      counts,
      dueToday,
    };
  });
}

/** 达人详情：资料、名下的帖子和建联时间线。 */
export async function getCreator(db: Db, actor: Actor, creatorId: string): Promise<CreatorDetailView> {
  requireScope(actor, "viral:read");
  return db.transaction(async (tx) => {
    await findCreator(tx, creatorId);
    const [view] = await loadDetailViews(tx, actor, [creatorId]);
    if (!view) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");

    const postRows = await tx.select().from(viralPostTable).where(eq(viralPostTable.creatorId, creatorId));
    const posts = (await postViewsOf(tx, postRows, actor.userId)).sort(comparePosts).map(postSummary);

    // 建联经过属于负责人：别人只看得到达人和帖子
    const events: CreatorEventView[] = [];
    if (view.canManage) {
      const rows = await tx
        .select({ event: getTableColumns(creatorEventTable), createdByName: authUser.name })
        .from(creatorEventTable)
        .leftJoin(authUser, eq(authUser.id, creatorEventTable.createdBy))
        .where(eq(creatorEventTable.creatorId, creatorId))
        .orderBy(desc(creatorEventTable.happenedAt), desc(creatorEventTable.createdAt));
      for (const row of rows) events.push(eventView(row.event, row.createdByName));
    }
    return { ...view, posts, events };
  });
}

// ───── 登记、认领、修改 ─────

/** 手工登记一位达人（幂等）。登记的人就是负责人；同一个账号名在同一个平台只存一份。 */
export async function addCreator(db: Db, actor: Actor, raw: unknown): Promise<CreatorView> {
  requireScope(actor, "viral:write");
  const input = parseInput(addCreatorInput, raw);
  const byRequest = async (tx: Tx): Promise<CreatorView | null> => {
    const [row] = await tx
      .select()
      .from(creatorTable)
      .where(eq(creatorTable.requestId, input.requestId))
      .limit(1);
    return row ? ((await loadDetailViews(tx, actor, [row.id]))[0] ?? null) : null;
  };
  try {
    return await db.transaction(async (tx) => {
      const done = await byRequest(tx);
      if (done) return done;
      const now = new Date();
      const [row] = await tx
        .insert(creatorTable)
        .values({
          platform: input.platform,
          username: input.username,
          handleKey: input.username.toLowerCase(),
          displayName: input.displayName,
          profileUrl: input.profileUrl,
          note: input.note,
          source: "manual",
          ownerId: actor.userId,
          createdBy: actor.userId,
          requestId: input.requestId,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: creatorTable.id });
      if (!row) {
        throw new DomainError("CONFLICT", "这位达人已经在达人库里了，直接在列表里找这位达人就可以");
      }
      await writeAudit(tx, {
        actor,
        objectType: "creator",
        objectId: row.id,
        action: "creator.add",
        requestId: input.requestId,
      });
      return (await loadDetailViews(tx, actor, [row.id]))[0] as CreatorView;
    });
  } catch (error) {
    // 两个相同请求同时到达：后到的按幂等返回同一位达人；否则是账号名重复，照常报冲突。
    if (isUniqueViolation(error)) {
      const winner = await db.transaction((tx) => byRequest(tx));
      if (winner) return winner;
      throw new DomainError("CONFLICT", "这位达人已经在达人库里了，直接在列表里找这位达人就可以");
    }
    throw error;
  }
}

/** 修改达人资料。只有负责人和管理员能改；标成“已拒绝”时不再安排跟进。 */
export async function updateCreator(
  db: Db,
  actor: Actor,
  creatorId: string,
  raw: unknown,
): Promise<CreatorView> {
  requireScope(actor, "viral:write");
  const input: UpdateCreatorInput = parseInput(updateCreatorInput, raw);
  return db.transaction(async (tx) => {
    const row = await findCreator(tx, creatorId);
    assertManager(actor, row);
    if (input.nextFollowUpDate) assertRealDate(input.nextFollowUpDate, "下次跟进日期");
    const status = input.status ?? row.status;
    const nextFollowUpDate =
      input.nextFollowUpDate === undefined ? row.nextFollowUpDate : input.nextFollowUpDate;
    if (status === "declined") {
      if (nextFollowUpDate) {
        throw new DomainError("VALIDATION", "对方已拒绝，不再安排跟进；如果是标错了，先把状态改回来");
      }
    }
    const now = new Date();
    await tx
      .update(creatorTable)
      .set({
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        ...(input.followers === undefined ? {} : { followers: input.followers }),
        ...(input.bio === undefined ? {} : { bio: input.bio }),
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        ...(input.contact === undefined ? {} : { contact: input.contact }),
        // 标成拒绝时顺手清掉排好的跟进
        ...(input.status === undefined
          ? {}
          : status === "declined"
            ? { status, nextFollowUpDate: null }
            : { status }),
        ...(input.nextFollowUpDate === undefined ? {} : { nextFollowUpDate }),
        ...(input.note === undefined ? {} : { note: input.note }),
        updatedAt: now,
      })
      .where(eq(creatorTable.id, creatorId));
    await writeAudit(tx, {
      actor,
      objectType: "creator",
      objectId: creatorId,
      action: "creator.update",
      fromStatus: row.status,
      toStatus: status,
    });
    return (await loadDetailViews(tx, actor, [creatorId]))[0] as CreatorView;
  });
}

/** 认领一位还没人负责的达人。已经有负责人的，别人认领时按“不存在”处理。 */
export async function claimCreator(db: Db, actor: Actor, creatorId: string): Promise<CreatorView> {
  requireScope(actor, "viral:write");
  return db.transaction(async (tx) => {
    const row = await findCreator(tx, creatorId);
    if (row.ownerId !== null && row.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
    }
    if (row.ownerId === null) {
      const now = new Date();
      await tx
        .update(creatorTable)
        .set({ ownerId: actor.userId, updatedAt: now })
        .where(eq(creatorTable.id, creatorId));
      await writeAudit(tx, { actor, objectType: "creator", objectId: creatorId, action: "creator.claim" });
    }
    return (await loadDetailViews(tx, actor, [creatorId]))[0] as CreatorView;
  });
}

/**
 * 登记一条建联记录（幂等）。状态跟着记录变：
 * 邀约 → 已邀约；回复 → 已回复；跟进要求之前登记过邀约；拒绝 → 已拒绝，之后不再跟进。
 * 邀约或跟进办完后，原先排的下次跟进视为已办：这次没填新的就清掉。
 */
export async function logCreatorEvent(
  db: Db,
  actor: Actor,
  creatorId: string,
  raw: unknown,
): Promise<CreatorEventView> {
  requireScope(actor, "viral:write");
  const input = parseInput(logCreatorEventInput, raw);
  const now = new Date();
  const happenedAt = input.happenedAt ? new Date(input.happenedAt) : now;
  if (happenedAt.getTime() > now.getTime()) {
    throw new DomainError("VALIDATION", "时间不能晚于现在：请填实际发生的时间");
  }
  if (input.nextFollowUpDate) assertRealDate(input.nextFollowUpDate, "下次跟进日期");
  if (input.kind === "declined" && input.nextFollowUpDate) {
    throw new DomainError("VALIDATION", "对方已拒绝，不再安排下次跟进");
  }
  return db.transaction(async (tx) => {
    // 同一个 requestId 已经记过：直接返回那一条
    const [done] = await tx
      .select()
      .from(creatorEventTable)
      .where(eq(creatorEventTable.requestId, input.requestId))
      .limit(1);
    if (done) return eventView(done, await actorNameOf(tx, done.createdBy));

    const row = await findCreator(tx, creatorId);
    // 还没人负责的达人，登记的人就成为负责人；已经有负责人的，只有负责人和管理员能登记
    if (row.ownerId === null) {
      await tx
        .update(creatorTable)
        .set({ ownerId: actor.userId, updatedAt: now })
        .where(eq(creatorTable.id, creatorId));
      await writeAudit(tx, { actor, objectType: "creator", objectId: creatorId, action: "creator.claim" });
    } else {
      assertManager(actor, row);
    }
    const status = row.status as CreatorStatus;
    const declined = "对方已拒绝，不再跟进；如果是标错了，请先在资料里把状态改回来";
    let nextStatus = status;
    switch (input.kind) {
      case "outreach":
        if (status === "declined") throw new DomainError("INVALID_TRANSITION", declined);
        nextStatus = "contacted";
        break;
      case "reply":
        // 对方又回话了是事实，什么状态下都要记下来
        nextStatus = "replied";
        break;
      case "follow_up":
        if (status === "declined") throw new DomainError("INVALID_TRANSITION", declined);
        if (!CONTACTED_STATUSES.includes(status)) {
          throw new DomainError("INVALID_TRANSITION", "还没登记过邀约：先登记邀约，之后再登记跟进");
        }
        break;
      case "declined":
        nextStatus = "declined";
        break;
      case "note":
        break;
    }
    // 邀约、跟进办完了，原先排的那次就算办过；这次填了新的日期就用新的。
    const doneFollowUp = input.kind === "outreach" || input.kind === "follow_up";
    const nextFollowUpDate =
      input.kind === "declined"
        ? null
        : input.nextFollowUpDate !== undefined
          ? input.nextFollowUpDate
          : doneFollowUp
            ? null
            : row.nextFollowUpDate;
    const touches = input.kind === "outreach" || input.kind === "reply" || input.kind === "follow_up";

    const [event] = await tx
      .insert(creatorEventTable)
      .values({
        creatorId,
        requestId: input.requestId,
        kind: input.kind,
        text: input.text,
        happenedAt,
        fromStatus: status,
        toStatus: nextStatus,
        createdBy: actor.userId,
        createdAt: now,
      })
      .returning();
    if (!event) throw new DomainError("INTERNAL", "建联记录写入失败");
    await tx
      .update(creatorTable)
      .set({
        status: nextStatus,
        nextFollowUpDate,
        ...(touches ? { lastContactAt: happenedAt } : {}),
        updatedAt: now,
      })
      .where(eq(creatorTable.id, creatorId));
    await writeAudit(tx, {
      actor,
      objectType: "creator",
      objectId: creatorId,
      action: "creator.event",
      fromStatus: status,
      toStatus: nextStatus,
      requestId: input.requestId,
      metadata: { kind: input.kind, eventId: event.id },
    });
    return eventView(event, await actorNameOf(tx, actor.userId));
  });
}

async function actorNameOf(tx: Tx, userId: string): Promise<string | null> {
  const [row] = await tx
    .select({ name: authUser.name })
    .from(authUser)
    .where(eq(authUser.id, userId))
    .limit(1);
  return row?.name ?? null;
}
