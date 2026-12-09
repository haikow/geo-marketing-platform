// 爆款库：导入 instaHub 采集到的帖子，在工作台里查看、拆解，并带着参考进入创作。
// 帖子是全公司共享的资料，谁导入的都算公司的；导入和归档是受控操作。
// 拆解各记各的（PRD 4.4“本人业务记录读取、编辑及确认”），互相看不到。
// 爆款帖子只作参考：它不进授权素材库，发布前检查也不会碰到它。

import path from "node:path";
import { viralConfig } from "@geo-platform/config";
import {
  creatorTable,
  type Db,
  type Tx,
  viralBreakdownTable,
  viralImportBatchTable,
  viralMediaTable,
  viralPostTable,
} from "@geo-platform/db";
import {
  DomainError,
  listViralPostsQuery,
  VIRAL_PLATFORM_LABELS,
  type ViralBreakdownInput,
  type ViralPlatform,
  viralArchiveInput,
  viralBreakdownInput,
  viralImportInput,
  viralSourceDirInput,
} from "@geo-platform/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  notInArray,
  or,
} from "drizzle-orm";
import { type Actor, requireAdmin, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { type AssetStore, getSetting, setSetting } from "../catalog.ts";
import { isUniqueViolation, parseInput, recordId } from "../validate.ts";
import { type InstaHubExport, type ParsedViralPost, readInstaHubExport, readMediaFile } from "./instahub.ts";

/** 爆款帖子的媒体在网页上的地址前缀，与 app/files/viral/[...key] 路由对应。 */
export const VIRAL_MEDIA_URL_PREFIX = "/files/viral/";
/** 存放目录里放爆款媒体的子目录，和上传的授权图片（upload/）分开。 */
const MEDIA_DIR = "viral/";

/** 存储键换成浏览器可以访问的地址：子目录 viral/ 只在存储里，地址上不带。 */
export function viralMediaUrl(storageKey: string): string {
  return VIRAL_MEDIA_URL_PREFIX + storageKey.slice(MEDIA_DIR.length);
}

/** 数据来源目录保存在受控后台的配置里；环境变量 INSTAHUB_DIR 是它的兜底。 */
const SOURCE_SETTING_KEY = "viral.instahub_dir";

/** “参考它创作”带进创作入口的那句话，上限和创作想法一致。 */
export const IDEA_SEED_MAX_LENGTH = 300;

export interface ViralMediaView {
  id: string;
  kind: "image" | "video";
  url: string;
  /** 存储里的键；读取文件时交给存放处 */
  storageKey: string;
  mimeType: string;
  bytes: number;
  width: number | null;
  height: number | null;
}

export interface ViralBreakdownView {
  hook: string;
  structure: string;
  rhythm: string;
  visual: string;
  bgm: string;
  note: string;
  updatedAt: Date;
}

export interface ViralPostView {
  id: string;
  platform: ViralPlatform;
  externalId: string;
  permalink: string | null;
  shortcode: string | null;
  postType: string;
  ownerUsername: string;
  creatorId: string | null;
  caption: string;
  publishedAt: Date | null;
  videoDurationMs: number | null;
  width: number | null;
  height: number | null;
  /** 采集不到的计数是 null；页面显示「—」 */
  likeCount: number | null;
  commentCount: number | null;
  repostCount: number | null;
  shareCount: number | null;
  saveCount: number | null;
  playCount: number | null;
  /** （赞 + 评 + 转发 + 分享 + 收藏）/ 播放数；没有播放数时为 null */
  engagementRate: number | null;
  /** 互动总分，采集工具按它自己的权重算的；不在最近的榜单和下载清单上为 null */
  score: number | null;
  /** 最近一份榜单或下载清单上的名次；旧榜单上的帖子为 null */
  hotRank: number | null;
  sources: string[];
  archived: boolean;
  /** 浏览时没点开、只采到作者的帖子：没有发布时间也没有互动数 */
  sparse: boolean;
  /** 只有下载好的文件，采集工具里已经没有这条帖子的资料：没有作者、文案和互动数 */
  mediaOnly: boolean;
  /** 是不是爆款：最近一份榜单或下载清单上有它（带名次，或只有互动总分） */
  hot: boolean;
  capturedAtText: string;
  lastImportedAt: Date;
  media: ViralMediaView[];
  /** 我的拆解；没写过为 null */
  breakdown: ViralBreakdownView | null;
}

export interface ViralCounts {
  hot: number;
  video: number;
  all: number;
  archived: number;
  creators: number;
}

export interface ViralPostList {
  items: ViralPostView[];
  total: number;
  nextCursor: number | null;
  /** 不随筛选变化的全量计数 */
  counts: ViralCounts;
}

export interface ViralSourceView {
  dir: string | null;
  /** 目录来自页面保存的配置，还是环境变量 */
  from: "setting" | "env" | null;
}

export interface ViralImportResult {
  batchId: string;
  sourceDir: string;
  importedAt: Date;
  read: number;
  created: number;
  updated: number;
  skipped: number;
  /** 这次新复制进来的图片和视频数 */
  mediaCopied: number;
  creatorsCreated: number;
  /** 上一版榜单上、这次两份榜单里都没有的帖子数：它们不再算爆款，帖子和拆解都保留 */
  unranked: number;
  /** 爆款里的视频帖还没下载视频的条数：要在采集工具里下载，再导入一次才看得到 */
  hotWithoutVideo: number;
}

type PostRow = typeof viralPostTable.$inferSelect;

// ───── 数据来源目录与导入 ─────

async function resolveSourceDir(tx: Tx): Promise<ViralSourceView> {
  const saved = await getSetting<string>(tx, SOURCE_SETTING_KEY);
  if (saved) return { dir: saved, from: "setting" };
  const fromEnv = viralConfig().INSTAHUB_DIR;
  return fromEnv ? { dir: fromEnv, from: "env" } : { dir: null, from: null };
}

export async function getViralSource(db: Db, actor: Actor): Promise<ViralSourceView> {
  requireAdmin(actor);
  return db.transaction((tx) => resolveSourceDir(tx));
}

/** 保存 instaHub 的 pc 目录。路径会留在服务端配置里，所以只收管理员的，而且必须是绝对路径。 */
export async function setViralSource(db: Db, actor: Actor, raw: unknown): Promise<ViralSourceView> {
  requireAdmin(actor);
  const input = parseInput(viralSourceDirInput, raw);
  if (!path.isAbsolute(input.dir)) {
    throw new DomainError("VALIDATION", "请填写绝对路径：网页进程的工作目录不固定，相对路径指到哪儿说不准");
  }
  return db.transaction(async (tx) => {
    await setSetting(tx, actor, SOURCE_SETTING_KEY, input.dir);
    return { dir: input.dir, from: "setting" } as const;
  });
}

type ImportCounts = Omit<ViralImportResult, "batchId" | "sourceDir" | "importedAt">;

function storedBatch(row: typeof viralImportBatchTable.$inferSelect): ViralImportResult {
  const counts = row.result as Partial<ImportCounts>;
  return {
    batchId: row.id,
    sourceDir: row.sourceDir,
    importedAt: row.createdAt,
    read: counts.read ?? 0,
    created: counts.created ?? 0,
    updated: counts.updated ?? 0,
    skipped: counts.skipped ?? 0,
    mediaCopied: counts.mediaCopied ?? 0,
    creatorsCreated: counts.creatorsCreated ?? 0,
    unranked: counts.unranked ?? 0,
    hotWithoutVideo: counts.hotWithoutVideo ?? 0,
  };
}

/** 页面上“上一次导入”显示的那一批；还没导入过为 null。 */
export async function lastViralImport(db: Db): Promise<ViralImportResult | null> {
  const [row] = await db
    .select()
    .from(viralImportBatchTable)
    .orderBy(desc(viralImportBatchTable.createdAt))
    .limit(1);
  return row ? storedBatch(row) : null;
}

/** 稳定 ID 优先；同一个帖子换过 id 写法时，按规范链接认出来是同一条（PRD“采集共用规则”）。 */
async function findExistingPost(tx: Tx, post: ParsedViralPost): Promise<PostRow | null> {
  const [byId] = await tx
    .select()
    .from(viralPostTable)
    .where(and(eq(viralPostTable.platform, post.platform), eq(viralPostTable.externalId, post.externalId)))
    .limit(1);
  if (byId || !post.permalink) return byId ?? null;
  const [byLink] = await tx
    .select()
    .from(viralPostTable)
    .where(and(eq(viralPostTable.platform, post.platform), eq(viralPostTable.permalink, post.permalink)))
    .limit(1);
  return byLink ?? null;
}

/** 作者进达人库：已经在的就复用，并补上这次采到的作者 ID。只有下载文件的帖子没有作者，返回的 id 为 null。 */
async function ensureCreator(
  tx: Tx,
  post: ParsedViralPost,
  createdBy: string,
  now: Date,
): Promise<{ id: string | null; created: boolean }> {
  if (!post.ownerUsername) return { id: null, created: false };
  const handleKey = post.ownerUsername.toLowerCase();
  const [existing] = await tx
    .select()
    .from(creatorTable)
    .where(and(eq(creatorTable.platform, post.platform), eq(creatorTable.handleKey, handleKey)))
    .limit(1);
  if (existing) {
    if (!existing.externalId && post.ownerExternalId) {
      await tx
        .update(creatorTable)
        .set({ externalId: post.ownerExternalId, updatedAt: now })
        .where(eq(creatorTable.id, existing.id));
    }
    return { id: existing.id, created: false };
  }
  const [row] = await tx
    .insert(creatorTable)
    .values({
      platform: post.platform,
      username: post.ownerUsername,
      handleKey,
      externalId: post.ownerExternalId,
      source: "instahub",
      createdBy,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: [creatorTable.platform, creatorTable.handleKey] })
    .returning({ id: creatorTable.id });
  if (row) return { id: row.id, created: true };
  // 并发导入时另一位已经建了这一位达人：复用他的。
  const [winner] = await tx
    .select({ id: creatorTable.id })
    .from(creatorTable)
    .where(and(eq(creatorTable.platform, post.platform), eq(creatorTable.handleKey, handleKey)))
    .limit(1);
  if (!winner) throw new DomainError("INTERNAL", "达人写入失败");
  return { id: winner.id, created: false };
}

/** 再导入时怎么并：互动数只增不减，文字留更完整的，名次以最近一次榜单为准，来源标签并起来。 */
function mergedValues(existing: PostRow, post: ParsedViralPost, creatorId: string | null, now: Date) {
  const maxOf = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  return {
    permalink: existing.permalink || post.permalink,
    shortcode: existing.shortcode || post.shortcode,
    productType: existing.productType || post.productType,
    ownerExternalId: existing.ownerExternalId || post.ownerExternalId,
    caption: post.caption.length > existing.caption.length ? post.caption : existing.caption,
    publishedAt: existing.publishedAt ?? post.publishedAt,
    videoDurationMs: maxOf(existing.videoDurationMs, post.videoDurationMs),
    width: maxOf(existing.width, post.width),
    height: maxOf(existing.height, post.height),
    likeCount: maxOf(existing.likeCount, post.likeCount),
    commentCount: maxOf(existing.commentCount, post.commentCount),
    repostCount: maxOf(existing.repostCount, post.repostCount),
    shareCount: maxOf(existing.shareCount, post.shareCount),
    saveCount: maxOf(existing.saveCount, post.saveCount),
    playCount: maxOf(existing.playCount, post.playCount),
    // 名次和总分不保留旧的：榜单是最近一次排名的结果，下了榜就不该再显示成爆款
    score: post.score,
    hotRank: post.hotRank,
    sources: [...new Set([...existing.sources, ...post.sources])],
    capturedAtText:
      // biome-ignore lint/complexity/useMathMinMax: 这里比的是时间字符串，不是数字
      post.capturedAtText > existing.capturedAtText ? post.capturedAtText : existing.capturedAtText,
    creatorId: existing.creatorId ?? creatorId,
    lastImportedAt: now,
  };
}

/**
 * 从 instaHub 的导出目录导入最新数据（幂等：同一个 requestId 只处理一次，重试返回同一批结果）。
 * 只读它的产物，不替它下载、不替它采集。目录用保存好的那一个；运维命令可以临时指定。
 */
export async function importFromInstaHub(
  db: Db,
  store: AssetStore | null,
  actor: Actor,
  raw: unknown,
): Promise<ViralImportResult> {
  requireAdmin(actor);
  const input = parseInput(viralImportInput, raw);
  if (input.dir !== undefined && actor.userId !== "system") {
    throw new DomainError("VALIDATION", "页面和接口只读取保存好的数据来源目录，请先保存目录再导入");
  }
  const [done] = await db
    .select()
    .from(viralImportBatchTable)
    .where(eq(viralImportBatchTable.requestId, input.requestId))
    .limit(1);
  if (done) return storedBatch(done);

  const source = input.dir === undefined ? await db.transaction((tx) => resolveSourceDir(tx)) : null;
  const dir = input.dir ?? source?.dir;
  if (!dir) {
    throw new DomainError(
      "VALIDATION",
      "还没有配置数据来源目录：请先保存 instaHub 的 pc 目录（里面有 out 和 media），或设置环境变量 INSTAHUB_DIR",
    );
  }
  const exported = await readInstaHubExport(dir);

  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const counts: ImportCounts = {
        read: exported.read,
        created: 0,
        updated: 0,
        skipped: exported.skipped,
        mediaCopied: 0,
        creatorsCreated: 0,
        unranked: 0,
        hotWithoutVideo: 0,
      };
      for (const post of exported.posts) {
        const creator = await ensureCreator(tx, post, actor.userId, now);
        if (creator.created) counts.creatorsCreated += 1;
        const existing = await findExistingPost(tx, post);
        let postId: string;
        if (existing) {
          postId = existing.id;
          await tx
            .update(viralPostTable)
            .set(mergedValues(existing, post, creator.id, now))
            .where(eq(viralPostTable.id, existing.id));
          counts.updated += 1;
        } else {
          const [row] = await tx
            .insert(viralPostTable)
            .values({
              platform: post.platform,
              externalId: post.externalId,
              permalink: post.permalink,
              shortcode: post.shortcode,
              postType: post.postType,
              productType: post.productType,
              ownerExternalId: post.ownerExternalId,
              ownerUsername: post.ownerUsername,
              creatorId: creator.id,
              caption: post.caption,
              publishedAt: post.publishedAt,
              videoDurationMs: post.videoDurationMs,
              width: post.width,
              height: post.height,
              likeCount: post.likeCount,
              commentCount: post.commentCount,
              repostCount: post.repostCount,
              shareCount: post.shareCount,
              saveCount: post.saveCount,
              playCount: post.playCount,
              score: post.score,
              hotRank: post.hotRank,
              sources: post.sources,
              capturedAtText: post.capturedAtText,
              createdBy: actor.userId,
              createdAt: now,
              lastImportedAt: now,
            })
            .returning({ id: viralPostTable.id });
          if (!row) throw new DomainError("INTERNAL", "帖子写入失败");
          postId = row.id;
          counts.created += 1;
        }
        counts.mediaCopied += await attachMedia(tx, store, exported, postId, post);
      }

      // 上一版榜单上、这次两份榜单里都没有的帖子不再算爆款：清掉名次和总分。帖子和拆解都保留。
      // （在这次导出里的帖子，上面合并时已经按最新的榜单写过。）
      const stillHot = exported.posts
        .filter((post) => post.hotRank !== null || post.score !== null)
        .map((post) => post.externalId);
      const unranked = await tx
        .update(viralPostTable)
        .set({ hotRank: null, score: null })
        .where(
          and(
            eq(viralPostTable.platform, "instagram"),
            or(isNotNull(viralPostTable.hotRank), isNotNull(viralPostTable.score)),
            stillHot.length === 0 ? undefined : notInArray(viralPostTable.externalId, stillHot),
          ),
        )
        .returning({ id: viralPostTable.id });
      counts.unranked = unranked.length;

      // 爆款里的视频帖还没下载视频的：只看榜单不下载的话就是这种。这里不替采集工具下载，只提醒管理员。
      const withoutVideo = await tx
        .select({ total: count() })
        .from(viralPostTable)
        .where(
          and(
            eq(viralPostTable.platform, "instagram"),
            eq(viralPostTable.postType, "VIDEO"),
            isNull(viralPostTable.archivedAt),
            or(isNotNull(viralPostTable.hotRank), isNotNull(viralPostTable.score)),
            notExists(
              tx
                .select({ id: viralMediaTable.id })
                .from(viralMediaTable)
                .where(and(eq(viralMediaTable.postId, viralPostTable.id), eq(viralMediaTable.kind, "video"))),
            ),
          ),
        );
      counts.hotWithoutVideo = withoutVideo[0]?.total ?? 0;

      const [batch] = await tx
        .insert(viralImportBatchTable)
        .values({
          requestId: input.requestId,
          source: "instahub",
          sourceDir: dir,
          actorId: actor.userId === "system" ? null : actor.userId,
          result: { ...counts },
          createdAt: now,
        })
        .returning();
      if (!batch) throw new DomainError("INTERNAL", "导入记录写入失败");
      await writeAudit(tx, {
        actor,
        objectType: "viral_import_batch",
        objectId: batch.id,
        action: "viral.import",
        requestId: input.requestId,
        metadata: { ...counts, sourceDir: dir },
      });
      return storedBatch(batch);
    });
  } catch (error) {
    // 两个相同请求同时到达：先到的已经处理完，后到的按幂等返回同一批结果。
    if (isUniqueViolation(error)) {
      const [winner] = await db
        .select()
        .from(viralImportBatchTable)
        .where(eq(viralImportBatchTable.requestId, input.requestId))
        .limit(1);
      if (winner) return storedBatch(winner);
    }
    throw error;
  }
}

/** 把这条帖子已下载的媒体复制进存储并登记。已经挂过的文件（同一个存储键）不再复制。 */
async function attachMedia(
  tx: Tx,
  store: AssetStore | null,
  exported: InstaHubExport,
  postId: string,
  post: ParsedViralPost,
): Promise<number> {
  const files = exported.media.get(post.externalId);
  if (!files || files.length === 0) return 0;
  const attached = new Set(
    (
      await tx
        .select({ storageKey: viralMediaTable.storageKey })
        .from(viralMediaTable)
        .where(eq(viralMediaTable.postId, postId))
    ).map((row) => row.storageKey),
  );
  let copied = 0;
  for (const file of [...files].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))) {
    const storageKey = `${MEDIA_DIR}${postId}/${file.name}`;
    if (attached.has(storageKey)) continue;
    if (!store) {
      throw new DomainError("INTERNAL", "服务端还没有配置文件存储，暂时不能导入媒体文件");
    }
    const data = await readMediaFile(exported.dir, file.name);
    await store.put(storageKey, new Uint8Array(data), file.mimeType);
    await tx.insert(viralMediaTable).values({
      postId,
      kind: file.kind,
      sortOrder: file.sortOrder,
      storageKey,
      mimeType: file.mimeType,
      bytes: data.byteLength,
      // 下载下来的就是采集时看到的那一档（720p）；原帖的尺寸记在帖子自己身上
      width: file.kind === "video" ? post.videoWidth : null,
      height: file.kind === "video" ? post.videoHeight : null,
    });
    attached.add(storageKey);
    copied += 1;
  }
  return copied;
}

// ───── 查看与拆解 ─────

const BREAKDOWN_FIELDS = ["hook", "structure", "rhythm", "visual", "bgm", "note"] as const;

type MediaRow = typeof viralMediaTable.$inferSelect;
type BreakdownRow = typeof viralBreakdownTable.$inferSelect;

/** 互动率只在有播放数、并且至少采到一项互动时才算得出来。 */
export function engagementRateOf(
  post: Pick<
    PostRow,
    "likeCount" | "commentCount" | "repostCount" | "shareCount" | "saveCount" | "playCount"
  >,
): number | null {
  if (!post.playCount || post.playCount <= 0) return null;
  const total = [
    post.likeCount,
    post.commentCount,
    post.repostCount,
    post.shareCount,
    post.saveCount,
  ].reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const known = [post.likeCount, post.commentCount, post.repostCount, post.shareCount, post.saveCount].some(
    (value) => value !== null,
  );
  return known ? total / post.playCount : null;
}

function mediaView(row: MediaRow): ViralMediaView {
  return {
    id: row.id,
    kind: row.kind === "video" ? "video" : "image",
    url: viralMediaUrl(row.storageKey),
    storageKey: row.storageKey,
    mimeType: row.mimeType,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
  };
}

function breakdownView(row: BreakdownRow): ViralBreakdownView {
  return {
    hook: row.hook,
    structure: row.structure,
    rhythm: row.rhythm,
    visual: row.visual,
    bgm: row.bgm,
    note: row.note,
    updatedAt: row.updatedAt,
  };
}

function postView(row: PostRow, media: MediaRow[], breakdown: BreakdownRow | undefined): ViralPostView {
  return {
    id: row.id,
    platform: row.platform as ViralPlatform,
    caption: row.caption,
    externalId: row.externalId,
    permalink: row.permalink,
    shortcode: row.shortcode,
    postType: row.postType,
    ownerUsername: row.ownerUsername,
    creatorId: row.creatorId,
    publishedAt: row.publishedAt,
    videoDurationMs: row.videoDurationMs,
    width: row.width,
    height: row.height,
    likeCount: row.likeCount,
    commentCount: row.commentCount,
    repostCount: row.repostCount,
    shareCount: row.shareCount,
    saveCount: row.saveCount,
    playCount: row.playCount,
    engagementRate: engagementRateOf(row),
    score: row.score,
    hotRank: row.hotRank,
    sources: row.sources,
    archived: row.archivedAt !== null,
    sparse: row.publishedAt === null && row.likeCount === null && row.playCount === null,
    mediaOnly: row.ownerUsername === "",
    hot: row.hotRank !== null || row.score !== null,
    capturedAtText: row.capturedAtText,
    lastImportedAt: row.lastImportedAt,
    media: media
      .sort((a, b) => (a.kind === b.kind ? a.sortOrder - b.sortOrder : a.kind === "image" ? -1 : 1))
      .map(mediaView),
    breakdown: breakdown ? breakdownView(breakdown) : null,
  };
}

/** 一次把媒体和我的拆解取齐，免得列表里每条帖子各查两次。 */
async function loadAttachments(tx: Tx, rows: PostRow[], ownerId: string) {
  if (rows.length === 0)
    return { mediaByPost: new Map<string, MediaRow[]>(), breakdownByPost: new Map<string, BreakdownRow>() };
  const ids = rows.map((row) => row.id);
  const [media, breakdowns] = await Promise.all([
    tx
      .select()
      .from(viralMediaTable)
      .where(inArray(viralMediaTable.postId, ids))
      .orderBy(asc(viralMediaTable.sortOrder)),
    tx
      .select()
      .from(viralBreakdownTable)
      .where(and(inArray(viralBreakdownTable.postId, ids), eq(viralBreakdownTable.ownerId, ownerId))),
  ]);
  const mediaByPost = new Map<string, MediaRow[]>();
  for (const row of media) {
    const list = mediaByPost.get(row.postId);
    if (list) list.push(row);
    else mediaByPost.set(row.postId, [row]);
  }
  const breakdownByPost = new Map(breakdowns.map((row) => [row.postId, row]));
  return { mediaByPost, breakdownByPost };
}

export async function postViewsOf(tx: Tx, rows: PostRow[], ownerId: string): Promise<ViralPostView[]> {
  const { mediaByPost, breakdownByPost } = await loadAttachments(tx, rows, ownerId);
  return rows.map((row) => postView(row, mediaByPost.get(row.id) ?? [], breakdownByPost.get(row.id)));
}

/** 上了榜的按名次排，其余按互动总分、发布时间。 */
export function comparePosts(a: ViralPostView, b: ViralPostView): number {
  const rankA = a.hotRank ?? Number.MAX_SAFE_INTEGER;
  const rankB = b.hotRank ?? Number.MAX_SAFE_INTEGER;
  if (rankA !== rankB) return rankA - rankB;
  const scoreA = a.score ?? -1;
  const scoreB = b.score ?? -1;
  if (scoreA !== scoreB) return scoreB - scoreA;
  const timeA = a.publishedAt?.getTime() ?? 0;
  const timeB = b.publishedAt?.getTime() ?? 0;
  if (timeA !== timeB) return timeB - timeA;
  return a.externalId.localeCompare(b.externalId);
}

function matchesQuery(post: ViralPostView, query: string): boolean {
  const haystack = [post.ownerUsername, post.caption, ...post.sources].join("\n").toLowerCase();
  return haystack.includes(query);
}

/** 爆款库列表。计数不随筛选变化，默认只看爆款（最近一份榜单或下载清单上的）。 */
export async function listViralPosts(db: Db, actor: Actor, raw: unknown): Promise<ViralPostList> {
  requireScope(actor, "viral:read");
  const query = parseInput(listViralPostsQuery, raw);
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(viralPostTable);
    const views = await postViewsOf(tx, rows, actor.userId);
    const creatorCount = (await tx.select({ total: count() }).from(creatorTable))[0]?.total ?? 0;
    const active = views.filter((post) => !post.archived);
    const archived = views.filter((post) => post.archived);
    const counts: ViralCounts = {
      hot: active.filter((post) => post.hot).length,
      video: active.filter((post) => post.media.some((item) => item.kind === "video")).length,
      all: active.length,
      archived: archived.length,
      creators: creatorCount,
    };
    // hot 只看爆款；video 只看带视频的（点开就能看的那种）；archived 单独一组
    const inScope =
      query.scope === "hot"
        ? (post: ViralPostView) => post.hot
        : query.scope === "video"
          ? (post: ViralPostView) => post.media.some((item) => item.kind === "video")
          : () => true;
    const pool = query.scope === "archived" ? archived : active.filter(inScope);
    const needle = query.q?.trim().toLowerCase() ?? "";
    const filtered = pool.filter(
      (post) => (!query.type || post.postType === query.type) && (!needle || matchesQuery(post, needle)),
    );
    filtered.sort(comparePosts);
    const page = filtered.slice(query.cursor, query.cursor + query.limit);
    const next = query.cursor + page.length;
    return {
      items: page,
      total: filtered.length,
      nextCursor: next < filtered.length ? next : null,
      counts,
    };
  });
}

async function findPost(tx: Tx, postId: string): Promise<PostRow> {
  recordId(postId, "帖子编号");
  const [row] = await tx.select().from(viralPostTable).where(eq(viralPostTable.id, postId)).limit(1);
  if (!row) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
  return row;
}

/** 一条帖子的详情，连同媒体和我的拆解。 */
export async function getViralPost(db: Db, actor: Actor, postId: string): Promise<ViralPostView> {
  requireScope(actor, "viral:read");
  return db.transaction(async (tx) => {
    const row = await findPost(tx, postId);
    return (await postViewsOf(tx, [row], actor.userId))[0] as ViralPostView;
  });
}

/** 保存我对这条帖子的拆解；全部留空等于删掉这份拆解。每人只有一份，再保存是覆盖。 */
export async function saveViralBreakdown(
  db: Db,
  actor: Actor,
  postId: string,
  raw: unknown,
): Promise<ViralPostView> {
  requireScope(actor, "viral:write");
  const input: ViralBreakdownInput = parseInput(viralBreakdownInput, raw);
  return db.transaction(async (tx) => {
    const row = await findPost(tx, postId);
    const now = new Date();
    const empty = BREAKDOWN_FIELDS.every((field) => input[field] === "");
    if (empty) {
      await tx
        .delete(viralBreakdownTable)
        .where(and(eq(viralBreakdownTable.postId, postId), eq(viralBreakdownTable.ownerId, actor.userId)));
    } else {
      await tx
        .insert(viralBreakdownTable)
        .values({ postId, ownerId: actor.userId, ...input, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: [viralBreakdownTable.postId, viralBreakdownTable.ownerId],
          set: { ...input, updatedAt: now },
        });
    }
    await writeAudit(tx, {
      actor,
      objectType: "viral_post",
      objectId: postId,
      action: empty ? "viral.breakdown.clear" : "viral.breakdown.save",
    });
    return (await postViewsOf(tx, [row], actor.userId))[0] as ViralPostView;
  });
}

/** 归档 / 恢复：与业务无关的帖子收起来，不再出现在默认范围里。受控操作。 */
export async function setViralArchived(
  db: Db,
  actor: Actor,
  postId: string,
  raw: unknown,
): Promise<ViralPostView> {
  requireAdmin(actor);
  const input = parseInput(viralArchiveInput, raw);
  const archived = input.archived;
  return db.transaction(async (tx) => {
    const row = await findPost(tx, postId);
    const archivedAt = archived ? new Date() : null;
    await tx.update(viralPostTable).set({ archivedAt }).where(eq(viralPostTable.id, postId));
    await writeAudit(tx, {
      actor,
      objectType: "viral_post",
      objectId: postId,
      action: "viral.archive",
      fromStatus: row.archivedAt ? "archived" : "active",
      toStatus: archived ? "archived" : "active",
    });
    return (await postViewsOf(tx, [{ ...row, archivedAt }], actor.userId))[0] as ViralPostView;
  });
}

export interface ViralMediaLookup {
  mimeType: string;
  storageKey: string;
}

/**
 * 读取爆款帖子的媒体文件之前核对权限：有爆款库查看范围就能读（帖子是全公司共享的）。
 * 传入地址上的键，返回它在存储里的键和格式；无权时抛错，查不到返回 null。
 */
export async function findReadableViralMedia(
  db: Db,
  actor: Actor,
  key: string,
): Promise<ViralMediaLookup | null> {
  requireScope(actor, "viral:read");
  // 地址上的键不含存储子目录；别的键（比如授权素材的 upload/…）在这里查不到，返回 null。
  const [row] = await db
    .select({ mimeType: viralMediaTable.mimeType, storageKey: viralMediaTable.storageKey })
    .from(viralMediaTable)
    .where(eq(viralMediaTable.storageKey, `${MEDIA_DIR}${key}`))
    .limit(1);
  return row ?? null;
}

/**
 * “参考它创作”带进创作入口的一句话：说清参考的是谁、哪条内容，拆解过的话带上开头钩子。
 * 它只是题材，成稿仍然是“待确认”的 AI 稿，要由员工确认后才会发布。
 */
export function viralIdeaSeed(
  post: Pick<ViralPostView, "platform" | "ownerUsername" | "caption" | "mediaOnly">,
  breakdown: Pick<ViralBreakdownView, "hook"> | null,
): string {
  const platform = VIRAL_PLATFORM_LABELS[post.platform];
  const head = post.mediaOnly
    ? `参考 ${platform} 上的一条内容（采集工具里已经没有它的资料，只剩下载好的图片或视频），写一篇我们自己的原创内容，不要照搬原文。`
    : `参考 ${platform} 上 @${post.ownerUsername} 这条爆款内容的选题角度，写一篇我们自己的原创内容，不要照搬原文。`;
  const clip = (value: string, max: number) => {
    const compact = value.replace(/\s+/g, " ").trim();
    return compact.length > max ? `${compact.slice(0, Math.max(max - 1, 0))}…` : compact;
  };
  // 钩子最值钱，先给它留位置；剩下的给原文案。
  const hook = breakdown?.hook.trim() ?? "";
  const hookPart = hook ? `开头钩子：${clip(hook, 80)}。` : "";
  const captionBudget = IDEA_SEED_MAX_LENGTH - head.length - hookPart.length - "原文案：".length;
  const captionPart =
    captionBudget >= 20 && post.caption.trim() ? `原文案：${clip(post.caption, captionBudget)}` : "";
  return head + hookPart + captionPart;
}

/** 从爆款库点“参考它创作”时取这句话。 */
export async function getViralIdeaSeed(
  db: Db,
  actor: Actor,
  postId: string,
): Promise<{ postId: string; text: string }> {
  requireScope(actor, "viral:read");
  const post = await getViralPost(db, actor, postId);
  return { postId: post.id, text: viralIdeaSeed(post, post.breakdown) };
}
