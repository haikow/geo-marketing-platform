// 爆款库：导入 instaHub 采集到的帖子，在工作台里查看、拆解，并带着参考进入创作。
// 帖子是全公司共享的资料，谁导入的都算公司的；导入和归档是受控操作。
// 拆解各记各的（PRD 4.4“本人业务记录读取、编辑及确认”），互相看不到。
// 爆款帖子只作参考：它不进授权素材库，发布前检查也不会碰到它。

import path from "node:path";
import { viralConfig } from "@geo-platform/config";
import {
  brandTable,
  creatorTable,
  type Db,
  keywordTable,
  productTable,
  type Tx,
  viralBreakdownTable,
  viralCommentTable,
  viralImportBatchTable,
  viralMediaTable,
  viralPostTable,
} from "@geo-platform/db";
import {
  type ContentFormat,
  DomainError,
  listViralPostsQuery,
  VIRAL_PLATFORM_LABELS,
  type ViralBreakdownInput,
  type ViralCommentBadge,
  type ViralCommentInsightOutput,
  type ViralPlatform,
  viralArchiveInput,
  viralBreakdownInput,
  viralImportInput,
  viralPostCommentSyncInput,
  viralPostPhoneCollectInput,
  viralSourceDirInput,
  viralUrlIngestInput,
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
import { withUsbPhoneLock } from "../usb-phone-lock.ts";
import { isUniqueViolation, parseInput, recordId } from "../validate.ts";
import {
  type InstaHubExport,
  type ParsedViralPost,
  readInstaHubExport,
  readInstaHubPostComments,
  readMediaFile,
} from "./instahub.ts";
import {
  defaultViralPhoneCollector,
  defaultViralUrlIngestor,
  detectViralUrlTarget,
  type ViralPhoneCollector,
  type ViralUrlIngestor,
} from "./phone-collector.ts";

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
export const IDEA_SEED_MAX_LENGTH = 480;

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
  /** Hydrogen 或本人整理的我方产品改编建议 */
  suggestion: string;
  /** 可直接点选进入“AI 创建”的原创切入角度 */
  suggestedAngles: string[];
  /** 最近一次辅助拆解的模型名称；纯人工拆解为 null */
  analyzedByModel: string | null;
  updatedAt: Date;
}

export type ViralCommentInsightView = ViralCommentInsightOutput & {
  instruction: string;
  model: string;
  analyzedAt: string;
};

export interface ViralPhoneDirectView {
  /** 手机扫码一键唤起对应平台原生 App 或网页的地址 */
  qrTargetUrl: string;
  /** 浏览器可打开的原帖链接 */
  webUrl: string | null;
  /** USB 连接采集手机时，在 instaHub/pc 目录一键执行的单帖直达采评与导出命令 */
  instaHubCommand: string;
  /** 面向运营的简短操作说明 */
  guide: string;
}

export interface ViralPostCommentSyncResult {
  syncedCount: number;
  totalComments: number;
  post: ViralPostView;
}

export interface ViralPostPhoneCollectResult extends ViralPostCommentSyncResult {
  openedTarget: string;
  commentSheetOpened: boolean;
  newDeviceComments: number;
  phoneSummary: string;
}

export interface ViralCommentView {
  id: string;
  externalId: string;
  authorUsername: string;
  isAuthorReply: boolean;
  ipLocation: string | null;
  text: string;
  likeCount: number | null;
  replyCount: number | null;
  commentedAt: Date | null;
  /** 父评论存在时带出回复对象的账号名与原句摘要，还原真实问答语境 */
  replyToUsername: string | null;
  replyToText: string | null;
  /** 由 core 判定的价值标签：高赞、强相关、求购/问价、作者回复 */
  badges: ViralCommentBadge[];
  relevanceScore: number;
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
  /** 已导入库内的真实评论条数（排除帖子自身正文回声） */
  importedCommentCount: number;
  /** 按高赞与强相关综合评分精选的前排评论（最多 6 条），在卡片摘要与详情首屏直接呈现 */
  featuredComments: ViralCommentView[];
  /** 已导入的真实评论列表（按综合价值与点赞量降序，最多返回 60 条供详情查看全部） */
  comments: ViralCommentView[];
  /** 手机一键直达该帖链接（扫码或 USB 手机命令）的元信息 */
  phoneDirect: ViralPhoneDirectView;
  /** 作者当前登记的粉丝数；未登记时为 null */
  creatorFollowers: number | null;
  /** 低粉爆款倍数（播粉比或折算赞粉比 / 高藏赞比）；无法估算时为 null */
  lowFollowerRatio: number | null;
  /** 是否属于低粉爆款（小号靠选题与内容结构跑出超额互动，值得重点拆解复刻） */
  isLowFollowerViral: boolean;
  /** 是否带有明显的商业转化或求购钩子（挂车/外链/关键词评论领链接/评论区高频求购） */
  hasCommerceCta: boolean;
  /** 命中的转化钩子信号标签，供卡片与详情页直接展示 */
  commerceCtaSignals: string[];
  /** 本人针对该帖评论区下达指令后由 Hydrogen 生成的评论洞察报告；未分析过为 null */
  commentInsight: ViralCommentInsightView | null;
  /** 我的拆解；没写过为 null */
  breakdown: ViralBreakdownView | null;
}

export interface ViralCounts {
  hot: number;
  video: number;
  withComments: number;
  lowFollowerViral: number;
  withCommerceCta: number;
  all: number;
  archived: number;
  creators: number;
}

export interface ViralUrlIngestResult {
  post: ViralPostView;
  created: boolean;
  mediaCopied: number;
  commentsImported: number;
  creatorId: string | null;
  summary: string;
}

export interface ViralFunnelBucket {
  key: string;
  label: string;
  totalPosts: number;
  lowFollowerViralCount: number;
  lowFollowerViralRate: number;
  commerceCtaCount: number;
  withVideoCount: number;
  creatorsCount: number;
}

export interface ViralFunnelReport {
  generatedAt: Date;
  totalActivePosts: number;
  lowFollowerViralPosts: number;
  lowFollowerViralRate: number;
  commerceCtaPosts: number;
  totalCreators: number;
  claimedOrContactedCreators: number;
  declinedCreators: number;
  byPlatform: ViralFunnelBucket[];
  bySource: ViralFunnelBucket[];
  /** 抓取满 3 条仍 0 低粉爆款且 0 转化钩子的低效词/来源，提醒运营及时淘汰换词 */
  zeroYieldSources: ViralFunnelBucket[];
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
  /** 这次同步入库的有效评论条数 */
  commentsImported: number;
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
    commentsImported: counts.commentsImported ?? 0,
    creatorsCreated: counts.creatorsCreated ?? 0,
    unranked: counts.unranked ?? 0,
    hotWithoutVideo: counts.hotWithoutVideo ?? 0,
  };
}

/** 页面上“上一次导入”显示的那一批全量导入；单帖评论局部同步不覆盖这里。 */
export async function lastViralImport(db: Db): Promise<ViralImportResult | null> {
  const [row] = await db
    .select()
    .from(viralImportBatchTable)
    .where(eq(viralImportBatchTable.source, "instahub"))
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

function defaultCreatorProfileUrl(
  platform: ViralPlatform,
  username: string,
  externalId: string | null = null,
): string | null {
  if (platform === "xiaohongshu") {
    return externalId ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(externalId)}` : null;
  }
  if (platform === "youtube") {
    const clean = username.replace(/^@/, "").trim();
    if (clean && !/\s/.test(clean) && !/^UC[A-Za-z0-9_-]{22}$/.test(clean)) {
      return `https://www.youtube.com/@${encodeURIComponent(clean)}`;
    }
    if (externalId?.startsWith("UC")) {
      return `https://www.youtube.com/channel/${encodeURIComponent(externalId)}`;
    }
    return null;
  }
  if (platform === "kickstarter") {
    const clean = username.trim();
    if (clean && !/\s/.test(clean)) {
      return `https://www.kickstarter.com/profile/${encodeURIComponent(clean)}`;
    }
    return externalId ? `https://www.kickstarter.com/profile/${encodeURIComponent(externalId)}` : null;
  }
  if (!username) return null;
  if (platform === "reddit") {
    const clean = username.replace(/^u\//i, "").trim();
    if (!clean || clean === "[deleted]" || clean.toLowerCase() === "automoderator") return null;
    return `https://www.reddit.com/user/${encodeURIComponent(clean)}/`;
  }
  if (platform === "tiktok") return `https://www.tiktok.com/@${encodeURIComponent(username)}`;
  if (platform === "instagram") return `https://www.instagram.com/${encodeURIComponent(username)}/`;
  if (platform === "x") return `https://x.com/${encodeURIComponent(username)}`;
  return null;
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
  const profileUrl = defaultCreatorProfileUrl(post.platform, post.ownerUsername, post.ownerExternalId);
  const [existing] = await tx
    .select()
    .from(creatorTable)
    .where(and(eq(creatorTable.platform, post.platform), eq(creatorTable.handleKey, handleKey)))
    .limit(1);
  if (existing) {
    const patch: Partial<typeof creatorTable.$inferInsert> = {};
    if (!existing.externalId && post.ownerExternalId) patch.externalId = post.ownerExternalId;
    if (!existing.profileUrl && profileUrl) patch.profileUrl = profileUrl;
    if (Object.keys(patch).length > 0) {
      await tx
        .update(creatorTable)
        .set({ ...patch, updatedAt: now })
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
      profileUrl,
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
    // 名次和总分不保留旧的：榜单是最近一次排名的结果，下了榜就不该再显示成爆款；
    // 但若这次只是 media/ 目录里的遗留裸文件（如单平台导出另一平台时），不覆盖库里已有的榜单名次。
    score: post.mediaOnly ? existing.score : post.score,
    hotRank: post.mediaOnly ? existing.hotRank : post.hotRank,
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
        commentsImported: 0,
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
        counts.commentsImported += await attachComments(tx, exported, postId, post, now);
      }

      // 上一版榜单上、这次两份榜单里都没有的帖子不再算爆款：按本次导出覆盖的平台分别清掉名次和总分，
      // 这样单独导出 --platform tiktok 时不会误清 Instagram 的爆款名次；双端同时导出时两端各自对齐最新榜单。
      const importedPlatforms = [
        ...new Set(exported.posts.filter((post) => !post.mediaOnly).map((post) => post.platform)),
      ];
      let unrankedTotal = 0;
      for (const plat of importedPlatforms.length > 0 ? importedPlatforms : (["instagram"] as const)) {
        const stillHot = exported.posts
          .filter((post) => post.platform === plat && (post.hotRank !== null || post.score !== null))
          .map((post) => post.externalId);
        const unranked = await tx
          .update(viralPostTable)
          .set({ hotRank: null, score: null })
          .where(
            and(
              eq(viralPostTable.platform, plat),
              or(isNotNull(viralPostTable.hotRank), isNotNull(viralPostTable.score)),
              stillHot.length === 0 ? undefined : notInArray(viralPostTable.externalId, stillHot),
            ),
          )
          .returning({ id: viralPostTable.id });
        unrankedTotal += unranked.length;
      }
      counts.unranked = unrankedTotal;

      // 爆款里的视频帖还没下载视频的（Instagram / TikTok / X / 小红书 / YouTube 均由 instaHub 采集）：这里不替采集工具下载，只提醒管理员。
      const withoutVideo = await tx
        .select({ total: count() })
        .from(viralPostTable)
        .where(
          and(
            inArray(viralPostTable.platform, ["instagram", "tiktok", "x", "xiaohongshu", "youtube"]),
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

/** 幂等同步某条帖子已采集的真实评论：同 externalId 更新更高点赞/回复数与更完整正文，不重复插入。 */
async function attachComments(
  tx: Tx,
  exported: Pick<InstaHubExport, "comments">,
  postId: string,
  post: Pick<ParsedViralPost, "externalId">,
  now: Date,
): Promise<number> {
  const items = exported.comments.get(post.externalId);
  if (!items || items.length === 0) return 0;

  const existingRows = await tx.select().from(viralCommentTable).where(eq(viralCommentTable.postId, postId));
  const existingByExt = new Map(existingRows.map((row) => [row.externalId, row]));
  const maxCount = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

  for (const item of items) {
    const prev = existingByExt.get(item.externalId);
    if (!prev) {
      await tx.insert(viralCommentTable).values({
        postId,
        externalId: item.externalId,
        parentExternalId: item.parentExternalId,
        authorExternalId: item.authorExternalId,
        authorUsername: item.authorUsername,
        isAuthorReply: item.isAuthorReply,
        ipLocation: item.ipLocation,
        text: item.text,
        likeCount: item.likeCount,
        replyCount: item.replyCount,
        commentedAt: item.commentedAt,
        highlightMatched: item.highlightMatched,
        capturedAtText: item.capturedAtText,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await tx
        .update(viralCommentTable)
        .set({
          parentExternalId: prev.parentExternalId ?? item.parentExternalId,
          authorExternalId: prev.authorExternalId ?? item.authorExternalId,
          authorUsername: prev.authorUsername || item.authorUsername,
          isAuthorReply: prev.isAuthorReply || item.isAuthorReply,
          ipLocation: prev.ipLocation ?? item.ipLocation,
          text: item.text.length > prev.text.length ? item.text : prev.text,
          likeCount: maxCount(prev.likeCount, item.likeCount),
          replyCount: maxCount(prev.replyCount, item.replyCount),
          commentedAt: prev.commentedAt ?? item.commentedAt,
          highlightMatched: prev.highlightMatched || item.highlightMatched,
          capturedAtText:
            // biome-ignore lint/complexity/useMathMinMax: 时间字符串按字面比较先后
            item.capturedAtText > prev.capturedAtText ? item.capturedAtText : prev.capturedAtText,
          updatedAt: now,
        })
        .where(eq(viralCommentTable.id, prev.id));
    }
  }
  return items.length;
}

// ───── 查看与拆解 ─────

const BREAKDOWN_FIELDS = ["hook", "structure", "rhythm", "visual", "bgm", "note", "suggestion"] as const;

type MediaRow = typeof viralMediaTable.$inferSelect;
type BreakdownRow = typeof viralBreakdownTable.$inferSelect;
type CommentRow = typeof viralCommentTable.$inferSelect;

const BUYING_INTENT_RE =
  /\b(how much|price|pricing|cost|where\s+(?:can\s+i\s+|to\s+)?(?:buy|get|order)|link\b|discount|promo\s*code|shipping|ship\s+to|pre-?order|in\s+stock|release\s+date|when\s+.*\b(?:out|launch|drop|available))\b|(多少钱|什么价|价格|价位|怎么买|在哪.{0,6}买|哪里.{0,6}买|求链接|有链接|购买|下单|什么时候.{0,4}上|啥时候.{0,4}上|上架|发售|申请内测|内测|预订|预售)/i;

const PRODUCT_RELEVANCE_RE =
  /\b(app|ios|iphone|android|battery|charge|charging|mic|microphone|record|recording|recorder|transcrib|summary|summarize|bluetooth|privacy|wear|wearable|pendant|necklace|pin|hands-?free|offline|language|accurate|accuracy|noise|led|weight|plaud|limitless|humane)\b|(电池|续航|充电|功耗|低功耗|录音|收音|降噪|麦克风|转写|识别|纪要|总结|配套\s*app|手机|蓝牙|导出|云端|内存|储存|存储|隐私|窃听|合法|指示灯|佩戴|项链|吊坠|耳环|轻便|语言|英文|日文|意大利语|准确率|对比|区别|快捷启动|plaud|飞书|钉钉|讯飞)/i;

function clipCommentText(value: string, max: number): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length > max ? `${compact.slice(0, Math.max(max - 1, 0))}…` : compact;
}

/** 去掉表情、标点与 @提及 后的有效文字长度，用于压低纯表情/纯打卡水评。 */
function substantiveCharCount(text: string): number {
  const stripped = text
    .replace(/@[\w.]+/g, "")
    .replace(/#[\w\u4e00-\u9fa5]+/g, "")
    .replace(/\[[^\]]{1,8}R?\]/g, "")
    .replace(/[\p{P}\p{S}\p{Z}\s]/gu, "");
  return [...stripped].length;
}

function sourcePhrasesOf(sources: string[], catalogTerms: string[]): string[] {
  const out = new Set<string>();
  for (const term of catalogTerms) {
    const clean = term.trim().toLowerCase();
    if (clean.length >= 2) out.add(clean);
  }
  for (const src of sources) {
    const clean = src
      .replace(/^search:/i, "")
      .replace(/^[#@]/, "")
      .trim()
      .toLowerCase();
    if (clean.length >= 2) {
      out.add(clean);
      for (const token of clean.split(/\s+/)) {
        if (token.length >= 3) out.add(token);
      }
    }
  }
  return [...out];
}

/**
 * 对单条帖子的已导入评论统一打标签与排序（高赞 / 强相关 / 求购问价 / 作者回复）：
 * - 高赞（top_liked）：点赞 ≥ 10，或位居该帖点赞前 3 名且点赞 ≥ 2；
 * - 求购/问价（buying_intent）：价格、购买渠道、上架时间、内测申请等高转化意图；
 * - 强相关（high_relevance）：命中平台搜索词高亮、我方产品词库/采集来源词、功能痛点词或实质性提问；
 * - 作者回复（author_reply）：原帖博主本人的答疑或补充，若所回复的父评论为强相关/求购，自动联动提权保留问答上下文。
 */
export function rankAndTagComments(
  rows: CommentRow[],
  post: Pick<PostRow, "sources">,
  catalogTerms: string[] = [],
): { featured: ViralCommentView[]; all: ViralCommentView[] } {
  if (rows.length === 0) return { featured: [], all: [] };

  const byExternalId = new Map(rows.map((r) => [r.externalId, r]));
  const phrases = sourcePhrasesOf(post.sources, catalogTerms);

  // 计算点赞正数评论的名次（前 3 名且赞数 ≥ 2 也归入该帖相对高赞）
  const likedSorted = [...rows]
    .filter((r) => (r.likeCount ?? 0) > 0)
    .sort((a, b) => (b.likeCount ?? 0) - (a.likeCount ?? 0));
  const likedRankById = new Map<string, number>();
  likedSorted.forEach((r, idx) => {
    likedRankById.set(r.id, idx + 1);
  });

  const parentSignalByExt = new Map<string, boolean>();
  const interim = rows.map((row) => {
    const lower = row.text.toLowerCase();
    const subLen = substantiveCharCount(row.text);
    const hasQuestion = (row.text.includes("?") || row.text.includes("？")) && subLen >= 5;
    const isBuying = BUYING_INTENT_RE.test(row.text);
    const hitsPhrase = phrases.some((p) => lower.includes(p));
    const hitsProduct = PRODUCT_RELEVANCE_RE.test(row.text);
    const isRelevant =
      row.highlightMatched || hitsPhrase || hitsProduct || (hasQuestion && subLen >= 6 && !row.isAuthorReply);

    const likes = row.likeCount ?? 0;
    const replies = row.replyCount ?? 0;
    const likedRank = likedRankById.get(row.id) ?? Number.MAX_SAFE_INTEGER;
    const isTopLiked = likes >= 10 || (likes >= 2 && likedRank <= 3 && subLen >= 2);

    const badges: ViralCommentBadge[] = [];
    if (isTopLiked) badges.push("top_liked");
    if (isBuying) badges.push("buying_intent");
    if (isRelevant) badges.push("high_relevance");
    if (row.isAuthorReply) badges.push("author_reply");

    if (isBuying || isRelevant || isTopLiked) {
      parentSignalByExt.set(row.externalId, true);
    }

    let score = 0;
    if (isBuying) score += 38;
    if (isRelevant) score += 34;
    if (row.highlightMatched) score += 16;
    if (isTopLiked) score += 28;
    if (likes > 0) score += Math.min(45, Math.log2(likes + 1) * 9);
    if (replies > 0) score += Math.min(18, replies * 2.5);
    if (subLen >= 16) score += 8;
    else if (subLen < 2 && likes < 20) score -= 25;

    const parent = row.parentExternalId ? byExternalId.get(row.parentExternalId) : undefined;
    return {
      row,
      badges,
      baseScore: score,
      subLen,
      parent,
    };
  });

  const views: ViralCommentView[] = interim.map(({ row, badges, baseScore, parent }) => {
    let relevanceScore = baseScore;
    if (row.isAuthorReply && row.parentExternalId && parentSignalByExt.get(row.parentExternalId)) {
      relevanceScore += 22;
    }
    return {
      id: row.id,
      externalId: row.externalId,
      authorUsername: row.authorUsername,
      isAuthorReply: row.isAuthorReply,
      ipLocation: row.ipLocation,
      text: row.text,
      likeCount: row.likeCount,
      replyCount: row.replyCount,
      commentedAt: row.commentedAt,
      replyToUsername: parent?.authorUsername || null,
      replyToText: parent ? clipCommentText(parent.text, 56) : null,
      badges,
      relevanceScore: Math.round(relevanceScore * 10) / 10,
    };
  });

  views.sort((a, b) => {
    if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
    const likeDiff = (b.likeCount ?? -1) - (a.likeCount ?? -1);
    if (likeDiff !== 0) return likeDiff;
    const replyDiff = (b.replyCount ?? -1) - (a.replyCount ?? -1);
    if (replyDiff !== 0) return replyDiff;
    return (b.commentedAt?.getTime() ?? 0) - (a.commentedAt?.getTime() ?? 0);
  });

  // 精选列表：优先取带价值标签（高赞 / 强相关 / 求购 / 作者答疑）的评论；若均无标签则兜底取有实质文字的前 3 条
  const badged = views.filter((v) => v.badges.length > 0 && substantiveCharCount(v.text) >= 2);
  const featured =
    badged.length > 0
      ? badged.slice(0, 6)
      : views.filter((v) => substantiveCharCount(v.text) >= 4).slice(0, 3);

  return {
    featured,
    all: views.slice(0, 60),
  };
}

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

function hasBreakdownContent(row: BreakdownRow): boolean {
  if (BREAKDOWN_FIELDS.some((field) => row[field].trim() !== "")) return true;
  return Array.isArray(row.suggestedAngles) && row.suggestedAngles.length > 0;
}

function breakdownView(row: BreakdownRow): ViralBreakdownView | null {
  if (!hasBreakdownContent(row)) return null;
  return {
    hook: row.hook,
    structure: row.structure,
    rhythm: row.rhythm,
    visual: row.visual,
    bgm: row.bgm,
    note: row.note,
    suggestion: row.suggestion,
    suggestedAngles: Array.isArray(row.suggestedAngles) ? row.suggestedAngles : [],
    analyzedByModel: row.analyzedByModel ?? null,
    updatedAt: row.updatedAt,
  };
}

/** 为单条帖子生成“手机一键直达原帖采评并回传”的扫码地址与 instaHub 单帖命令（仅生成指引，服务端不主动抓取）。 */
export function buildViralPhoneDirect(
  row: Pick<PostRow, "platform" | "externalId" | "shortcode" | "permalink" | "ownerUsername">,
): ViralPhoneDirectView {
  const plat = row.platform as ViralPlatform;
  const cleanLink = row.permalink && /^https?:\/\//i.test(row.permalink) ? row.permalink : null;
  if (plat === "xiaohongshu") {
    const webUrl =
      cleanLink ?? (row.externalId ? `https://www.xiaohongshu.com/explore/${row.externalId}` : null);
    const qrTargetUrl = row.externalId ? `xhsdiscover://item/${row.externalId}` : (webUrl ?? "");
    const instaHubCommand = row.externalId
      ? `python3 instahub.py browse --platform xiaohongshu --target "note:${row.externalId}" --screens 4 --open-comments && python3 instahub.py export`
      : "";
    return {
      qrTargetUrl,
      webUrl,
      instaHubCommand,
      guide:
        "用采集手机扫码（或执行下方命令）直达小红书笔记并下滑展开评论区，完成后执行 sync & export 回传。",
    };
  }
  if (plat === "instagram") {
    const webUrl = cleanLink ?? (row.shortcode ? `https://www.instagram.com/p/${row.shortcode}/` : null);
    return {
      qrTargetUrl: webUrl ?? "",
      webUrl,
      instaHubCommand: webUrl
        ? `python3 instahub.py browse --platform instagram --target "${webUrl}" --screens 2 --open-comments && python3 instahub.py export`
        : "",
      guide:
        "用采集手机扫码（或执行下方命令）直达 Instagram 帖子并点开评论图标加载列表，再执行 sync & export 回传。",
    };
  }
  if (plat === "tiktok") {
    const webUrl =
      cleanLink ??
      (row.ownerUsername && row.externalId
        ? `https://www.tiktok.com/@${row.ownerUsername}/video/${row.externalId}`
        : null);
    return {
      qrTargetUrl: webUrl ?? "",
      webUrl,
      instaHubCommand: webUrl
        ? `python3 instahub.py browse --platform tiktok --target "${webUrl}" --screens 1 && python3 instahub.py export`
        : "",
      guide:
        "用采集手机扫码（或执行下方命令）直达 TikTok 视频并点开评论抽屉下滑加载，再执行 sync & export 回传。",
    };
  }
  if (plat === "x") {
    const webUrl =
      cleanLink ??
      (row.ownerUsername && row.externalId
        ? `https://x.com/${row.ownerUsername}/status/${row.externalId}`
        : null);
    return {
      qrTargetUrl: webUrl ?? "",
      webUrl,
      instaHubCommand: webUrl
        ? `python3 instahub.py browse --platform x --target "${webUrl}" --screens 3 && python3 instahub.py export`
        : "",
      guide: "用采集手机扫码（或执行下方命令）直达 X 推文详情并下滑回复区，再执行 sync & export 回传。",
    };
  }
  if (plat === "youtube") {
    const webUrl = cleanLink ?? (row.externalId ? `https://www.youtube.com/watch?v=${row.externalId}` : null);
    return {
      qrTargetUrl: webUrl ?? "",
      webUrl,
      instaHubCommand: row.externalId
        ? `python3 instahub.py browse --platform youtube --target "watch:${row.externalId}" --screens 2 --open-comments && python3 instahub.py export`
        : "",
      guide: "用采集手机扫码（或执行下方命令）直达 YouTube 视频并展开评论抽屉，再执行 sync & export 回传。",
    };
  }
  if (plat === "reddit") {
    const webUrl =
      cleanLink ?? (row.externalId ? `https://www.reddit.com/comments/${row.externalId}/` : null);
    return {
      qrTargetUrl: webUrl ?? "",
      webUrl,
      instaHubCommand: row.externalId
        ? `python3 instahub.py browse --platform reddit --target "post:${row.externalId}" --open-comments && python3 instahub.py export`
        : "",
      guide: "Reddit 支持纯 PC 免登录直连采集（无需连接手机）：运行下方命令或点一键采评即可拉取完整评论树。",
    };
  }
  if (plat === "kickstarter") {
    const targetRef = cleanLink ?? (row.shortcode ? `slug:${row.shortcode}` : "");
    return {
      qrTargetUrl: cleanLink ?? "",
      webUrl: cleanLink,
      instaHubCommand: targetRef
        ? `python3 instahub.py browse --platform kickstarter --target "${targetRef}" --open-comments && python3 instahub.py export`
        : "",
      guide:
        "Kickstarter 支持纯 PC 借助 agent-browser-cli 采集（无需连接手机）：保持桌面 Chrome 开启即可一键拉取该项目全部留言与发起人回复。",
    };
  }
  return {
    qrTargetUrl: cleanLink ?? "",
    webUrl: cleanLink,
    instaHubCommand: "",
    guide: "用采集手机扫码在对应平台打开原帖并浏览评论区，回传导出后点击同步。",
  };
}

const COMMERCE_KEYWORD_REPLY_RE =
  /\b(comment\s+["'“”]?[a-z0-9_-]{2,14}["'“”]?|drop\s+a?\s*["'“”]?[a-z0-9]{2,10}["'“”]?|dm\s+me\s+["'“”]?[a-z0-9]+)/i;
const COMMERCE_CN_REPLY_HOOK_RE =
  /(评论区.{0,8}(扣|留|发|领|置顶|链接)|留言.{0,6}(发你|链接|同款|资料)|扣\s*[168a-zA-Z]{1,4}\s*(发|领|送)|私信.{0,4}(领|发你|同款))/i;
const COMMERCE_BIO_OR_SHOP_RE =
  /\b(link\s+in\s+bio|bio\s+link|tap\s+the\s+link|shop\s+now|pre-?order|kickstarter|indiegogo|discount\s*code|promo\s*code|amazon\s+find)\b|(左下角|小黄车|购物车|商品橱窗|主页链接|置顶链接|点击链接|早鸟价|众筹)/i;

/**
 * 计算单条帖子的「低粉爆款倍数」与「带货/转化钩子信号」：
 * 1. 若达人已登记粉丝数：粉丝 ≤ 5 万且播粉比 ≥ 2.0（且播放 ≥ 1,500）或赞粉比 ≥ 8%（且点赞 ≥ 120）判定为低粉爆款；
 * 2. 若达人尚未抓到粉丝数：利用小红书/社媒工具属性爆款的强特征——高藏赞比（点赞 ≥ 100 且收藏/点赞 ≥ 0.35）或高评赞比（点赞 ≥ 80 且评论/点赞 ≥ 0.15）兜底识别；
 * 3. 转化钩子同时扫描正文、作者置顶/答疑评论及观众求购评论密度。
 */
export function computeLowFollowerAndCta(
  row: Pick<PostRow, "platform" | "caption" | "likeCount" | "playCount" | "saveCount" | "commentCount">,
  creatorFollowers: number | null,
  rankedComments: ViralCommentView[],
): {
  lowFollowerRatio: number | null;
  isLowFollowerViral: boolean;
  hasCommerceCta: boolean;
  commerceCtaSignals: string[];
} {
  const likes = row.likeCount;
  const plays = row.playCount;
  const saves = row.saveCount;
  const comments = row.commentCount;

  let lowFollowerRatio: number | null = null;
  let isLowFollowerViral = false;

  if (creatorFollowers !== null && creatorFollowers > 0) {
    const denom = Math.max(creatorFollowers, 100);
    const playRatio = plays !== null && plays > 0 ? plays / denom : null;
    const scaledLikeRatio = likes !== null && likes > 0 ? (likes * 12) / denom : null;
    const bestRatio = Math.max(playRatio ?? 0, scaledLikeRatio ?? 0);
    if (bestRatio > 0) {
      lowFollowerRatio = Math.round(bestRatio * 100) / 100;
    }
    if (creatorFollowers <= 50_000) {
      const hitPlay = plays !== null && plays >= Math.max(creatorFollowers * 2, 1500);
      const hitLike = likes !== null && likes >= Math.max(Math.round(creatorFollowers * 0.08), 100);
      isLowFollowerViral = hitPlay || hitLike;
    }
  } else if (likes !== null && likes >= 80) {
    const saveRatio = saves !== null && saves > 0 ? saves / likes : 0;
    const commentRatio = comments !== null && comments > 0 ? comments / likes : 0;
    if (likes >= 100 && saveRatio >= 0.35) {
      lowFollowerRatio = Math.round(saveRatio * 5 * 100) / 100;
      isLowFollowerViral = true;
    } else if (commentRatio >= 0.15) {
      lowFollowerRatio = Math.round(commentRatio * 10 * 100) / 100;
      isLowFollowerViral = true;
    }
  }

  const signals: string[] = [];
  const authorTexts = [row.caption, ...rankedComments.filter((c) => c.isAuthorReply).map((c) => c.text)].join(
    "\n",
  );

  if (COMMERCE_KEYWORD_REPLY_RE.test(authorTexts) || COMMERCE_CN_REPLY_HOOK_RE.test(authorTexts)) {
    signals.push("评论关键词导流");
  }
  if (COMMERCE_BIO_OR_SHOP_RE.test(authorTexts) || row.platform === "kickstarter") {
    signals.push(row.platform === "kickstarter" ? "众筹转化页" : "外链/挂车钩子");
  }
  const buyingComments = rankedComments.filter((c) => c.badges.includes("buying_intent")).length;
  if (buyingComments >= 2 || (buyingComments >= 1 && (likes ?? 0) >= 80)) {
    signals.push(`求购问价×${buyingComments}`);
  }

  return {
    lowFollowerRatio,
    isLowFollowerViral,
    hasCommerceCta: signals.length > 0,
    commerceCtaSignals: signals.slice(0, 3),
  };
}

function postView(
  row: PostRow,
  media: MediaRow[],
  commentRows: CommentRow[],
  breakdown: BreakdownRow | undefined,
  catalogTerms: string[],
  creatorFollowers: number | null,
): ViralPostView {
  const rankedComments = rankAndTagComments(commentRows, row, catalogTerms);
  const viralSignals = computeLowFollowerAndCta(row, creatorFollowers, rankedComments.all);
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
    importedCommentCount: commentRows.length,
    featuredComments: rankedComments.featured,
    comments: rankedComments.all,
    phoneDirect: buildViralPhoneDirect(row),
    creatorFollowers,
    lowFollowerRatio: viralSignals.lowFollowerRatio,
    isLowFollowerViral: viralSignals.isLowFollowerViral,
    hasCommerceCta: viralSignals.hasCommerceCta,
    commerceCtaSignals: viralSignals.commerceCtaSignals,
    commentInsight: breakdown?.commentInsight ?? null,
    breakdown: breakdown ? breakdownView(breakdown) : null,
  };
}

async function loadCatalogTerms(tx: Tx): Promise<string[]> {
  const [keywords, products, brands] = await Promise.all([
    tx.select({ text: keywordTable.text }).from(keywordTable),
    tx.select({ name: productTable.name, model: productTable.model }).from(productTable),
    tx.select({ name: brandTable.name }).from(brandTable),
  ]);
  const terms: string[] = [];
  for (const kw of keywords) terms.push(kw.text);
  for (const p of products) {
    terms.push(p.name, p.model);
  }
  for (const b of brands) terms.push(b.name);
  return terms.filter(Boolean);
}

/** 一次把媒体、评论、作者粉丝数、产品词库和我的拆解取齐，免得列表里每条帖子各查多次。 */
async function loadAttachments(tx: Tx, rows: PostRow[], ownerId: string) {
  if (rows.length === 0) {
    return {
      mediaByPost: new Map<string, MediaRow[]>(),
      commentsByPost: new Map<string, CommentRow[]>(),
      breakdownByPost: new Map<string, BreakdownRow>(),
      followersByCreator: new Map<string, number | null>(),
      catalogTerms: [] as string[],
    };
  }
  const ids = rows.map((row) => row.id);
  const creatorIds = [...new Set(rows.map((row) => row.creatorId).filter((v): v is string => Boolean(v)))];
  const [media, comments, breakdowns, creators, catalogTerms] = await Promise.all([
    tx
      .select()
      .from(viralMediaTable)
      .where(inArray(viralMediaTable.postId, ids))
      .orderBy(asc(viralMediaTable.sortOrder)),
    tx.select().from(viralCommentTable).where(inArray(viralCommentTable.postId, ids)),
    tx
      .select()
      .from(viralBreakdownTable)
      .where(and(inArray(viralBreakdownTable.postId, ids), eq(viralBreakdownTable.ownerId, ownerId))),
    creatorIds.length > 0
      ? tx
          .select({ id: creatorTable.id, followers: creatorTable.followers })
          .from(creatorTable)
          .where(inArray(creatorTable.id, creatorIds))
      : Promise.resolve([]),
    loadCatalogTerms(tx),
  ]);
  const mediaByPost = new Map<string, MediaRow[]>();
  for (const row of media) {
    const list = mediaByPost.get(row.postId);
    if (list) list.push(row);
    else mediaByPost.set(row.postId, [row]);
  }
  const commentsByPost = new Map<string, CommentRow[]>();
  for (const row of comments) {
    const list = commentsByPost.get(row.postId);
    if (list) list.push(row);
    else commentsByPost.set(row.postId, [row]);
  }
  const breakdownByPost = new Map(breakdowns.map((row) => [row.postId, row]));
  const followersByCreator = new Map(creators.map((c) => [c.id, c.followers]));
  return { mediaByPost, commentsByPost, breakdownByPost, followersByCreator, catalogTerms };
}

export async function postViewsOf(tx: Tx, rows: PostRow[], ownerId: string): Promise<ViralPostView[]> {
  const { mediaByPost, commentsByPost, breakdownByPost, followersByCreator, catalogTerms } =
    await loadAttachments(tx, rows, ownerId);
  return rows.map((row) =>
    postView(
      row,
      mediaByPost.get(row.id) ?? [],
      commentsByPost.get(row.id) ?? [],
      breakdownByPost.get(row.id),
      catalogTerms,
      row.creatorId ? (followersByCreator.get(row.creatorId) ?? null) : null,
    ),
  );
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
  const commentTexts = post.comments.map((c) => `${c.authorUsername} ${c.text}`);
  const haystack = [post.ownerUsername, post.caption, ...post.sources, ...commentTexts]
    .join("\n")
    .toLowerCase();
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
      withComments: active.filter((post) => post.importedCommentCount > 0).length,
      lowFollowerViral: active.filter((post) => post.isLowFollowerViral).length,
      withCommerceCta: active.filter((post) => post.hasCommerceCta).length,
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
      (post) =>
        (!query.platform || post.platform === query.platform) &&
        (!query.type || post.postType === query.type) &&
        (!query.hasComments || post.importedCommentCount > 0) &&
        (!query.lowFollowerViral || post.isLowFollowerViral) &&
        (!query.hasCommerceCta || post.hasCommerceCta) &&
        (!needle || matchesQuery(post, needle)),
    );
    if (query.sortBy === "low_follower_ratio") {
      filtered.sort(
        (a, b) =>
          Number(b.isLowFollowerViral) - Number(a.isLowFollowerViral) ||
          (b.lowFollowerRatio ?? -1) - (a.lowFollowerRatio ?? -1) ||
          comparePosts(a, b),
      );
    } else if (query.sortBy === "likes") {
      filtered.sort((a, b) => (b.likeCount ?? -1) - (a.likeCount ?? -1) || comparePosts(a, b));
    } else if (query.sortBy === "recent") {
      filtered.sort(
        (a, b) =>
          (b.publishedAt?.getTime() ?? b.lastImportedAt.getTime()) -
            (a.publishedAt?.getTime() ?? a.lastImportedAt.getTime()) || comparePosts(a, b),
      );
    } else {
      filtered.sort(comparePosts);
    }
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
    const empty =
      BREAKDOWN_FIELDS.every((field) => input[field] === "") && input.suggestedAngles.length === 0;
    if (empty) {
      const [existingBreakdown] = await tx
        .select({ commentInsight: viralBreakdownTable.commentInsight })
        .from(viralBreakdownTable)
        .where(and(eq(viralBreakdownTable.postId, postId), eq(viralBreakdownTable.ownerId, actor.userId)))
        .limit(1);
      if (existingBreakdown?.commentInsight) {
        await tx
          .update(viralBreakdownTable)
          .set({ ...input, analyzedByModel: null, updatedAt: now })
          .where(and(eq(viralBreakdownTable.postId, postId), eq(viralBreakdownTable.ownerId, actor.userId)));
      } else {
        await tx
          .delete(viralBreakdownTable)
          .where(and(eq(viralBreakdownTable.postId, postId), eq(viralBreakdownTable.ownerId, actor.userId)));
      }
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

/**
 * 只读同步单条帖子在采集导出目录（out/comments.jsonl）里最新回传的评论（幂等）。
 * 普通运营（viral:write）在手机端打开该帖评论区并通过 instaHub 回传导出后，可直接在帖子弹窗内拉取该帖评论，
 * 不改动目录配置、不替采集工具去平台抓取。
 */
export async function syncViralPostComments(
  db: Db,
  actor: Actor,
  postId: string,
  raw: unknown,
): Promise<ViralPostCommentSyncResult> {
  requireScope(actor, "viral:write");
  const input = parseInput(viralPostCommentSyncInput, raw);

  const [existingBatch] = await db
    .select()
    .from(viralImportBatchTable)
    .where(eq(viralImportBatchTable.requestId, input.requestId))
    .limit(1);
  if (existingBatch) {
    const post = await getViralPost(db, actor, postId);
    const meta = existingBatch.result as { syncedCount?: number };
    return {
      syncedCount: typeof meta.syncedCount === "number" ? meta.syncedCount : post.importedCommentCount,
      totalComments: post.importedCommentCount,
      post,
    };
  }

  const postRow = await db.transaction((tx) => findPost(tx, postId));
  const source = await db.transaction((tx) => resolveSourceDir(tx));
  if (!source.dir) {
    throw new DomainError(
      "VALIDATION",
      "还没有配置数据来源目录：请先由管理员在页面底部保存 instaHub 的 pc 目录",
    );
  }

  const parsedComments = await readInstaHubPostComments(source.dir, {
    platform: postRow.platform as ViralPlatform,
    externalId: postRow.externalId,
    ownerUsername: postRow.ownerUsername,
    ownerExternalId: postRow.ownerExternalId,
    caption: postRow.caption,
  });
  const commentsMap = new Map([[postRow.externalId, parsedComments]]);

  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const syncedCount = await attachComments(
        tx,
        { comments: commentsMap },
        postRow.id,
        { externalId: postRow.externalId },
        now,
      );
      const [batch] = await tx
        .insert(viralImportBatchTable)
        .values({
          requestId: input.requestId,
          source: "instahub_post_comments",
          sourceDir: source.dir as string,
          actorId: actor.userId === "system" ? null : actor.userId,
          result: { postId: postRow.id, syncedCount },
          createdAt: now,
        })
        .returning({ id: viralImportBatchTable.id });
      if (batch) {
        await writeAudit(tx, {
          actor,
          objectType: "viral_post",
          objectId: postRow.id,
          action: "viral.comments.sync",
          requestId: input.requestId,
          metadata: { syncedCount },
        });
      }
      const updatedPost = (await postViewsOf(tx, [postRow], actor.userId))[0] as ViralPostView;
      return {
        syncedCount,
        totalComments: updatedPost.importedCommentCount,
        post: updatedPost,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const post = await getViralPost(db, actor, postId);
      return {
        syncedCount: parsedComments.length,
        totalComments: post.importedCommentCount,
        post,
      };
    }
    throw error;
  }
}

/** 读取当前生效的 instaHub 目录（页面保存优先于环境变量），供单帖真机采评与真机发帖共用。 */
export async function resolveConfiguredInstaHubDir(db: Db): Promise<string | null> {
  const source = await db.transaction((tx) => resolveSourceDir(tx));
  return source.dir;
}

/**
 * 页面一键驱动已连接的 USB 采集手机在对应平台打开该条原帖、展开并下滑评论区、
 * 执行增量 sync + export 回传并立即把该帖评论入库（带 requestId 幂等，手机全局互斥防抢屏）。
 */
export async function collectViralPostCommentsOnPhone(
  db: Db,
  actor: Actor,
  postId: string,
  raw: unknown,
  collector: ViralPhoneCollector = defaultViralPhoneCollector,
): Promise<ViralPostPhoneCollectResult> {
  requireScope(actor, "viral:write");
  const input = parseInput(viralPostPhoneCollectInput, raw);

  const [existingBatch] = await db
    .select()
    .from(viralImportBatchTable)
    .where(eq(viralImportBatchTable.requestId, input.requestId))
    .limit(1);
  if (existingBatch) {
    const post = await getViralPost(db, actor, postId);
    const meta = existingBatch.result as {
      syncedCount?: number;
      openedTarget?: string;
      commentSheetOpened?: boolean;
      newDeviceComments?: number;
      phoneSummary?: string;
    };
    return {
      syncedCount: typeof meta.syncedCount === "number" ? meta.syncedCount : post.importedCommentCount,
      totalComments: post.importedCommentCount,
      openedTarget: typeof meta.openedTarget === "string" ? meta.openedTarget : post.phoneDirect.qrTargetUrl,
      commentSheetOpened: Boolean(meta.commentSheetOpened),
      newDeviceComments: typeof meta.newDeviceComments === "number" ? meta.newDeviceComments : 0,
      phoneSummary:
        typeof meta.phoneSummary === "string" ? meta.phoneSummary : "已复用同一请求的手机采评结果",
      post,
    };
  }

  const postRow = await db.transaction((tx) => findPost(tx, postId));
  const sourceDir = await resolveConfiguredInstaHubDir(db);
  if (!sourceDir) {
    throw new DomainError(
      "VALIDATION",
      "还没有配置数据来源目录：请先由管理员在爆款库底部保存 instaHub 的 pc 目录",
    );
  }

  const collected = await withUsbPhoneLock("手机打开原帖采集评论", () =>
    collector({
      instaHubDir: sourceDir,
      platform: postRow.platform as ViralPlatform,
      externalId: postRow.externalId,
      shortcode: postRow.shortcode,
      permalink: postRow.permalink,
      ownerUsername: postRow.ownerUsername,
      postType: postRow.postType,
      screens: input.screens,
    }),
  );

  const parsedComments = await readInstaHubPostComments(sourceDir, {
    platform: postRow.platform as ViralPlatform,
    externalId: postRow.externalId,
    ownerUsername: postRow.ownerUsername,
    ownerExternalId: postRow.ownerExternalId,
    caption: postRow.caption,
  });
  const commentsMap = new Map([[postRow.externalId, parsedComments]]);

  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const syncedCount = await attachComments(
        tx,
        { comments: commentsMap },
        postRow.id,
        { externalId: postRow.externalId },
        now,
      );
      await tx.insert(viralImportBatchTable).values({
        requestId: input.requestId,
        source: "instahub_phone_collect",
        sourceDir,
        actorId: actor.userId === "system" ? null : actor.userId,
        result: {
          postId: postRow.id,
          syncedCount,
          openedTarget: collected.openedTarget,
          commentSheetOpened: collected.commentSheetOpened,
          newDeviceComments: collected.newDeviceComments,
          phoneSummary: collected.summary,
        },
        createdAt: now,
      });
      await writeAudit(tx, {
        actor,
        objectType: "viral_post",
        objectId: postRow.id,
        action: "viral.comments.phone_collect",
        requestId: input.requestId,
        metadata: {
          syncedCount,
          openedTarget: collected.openedTarget,
          commentSheetOpened: collected.commentSheetOpened,
          newDeviceComments: collected.newDeviceComments,
        },
      });
      const updatedPost = (await postViewsOf(tx, [postRow], actor.userId))[0] as ViralPostView;
      return {
        syncedCount,
        totalComments: updatedPost.importedCommentCount,
        openedTarget: collected.openedTarget,
        commentSheetOpened: collected.commentSheetOpened,
        newDeviceComments: collected.newDeviceComments,
        phoneSummary: collected.summary,
        post: updatedPost,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const post = await getViralPost(db, actor, postId);
      return {
        syncedCount: parsedComments.length,
        totalComments: post.importedCommentCount,
        openedTarget: collected.openedTarget,
        commentSheetOpened: collected.commentSheetOpened,
        newDeviceComments: collected.newDeviceComments,
        phoneSummary: collected.summary,
        post,
      };
    }
    throw error;
  }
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

export interface ViralIdeaSeedOptions {
  angleIndex?: number;
  insightIdeaIndex?: number;
  commentId?: string;
  commentText?: string;
  format?: ContentFormat;
}

export interface ViralIdeaSeedView {
  postId: string;
  text: string;
  recommendedFormat: ContentFormat;
}

/**
 * “参考它创作”带进创作入口的一句话：优先带上选中的评论区真实痛点/提问、原创切入角度、Hydrogen/本人拆解及我方改编建议，
 * 未拆解时兜底摘要高赞/强相关评论与原文案。它只是题材，成稿仍然是“待确认”的 AI 稿，要由员工确认后才会发布。
 */
export function viralIdeaSeed(
  post: Pick<ViralPostView, "platform" | "ownerUsername" | "caption" | "mediaOnly"> & {
    featuredComments?: Pick<ViralCommentView, "id" | "text" | "badges">[];
    commentInsight?: Pick<ViralCommentInsightView, "contentIdeas"> | null;
  },
  breakdown:
    | Pick<ViralBreakdownView, "hook" | "structure" | "note" | "suggestion" | "suggestedAngles">
    | Pick<ViralBreakdownView, "hook">
    | null,
  options: ViralIdeaSeedOptions = {},
): string {
  const platform = VIRAL_PLATFORM_LABELS[post.platform];
  const head = post.mediaOnly
    ? `参考 ${platform} 上的一条内容（采集工具里已经没有它的资料，只剩下载好的图片或视频），写一篇我们自己的原创内容，不要照搬原文。`
    : `参考 ${platform} 上 @${post.ownerUsername} 这条爆款内容的选题角度，写一篇我们自己的原创内容，不要照搬原文。`;
  const clip = (value: string, max: number) => {
    const compact = value.replace(/\s+/g, " ").trim();
    return compact.length > max ? `${compact.slice(0, Math.max(max - 1, 0))}…` : compact;
  };

  const full =
    breakdown && "suggestion" in breakdown
      ? breakdown
      : breakdown
        ? { hook: breakdown.hook, structure: "", note: "", suggestion: "", suggestedAngles: [] }
        : null;

  const pickedAngle =
    options.angleIndex !== undefined &&
    full &&
    options.angleIndex >= 0 &&
    options.angleIndex < full.suggestedAngles.length
      ? (full.suggestedAngles[options.angleIndex]?.trim() ?? "")
      : "";
  const pickedInsightIdea =
    options.insightIdeaIndex !== undefined &&
    post.commentInsight &&
    options.insightIdeaIndex >= 0 &&
    options.insightIdeaIndex < post.commentInsight.contentIdeas.length
      ? (post.commentInsight.contentIdeas[options.insightIdeaIndex]?.trim() ?? "")
      : "";

  const pickedComment =
    options.commentText?.trim() ||
    post.featuredComments?.find((c) => options.commentId && c.id === options.commentId)?.text.trim() ||
    "";
  const topAudienceSignal =
    !pickedComment && post.featuredComments && post.featuredComments.length > 0
      ? post.featuredComments
          .filter((c) => c.badges.length > 0)
          .slice(0, 2)
          .map((c) => clip(c.text, 55))
          .join(" / ")
      : "";

  const parts: string[] = [head];
  const appendPart = (prefix: string, raw: string, maxPartLen: number) => {
    const cleaned = raw.trim();
    if (!cleaned) return;
    const currentLen = parts.join("").length;
    const budget = IDEA_SEED_MAX_LENGTH - currentLen - prefix.length - 1;
    if (budget < 16) return;
    parts.push(`${prefix}${clip(cleaned, Math.min(maxPartLen, budget))}。`);
  };

  if (pickedInsightIdea) appendPart("评论洞察回应选题：", pickedInsightIdea, 140);
  if (pickedComment) appendPart("回应评论区用户真实痛点/提问：", pickedComment, 130);
  if (pickedAngle) appendPart("选定切入角度：", pickedAngle, 130);
  if (full?.hook) appendPart("开头钩子：", full.hook, 90);
  if (full?.structure) appendPart("结构借鉴：", full.structure, 80);
  if (full?.suggestion) appendPart("改编重点：", full.suggestion, 110);
  else if (full?.note) appendPart("可用之处：", full.note, 90);
  if (topAudienceSignal) appendPart("评论区高赞关注点：", topAudienceSignal, 100);

  const currentLen = parts.join("").length;
  const captionBudget = IDEA_SEED_MAX_LENGTH - currentLen - "原文案：".length;
  if (captionBudget >= 20 && post.caption.trim()) {
    parts.push(`原文案：${clip(post.caption, captionBudget)}`);
  }
  return parts.join("");
}

/** 从爆款库点“参考它创作”、推荐切入角度或某条高赞/强相关评论时取创作想法与推荐形态。 */
export async function getViralIdeaSeed(
  db: Db,
  actor: Actor,
  postId: string,
  options: ViralIdeaSeedOptions = {},
): Promise<ViralIdeaSeedView> {
  requireScope(actor, "viral:read");
  const post = await getViralPost(db, actor, postId);
  const matchedComment = options.commentId
    ? post.comments.find((item) => item.id === options.commentId)
    : undefined;
  const hasVideo = post.postType === "VIDEO" || post.media.some((item) => item.kind === "video");
  const recommendedFormat: ContentFormat = options.format ?? (hasVideo ? "short_video" : "image_post");
  return {
    postId: post.id,
    text: viralIdeaSeed(post, post.breakdown, {
      ...options,
      commentText: options.commentText ?? matchedComment?.text,
    }),
    recommendedFormat,
  };
}

const PC_DIRECT_PLATFORMS = new Set<ViralPlatform>(["reddit", "kickstarter"]);

/**
 * 粘贴单帖链接秒抓无水印原片/图片 + 真实评论并自动沉淀作者进达人候选池（带 requestId 幂等）。
 * 普通有 viral:write 权限的运营即可使用，无需手动跑命令行与全量导入。
 */
export async function ingestViralUrl(
  db: Db,
  store: AssetStore | null,
  actor: Actor,
  raw: unknown,
  ingestor: ViralUrlIngestor = defaultViralUrlIngestor,
): Promise<ViralUrlIngestResult> {
  requireScope(actor, "viral:write");
  const input = parseInput(viralUrlIngestInput, raw);

  const [done] = await db
    .select()
    .from(viralImportBatchTable)
    .where(eq(viralImportBatchTable.requestId, input.requestId))
    .limit(1);
  if (done) {
    const meta = done.result as {
      postId?: string;
      created?: boolean;
      mediaCopied?: number;
      commentsImported?: number;
      creatorId?: string | null;
      summary?: string;
    };
    if (meta.postId) {
      const post = await getViralPost(db, actor, meta.postId);
      return {
        post,
        created: Boolean(meta.created),
        mediaCopied: meta.mediaCopied ?? 0,
        commentsImported: meta.commentsImported ?? 0,
        creatorId: meta.creatorId ?? post.creatorId,
        summary: meta.summary ?? "已复用同一请求的单链入库结果",
      };
    }
  }

  const detected = detectViralUrlTarget(input.url);
  const sourceDir = await resolveConfiguredInstaHubDir(db);
  if (!sourceDir) {
    throw new DomainError(
      "VALIDATION",
      "还没有配置数据来源目录：请先由管理员在爆款库底部保存 instaHub 的 pc 目录",
    );
  }

  const runIngest = () =>
    ingestor({
      instaHubDir: sourceDir,
      platform: detected.platform,
      url: input.url,
      targetSpec: detected.targetSpec,
      externalIdHint: detected.externalIdHint,
      openComments: input.openComments,
      downloadMedia: input.downloadMedia,
    });

  const ingested = PC_DIRECT_PLATFORMS.has(detected.platform)
    ? await runIngest()
    : await withUsbPhoneLock("手机打开单帖链接抓取原片与评论", runIngest);

  const exported = await readInstaHubExport(sourceDir);
  const candidates = exported.posts.filter((p) => p.platform === detected.platform && !p.mediaOnly);
  const hint = (ingested.externalIdHint ?? detected.externalIdHint ?? "").toLowerCase();
  const cleanUrl = input.url.split("?")[0]?.replace(/\/+$/, "").toLowerCase() ?? "";

  let matched =
    (hint
      ? candidates.find(
          (p) =>
            p.externalId.toLowerCase() === hint ||
            (p.shortcode?.toLowerCase() ?? "") === hint ||
            (p.permalink?.toLowerCase().includes(hint) ?? false),
        )
      : undefined) ??
    (cleanUrl
      ? candidates.find(
          (p) => (p.permalink?.split("?")[0]?.replace(/\/+$/, "").toLowerCase() ?? "") === cleanUrl,
        )
      : undefined);

  if (!matched && candidates.length > 0) {
    matched = [...candidates].sort((a, b) => b.capturedAtText.localeCompare(a.capturedAtText))[0];
  }
  if (!matched) {
    throw new DomainError(
      "CONFLICT",
      `采集工具已完成打开动作，但在导出记录中暂未找到匹配的 ${VIRAL_PLATFORM_LABELS[detected.platform]} 帖子，请确认链接可公开访问后重试`,
    );
  }
  const targetPost = matched;

  return db.transaction(async (tx) => {
    const now = new Date();
    const creator = await ensureCreator(tx, targetPost, actor.userId, now);
    const existing = await findExistingPost(tx, targetPost);
    let postId: string;
    let created = false;
    if (existing) {
      postId = existing.id;
      await tx
        .update(viralPostTable)
        .set({
          ...mergedValues(existing, targetPost, creator.id, now),
          // 运营主动粘贴入库的单帖默认移入可见爆款池（至少保留基础互动总分避免被过滤掉）
          score: existing.score ?? targetPost.score ?? Math.max(1, targetPost.likeCount ?? 1),
        })
        .where(eq(viralPostTable.id, existing.id));
    } else {
      const [row] = await tx
        .insert(viralPostTable)
        .values({
          platform: targetPost.platform,
          externalId: targetPost.externalId,
          permalink: targetPost.permalink ?? input.url,
          shortcode: targetPost.shortcode,
          postType: targetPost.postType,
          productType: targetPost.productType,
          ownerExternalId: targetPost.ownerExternalId,
          ownerUsername: targetPost.ownerUsername,
          creatorId: creator.id,
          caption: targetPost.caption,
          publishedAt: targetPost.publishedAt,
          videoDurationMs: targetPost.videoDurationMs,
          width: targetPost.width,
          height: targetPost.height,
          likeCount: targetPost.likeCount,
          commentCount: targetPost.commentCount,
          repostCount: targetPost.repostCount,
          shareCount: targetPost.shareCount,
          saveCount: targetPost.saveCount,
          playCount: targetPost.playCount,
          score: targetPost.score ?? Math.max(1, targetPost.likeCount ?? 1),
          hotRank: targetPost.hotRank,
          sources: [...new Set([...targetPost.sources, "paste:url"])],
          capturedAtText: targetPost.capturedAtText,
          createdBy: actor.userId,
          createdAt: now,
          lastImportedAt: now,
        })
        .returning({ id: viralPostTable.id });
      if (!row) throw new DomainError("INTERNAL", "单链帖子入库失败");
      postId = row.id;
      created = true;
    }

    const mediaCopied = await attachMedia(tx, store, exported, postId, targetPost);
    const commentsImported = await attachComments(tx, exported, postId, targetPost, now);
    const [savedRow] = await tx.select().from(viralPostTable).where(eq(viralPostTable.id, postId)).limit(1);
    if (!savedRow) throw new DomainError("INTERNAL", "读取入库帖子失败");
    const post = (await postViewsOf(tx, [savedRow], actor.userId))[0] as ViralPostView;

    await tx
      .insert(viralImportBatchTable)
      .values({
        requestId: input.requestId,
        source: "instahub_url_ingest",
        sourceDir,
        actorId: actor.userId === "system" ? null : actor.userId,
        result: {
          postId,
          created,
          mediaCopied,
          commentsImported,
          creatorId: creator.id,
          summary: ingested.summary,
        },
        createdAt: now,
      })
      .onConflictDoNothing({ target: viralImportBatchTable.requestId });

    await writeAudit(tx, {
      actor,
      objectType: "viral_post",
      objectId: postId,
      action: "viral.url_ingest",
      requestId: input.requestId,
      metadata: {
        url: input.url,
        platform: detected.platform,
        created,
        mediaCopied,
        commentsImported,
      },
    });

    return {
      post,
      created,
      mediaCopied,
      commentsImported,
      creatorId: creator.id,
      summary: ingested.summary,
    };
  });
}

/**
 * 渠道与采集词入池转化漏斗统计：汇总各平台与各搜索词/话题标签的抓取量、低粉爆款入池率、转化钩子命中率与沉淀达人数，
 * 自动标出抓取 ≥ 3 条但 0 低粉爆款且 0 转化钩子的低效词供每日淘汰换词。
 */
export async function getViralFunnelReport(db: Db, actor: Actor): Promise<ViralFunnelReport> {
  requireScope(actor, "viral:read");
  return db.transaction(async (tx) => {
    const [rows, creators] = await Promise.all([
      tx.select().from(viralPostTable).where(isNull(viralPostTable.archivedAt)),
      tx
        .select({
          id: creatorTable.id,
          platform: creatorTable.platform,
          ownerId: creatorTable.ownerId,
          status: creatorTable.status,
        })
        .from(creatorTable),
    ]);
    const views = await postViewsOf(tx, rows, actor.userId);

    const makeAccum = (key: string, label: string) => ({
      key,
      label,
      totalPosts: 0,
      lowFollowerViralCount: 0,
      commerceCtaCount: 0,
      withVideoCount: 0,
      creatorSet: new Set<string>(),
    });

    const platMap = new Map<string, ReturnType<typeof makeAccum>>();
    const srcMap = new Map<string, ReturnType<typeof makeAccum>>();

    for (const post of views) {
      const pLabel = VIRAL_PLATFORM_LABELS[post.platform] ?? post.platform;
      let pBucket = platMap.get(post.platform);
      if (!pBucket) {
        pBucket = makeAccum(post.platform, pLabel);
        platMap.set(post.platform, pBucket);
      }
      pBucket.totalPosts += 1;
      if (post.isLowFollowerViral) pBucket.lowFollowerViralCount += 1;
      if (post.hasCommerceCta) pBucket.commerceCtaCount += 1;
      if (post.media.some((m) => m.kind === "video")) pBucket.withVideoCount += 1;
      if (post.creatorId) pBucket.creatorSet.add(post.creatorId);

      const postSources = post.sources.length > 0 ? post.sources : [`${post.platform}:feed`];
      for (const rawSrc of postSources) {
        const cleanSrc = rawSrc.trim();
        if (!cleanSrc) continue;
        const srcKey = `${post.platform}:${cleanSrc}`;
        let sBucket = srcMap.get(srcKey);
        if (!sBucket) {
          sBucket = makeAccum(srcKey, `${pLabel} · ${cleanSrc}`);
          srcMap.set(srcKey, sBucket);
        }
        sBucket.totalPosts += 1;
        if (post.isLowFollowerViral) sBucket.lowFollowerViralCount += 1;
        if (post.hasCommerceCta) sBucket.commerceCtaCount += 1;
        if (post.media.some((m) => m.kind === "video")) sBucket.withVideoCount += 1;
        if (post.creatorId) sBucket.creatorSet.add(post.creatorId);
      }
    }

    const finalize = (b: ReturnType<typeof makeAccum>): ViralFunnelBucket => ({
      key: b.key,
      label: b.label,
      totalPosts: b.totalPosts,
      lowFollowerViralCount: b.lowFollowerViralCount,
      lowFollowerViralRate:
        b.totalPosts > 0 ? Math.round((b.lowFollowerViralCount / b.totalPosts) * 1000) / 10 : 0,
      commerceCtaCount: b.commerceCtaCount,
      withVideoCount: b.withVideoCount,
      creatorsCount: b.creatorSet.size,
    });

    const byPlatform = [...platMap.values()].map(finalize).sort((a, b) => b.totalPosts - a.totalPosts);
    const allSources = [...srcMap.values()]
      .map(finalize)
      .sort(
        (a, b) =>
          b.lowFollowerViralCount - a.lowFollowerViralCount ||
          b.commerceCtaCount - a.commerceCtaCount ||
          b.totalPosts - a.totalPosts,
      );
    const zeroYieldSources = allSources
      .filter((s) => s.totalPosts >= 3 && s.lowFollowerViralCount === 0 && s.commerceCtaCount === 0)
      .sort((a, b) => b.totalPosts - a.totalPosts)
      .slice(0, 15);

    const lowFollowerViralPosts = views.filter((p) => p.isLowFollowerViral).length;
    const commerceCtaPosts = views.filter((p) => p.hasCommerceCta).length;
    const claimedOrContactedCreators = creators.filter(
      (c) => c.status !== "declined" && (c.ownerId !== null || c.status !== "candidate"),
    ).length;
    const declinedCreators = creators.filter((c) => c.status === "declined").length;

    return {
      generatedAt: new Date(),
      totalActivePosts: views.length,
      lowFollowerViralPosts,
      lowFollowerViralRate:
        views.length > 0 ? Math.round((lowFollowerViralPosts / views.length) * 1000) / 10 : 0,
      commerceCtaPosts,
      totalCreators: creators.length,
      claimedOrContactedCreators,
      declinedCreators,
      byPlatform,
      bySource: allSources.slice(0, 25),
      zeroYieldSources,
    };
  });
}
