// instaHub 导出文件的读取与整理。只认它文档（docs/schema.md）里写明的产物，只读不写：
//   out/posts.jsonl        合并去重后的全部帖子
//   out/comments.jsonl     合并去重后的评论（含评论区展开列表与预览评论；这里自动剔除帖子自身的 caption 回声）
//   out/rank.json          爆款榜单（带名次和互动总分），文案被截到 300 字以内
//   out/hot_manifest.json  下载清单（条目和榜单同构），每次下载整体重写
//   media/                 已下载的图片和视频，文件名以帖子 id 开头
// 同一条帖子会在几份文件里各出现一次、完整程度不同，这里按帖子 id 并成一条。
// 名次只认最近的那一份榜单或下载清单：两份都是“当时的前 N 名”，旧的一份上的名次已经过时。
// 只负责把外部格式整理成内部记录；入库、合并和权限规则在 service.ts。

import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { DomainError, type ViralPlatform, viralPlatforms } from "@geo-platform/shared";

interface RawRecord {
  [key: string]: unknown;
}

export interface ParsedViralPost {
  platform: ViralPlatform;
  externalId: string;
  permalink: string | null;
  shortcode: string | null;
  postType: string;
  productType: string;
  ownerExternalId: string | null;
  ownerUsername: string;
  caption: string;
  publishedAt: Date | null;
  videoDurationMs: number | null;
  width: number | null;
  height: number | null;
  /** 采集工具取不到的计数是 null，不是 0 */
  likeCount: number | null;
  commentCount: number | null;
  repostCount: number | null;
  shareCount: number | null;
  saveCount: number | null;
  playCount: number | null;
  /** 互动总分，采集工具按它自己的权重算的 */
  score: number | null;
  hotRank: number | null;
  /** 在浏览哪些目标时采到的，如 #travel、search:街拍 */
  sources: string[];
  /** 采集工具记下的采集时间（手机本地时间，形如 2026-12-07 17:52:02），原样保存 */
  capturedAtText: string;
  /** 采集时看到的视频尺寸；下载下来的视频按这个尺寸登记 */
  videoWidth: number | null;
  videoHeight: number | null;
  /**
   * 只有下载好的文件、几份文件里都没有资料的帖子（例如采集工具重置过数据）：
   * 没有作者、文案和互动数，只留下载好的图片和视频。
   */
  mediaOnly: boolean;
}

export interface ParsedMediaFile {
  /** 属于哪条帖子（帖子 id） */
  postId: string;
  /** media/ 下的文件名，不带路径 */
  name: string;
  kind: "image" | "video";
  sortOrder: number;
  mimeType: string;
}

export interface ParsedViralComment {
  /** 归属到的帖子 externalId（已与 posts 里的 externalId 对齐） */
  postExternalId: string;
  platform: ViralPlatform;
  externalId: string;
  parentExternalId: string | null;
  authorExternalId: string | null;
  authorUsername: string;
  isAuthorReply: boolean;
  ipLocation: string | null;
  text: string;
  likeCount: number | null;
  replyCount: number | null;
  commentedAt: Date | null;
  /** 原文是否带采集搜索词高亮标记（如 #Plaud[搜索高亮]#） */
  highlightMatched: boolean;
  capturedAtText: string;
}

export interface InstaHubExport {
  dir: string;
  posts: ParsedViralPost[];
  /** 按帖子 id 分组的已下载媒体 */
  media: Map<string, ParsedMediaFile[]>;
  /** 按帖子 externalId 分组的真实评论（已过滤空文本与 IG caption 子树回声） */
  comments: Map<string, ParsedViralComment[]>;
  /** 三份文件合并去重后的记录数，加上只有下载文件的帖子 */
  read: number;
  /** 广告、纯媒体桩这类不进库的记录数 */
  skipped: number;
}

/**
 * 解析 JSON 时把超出安全整数范围的整数原样取成字符串。
 * Instagram 的帖子 id 是 19 位整数，交给 JavaScript 的 Number 会被舍入，之后就对不上媒体文件名里的 id 了。
 * JSON.parse 给修订函数的第三个参数带着这个值的原始文本，用它取回原文。
 */
export function parseJsonLossless(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      return context?.source ?? String(value);
    }
    return value;
  });
}

/** 尺寸：采集工具给不出时写的是 0，按未知处理。 */
function positiveOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/** 互动计数：采集工具用 -1 表示“接口没给”，其余非负整数照收，别的写法都当未知。 */
export function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 几份记录里第一个非空的文字 */
function firstText(records: RawRecord[], key: string): string {
  for (const record of records) {
    const value = textOf(record[key]);
    if (value) return value;
  }
  return "";
}

/** 帖子的去重键：id，没有时退用短码。数字和字符串两种写法统一成字符串。 */
function postKey(record: RawRecord): string {
  const { id } = record;
  if (typeof id === "string" && id.trim()) return id.trim();
  if (typeof id === "number") return String(id);
  return textOf(record.shortcode);
}

function maxOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

interface SourcedRecord {
  record: RawRecord;
  /** 这份记录上的名次算不算数：只有最近的那一份榜单或下载清单上的才算 */
  rankCounts: boolean;
}

/**
 * 同一条帖子的几份记录并成一条：计数取较大值，文案留最长的，来源标签并起来；
 * 名次取算数的那几份里最好的，互动总分只要有就留着（上过榜的帖子即使不再带名次，也还是爆款）。
 */
function mergeRecords(key: string, entries: SourcedRecord[]): ParsedViralPost {
  const records = entries.map((entry) => entry.record);
  let caption = "";
  const sources: string[] = [];
  let score: number | null = null;
  let hotRank: number | null = null;
  let capturedAt = "";
  const counts = {
    like_count: null as number | null,
    comment_count: null as number | null,
    repost_count: null as number | null,
    share_count: null as number | null,
    save_count: null as number | null,
    play_count: null as number | null,
  };
  let videoDurationMs: number | null = null;
  for (const { record, rankCounts } of entries) {
    // 榜单上的文案被截短了，所以取最长的那一份
    const recordCaption = textOf(record.caption);
    if (recordCaption.length > caption.length) caption = recordCaption;
    if (Array.isArray(record.via)) {
      for (const tag of record.via) {
        const label = textOf(tag);
        if (label && !sources.includes(label)) sources.push(label);
      }
    }
    if (rankCounts) {
      const rank = countOf(record.rank);
      if (rank !== null && (hotRank === null || rank < hotRank)) hotRank = rank;
    }
    if (typeof record.engagement === "number" && Number.isFinite(record.engagement)) {
      score = maxOf(score, record.engagement);
    }
    capturedAt = [capturedAt, textOf(record.captured_at)].sort().pop() ?? "";
    for (const field of Object.keys(counts) as (keyof typeof counts)[]) {
      counts[field] = maxOf(counts[field], countOf(record[field]));
    }
    const duration = record.video_duration;
    if (typeof duration === "number" && duration > 0) {
      videoDurationMs = maxOf(videoDurationMs, Math.round(duration * 1000));
    }
  }

  const takenAt = records.find((record) => typeof record.taken_at === "number" && record.taken_at > 0);
  const permalink = records
    .map((record) => textOf(record.permalink))
    .find((value) => /^https?:\/\//i.test(value));
  const ownerExternalId = records.find(
    (record) => typeof record.owner_id === "string" || typeof record.owner_id === "number",
  )?.owner_id;

  return {
    // 记录里没写平台的（例如旧版只在 rank.json 里的帖子）按 Instagram 记，不能记成“其他”。
    platform: resolvePlatform(records),
    externalId: key,
    permalink: permalink ?? null,
    shortcode: firstText(records, "shortcode") || null,
    postType: firstText(records, "post_type").toUpperCase() || "TEXT",
    productType: firstText(records, "product_type"),
    ownerExternalId: ownerExternalId === undefined ? null : String(ownerExternalId),
    ownerUsername: firstText(records, "owner_username"),
    caption,
    publishedAt: typeof takenAt?.taken_at === "number" ? new Date(takenAt.taken_at * 1000) : null,
    videoDurationMs,
    width: records.map((record) => positiveOf(record.original_width)).find((value) => value !== null) ?? null,
    height:
      records.map((record) => positiveOf(record.original_height)).find((value) => value !== null) ?? null,
    likeCount: counts.like_count,
    commentCount: counts.comment_count,
    repostCount: counts.repost_count,
    shareCount: counts.share_count,
    saveCount: counts.save_count,
    playCount: counts.play_count,
    score,
    hotRank,
    sources,
    capturedAtText: capturedAt,
    videoWidth:
      records.map((record) => positiveOf(record.video_width)).find((value) => value !== null) ?? null,
    videoHeight:
      records.map((record) => positiveOf(record.video_height)).find((value) => value !== null) ?? null,
    mediaOnly: false,
  };
}

function resolvePlatform(records: RawRecord[]): ViralPlatform {
  const raw = firstText(records, "platform").toLowerCase() || "instagram";
  const declared =
    raw === "twitter"
      ? "x"
      : raw === "xhs"
        ? "xiaohongshu"
        : raw === "yt"
          ? "youtube"
          : raw === "rd"
            ? "reddit"
            : raw === "ks"
              ? "kickstarter"
              : raw;
  return ((viralPlatforms as readonly string[]).includes(declared) ? declared : "other") as ViralPlatform;
}

/** 只有下载文件的帖子：资料一概未知（计数是 null，不是 0），类型按下载下来的是不是视频算。 */
function mediaOnlyPost(
  key: string,
  files: ParsedMediaFile[],
  platform: ViralPlatform = "instagram",
): ParsedViralPost {
  return {
    platform,
    externalId: key,
    permalink: null,
    shortcode: null,
    postType: files.some((file) => file.kind === "video") ? "VIDEO" : "IMAGE",
    productType: "",
    ownerExternalId: null,
    ownerUsername: "",
    caption: "",
    publishedAt: null,
    videoDurationMs: null,
    width: null,
    height: null,
    likeCount: null,
    commentCount: null,
    repostCount: null,
    shareCount: null,
    saveCount: null,
    playCount: null,
    score: null,
    hotRank: null,
    sources: [],
    capturedAtText: "",
    videoWidth: null,
    videoHeight: null,
    mediaOnly: true,
  };
}

/** 一份榜单里最晚的采集时间（形如 2026-12-07 21:39:42，按字面就能比先后）；没有记录时为空串。 */
function latestCapturedAt(items: RawRecord[]): string {
  return items.reduce(
    (latest, item) =>
      // biome-ignore lint/complexity/useMathMinMax: 这里比的是时间字符串，不是数字
      textOf(item.captured_at) > latest ? textOf(item.captured_at) : latest,
    "",
  );
}

/**
 * 媒体文件名：{帖子 id}_{img 或 vid}{序号}_{内容哈希前 10 位}.{扩展名}。
 * 早期版本没有 img / vid 这一段，只有序号。帖子 id 自己也可能带下划线（Pando 通道的 id 是“帖子_作者”），
 * 所以按“结尾是下划线加 10 位十六进制”认出哈希，再往前剥掉序号，剩下的整段都是帖子 id。
 */
const MEDIA_NAME = /^(.+?)_(?:img|vid)?(\d+)_[0-9a-f]{10}\.([A-Za-z0-9]+)$/;

const MIME_BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** 从文件名里认出它属于哪条帖子；不是 instaHub 下载的媒体、或是不认识的格式，返回 null。 */
export function parseMediaName(name: string): ParsedMediaFile | null {
  const match = MEDIA_NAME.exec(name);
  const mimeType = match ? MIME_BY_EXTENSION[(match[3] ?? "").toLowerCase()] : undefined;
  if (!match || !mimeType) return null;
  return {
    postId: match[1] ?? "",
    name,
    sortOrder: Number(match[2]),
    mimeType,
    kind: mimeType.startsWith("video/") ? "video" : "image",
  };
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** 榜单和下载清单是可选的：没有就只是没有名次和总分。 */
async function readOptionalItems(dir: string, relative: string, command: string): Promise<RawRecord[]> {
  const text = await readText(path.join(dir, relative));
  if (text === null) return [];
  let value: unknown;
  try {
    value = parseJsonLossless(text);
  } catch {
    throw new DomainError(
      "VALIDATION",
      `${relative} 不是合法的 JSON，可能是还没写完：请在 instaHub 里重新执行 ${command} 后再导入`,
    );
  }
  const items = Array.isArray(value) ? value : (value as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? (items.filter(isRecord) as RawRecord[]) : [];
}

function isRecord(value: unknown): value is RawRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SEARCH_HIGHLIGHT_TAG = /#([^#[\]\n]{1,60})\[搜索高亮\]#/g;

function cleanCommentText(raw: string): { text: string; highlightMatched: boolean } {
  let highlightMatched = false;
  const cleaned = raw
    .replace(SEARCH_HIGHLIGHT_TAG, (_whole, inner: string) => {
      highlightMatched = true;
      return inner;
    })
    .trim();
  return { text: cleaned, highlightMatched };
}

function compactText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function idStringOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/**
 * 判断一条 comments.jsonl 记录是否其实是 Instagram 被动流里的帖子自身 caption 回声：
 * 1. comment_id 以 _caption 结尾，或来自 pando/media/<pk>（docs/schema.md 注明 Pando 记录是 caption 子树）；
 * 2. 文本与所属帖子的 caption 完全一致（或长文案前 40 字一致且出自作者本人/匿名网格节点）；
 * 3. 非评论接口（不含 comment）且无点赞/回复计数（均为 -1），同时出自作者本人或无用户名。
 */
function isCaptionEcho(
  record: RawRecord,
  cleanedText: string,
  likeCount: number | null,
  replyCount: number | null,
  authorUsername: string,
  authorExternalId: string | null,
  isAuthor: boolean,
  post: ParsedViralPost,
): boolean {
  const rawCommentId = idStringOf(record.comment_id);
  if (rawCommentId.endsWith("_caption")) return true;
  const endpoint = textOf(record.endpoint).toLowerCase();
  if (endpoint.startsWith("pando/media/")) return true;

  const normComment = compactText(cleanedText);
  const normCaption = compactText(post.caption);
  if (normCaption) {
    if (normComment === normCaption) return true;
    const prefixLen = Math.min(40, normCaption.length, normComment.length);
    if (
      prefixLen >= 24 &&
      normComment.slice(0, prefixLen) === normCaption.slice(0, prefixLen) &&
      (isAuthor || !authorUsername)
    ) {
      return true;
    }
  }

  if (
    !endpoint.includes("comment") &&
    likeCount === null &&
    replyCount === null &&
    (isAuthor || (!authorUsername && !authorExternalId))
  ) {
    return true;
  }
  return false;
}

/** 解析可选的 out/comments.jsonl，归属到本次导出的帖子并去重合并。 */
async function readOptionalComments(
  dir: string,
  posts: ParsedViralPost[],
): Promise<Map<string, ParsedViralComment[]>> {
  const result = new Map<string, ParsedViralComment[]>();
  const commentsText = await readText(path.join(dir, "out", "comments.jsonl"));
  if (commentsText === null || posts.length === 0) return result;

  const byPlatformAndId = new Map<string, ParsedViralPost>();
  const byExactId = new Map<string, ParsedViralPost>();
  const byBaseId = new Map<string, ParsedViralPost>();
  for (const post of posts) {
    byPlatformAndId.set(`${post.platform}:${post.externalId}`, post);
    if (!byExactId.has(post.externalId)) byExactId.set(post.externalId, post);
    const base = post.externalId.split("_")[0] ?? post.externalId;
    if (base && !byBaseId.has(`${post.platform}:${base}`)) {
      byBaseId.set(`${post.platform}:${base}`, post);
    }
    if (base && !byBaseId.has(base)) {
      byBaseId.set(base, post);
    }
  }

  const deduped = new Map<string, ParsedViralComment>();
  for (const line of commentsText.split("\n")) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = parseJsonLossless(line);
    } catch {
      continue;
    }
    if (!isRecord(raw)) continue;

    const mediaId = idStringOf(raw.media_id);
    if (!mediaId) continue;
    const platform = resolvePlatform([raw]);
    const baseMediaId = mediaId.split("_")[0] ?? mediaId;
    const post =
      byPlatformAndId.get(`${platform}:${mediaId}`) ??
      byExactId.get(mediaId) ??
      byBaseId.get(`${platform}:${baseMediaId}`) ??
      byBaseId.get(baseMediaId);
    if (!post) continue;

    const { text: cleanedText, highlightMatched } = cleanCommentText(textOf(raw.text));
    if (!cleanedText) continue;

    const authorUsername = textOf(raw.username);
    const authorExternalId = idStringOf(raw.user_id) || null;
    const likeCount = countOf(raw.like_count);
    const replyCount = countOf(raw.reply_count);
    const isAuthorReply = Boolean(
      raw.is_author_reply === true ||
        (authorUsername &&
          post.ownerUsername &&
          authorUsername.toLowerCase() === post.ownerUsername.toLowerCase()) ||
        (authorExternalId && post.ownerExternalId && authorExternalId === post.ownerExternalId),
    );

    if (
      isCaptionEcho(
        raw,
        cleanedText,
        likeCount,
        replyCount,
        authorUsername,
        authorExternalId,
        isAuthorReply,
        post,
      )
    ) {
      continue;
    }

    const rawCommentId = idStringOf(raw.comment_id);
    const externalId =
      rawCommentId ||
      `hash_${createHash("sha1")
        .update(`${post.externalId}|${authorExternalId ?? authorUsername}|${cleanedText}`)
        .digest("hex")
        .slice(0, 16)}`;
    const parentExternalId = idStringOf(raw.parent_comment_id) || null;
    const ipLocation = textOf(raw.ip_location) || null;
    const createdAtSec = typeof raw.created_at === "number" && raw.created_at > 0 ? raw.created_at : null;
    const commentedAt = createdAtSec !== null ? new Date(createdAtSec * 1000) : null;
    const capturedAtText = textOf(raw.captured_at);

    const dedupeKey = `${post.platform}:${post.externalId}:${externalId}`;
    const prev = deduped.get(dedupeKey);
    if (!prev) {
      deduped.set(dedupeKey, {
        postExternalId: post.externalId,
        platform: post.platform,
        externalId,
        parentExternalId,
        authorExternalId,
        authorUsername,
        isAuthorReply,
        ipLocation,
        text: cleanedText,
        likeCount,
        replyCount,
        commentedAt,
        highlightMatched,
        capturedAtText,
      });
    } else {
      deduped.set(dedupeKey, {
        ...prev,
        parentExternalId: prev.parentExternalId ?? parentExternalId,
        authorExternalId: prev.authorExternalId ?? authorExternalId,
        authorUsername: prev.authorUsername || authorUsername,
        isAuthorReply: prev.isAuthorReply || isAuthorReply,
        ipLocation: prev.ipLocation ?? ipLocation,
        text: cleanedText.length > prev.text.length ? cleanedText : prev.text,
        likeCount: maxOf(prev.likeCount, likeCount),
        replyCount: maxOf(prev.replyCount, replyCount),
        commentedAt: prev.commentedAt ?? commentedAt,
        highlightMatched: prev.highlightMatched || highlightMatched,
        // biome-ignore lint/complexity/useMathMinMax: 时间字符串按字典序取较晚的一次
        capturedAtText: capturedAtText > prev.capturedAtText ? capturedAtText : prev.capturedAtText,
      });
    }
  }

  for (const item of deduped.values()) {
    const list = result.get(item.postExternalId);
    if (list) list.push(item);
    else result.set(item.postExternalId, [item]);
  }
  return result;
}

/**
 * 只读读取已导出目录下 out/comments.jsonl 中属于指定单条帖子的真实评论。
 * 供运营在手机打开原帖评论区并经 instaHub 导出后，快速拉取该帖最新回传评论，无需重扫全量媒体。
 */
export async function readInstaHubPostComments(
  dir: string,
  target: Pick<ParsedViralPost, "platform" | "externalId" | "ownerUsername" | "ownerExternalId" | "caption">,
): Promise<ParsedViralComment[]> {
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) {
    throw new DomainError("VALIDATION", "管理员配置的数据来源目录不存在，请先检查 instaHub 的 pc 目录配置");
  }
  const commentsFile = path.join(dir, "out", "comments.jsonl");
  const fileInfo = await stat(commentsFile).catch(() => null);
  if (!fileInfo?.isFile()) {
    throw new DomainError(
      "VALIDATION",
      "采集导出目录下还没有 out/comments.jsonl：请先在手机打开该帖评论区，并在 instaHub 执行 sync 与 export 后再点同步",
    );
  }
  const stub: ParsedViralPost = {
    ...target,
    permalink: null,
    shortcode: null,
    postType: "TEXT",
    productType: "",
    publishedAt: null,
    videoDurationMs: null,
    width: null,
    height: null,
    likeCount: null,
    commentCount: null,
    repostCount: null,
    shareCount: null,
    saveCount: null,
    playCount: null,
    score: null,
    hotRank: null,
    sources: [],
    capturedAtText: "",
    videoWidth: null,
    videoHeight: null,
    mediaOnly: false,
  };
  const grouped = await readOptionalComments(dir, [stub]);
  return grouped.get(target.externalId) ?? [];
}

/** 读出一份导出。目录不存在、缺文件或文件损坏时，抛出一句员工能照着做的说明（VALIDATION）。 */
export async function readInstaHubExport(dir: string): Promise<InstaHubExport> {
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) {
    throw new DomainError("VALIDATION", "数据来源目录不存在，请检查路径");
  }

  // posts.jsonl 必须有，它是全部帖子的底。
  const postsText = await readText(path.join(dir, "out", "posts.jsonl"));
  if (postsText === null) {
    throw new DomainError(
      "VALIDATION",
      "目录里没有 out/posts.jsonl。请确认填的是 instaHub 的 pc 目录（里面有 out 和 media），并先执行一次 export",
    );
  }

  const grouped = new Map<string, SourcedRecord[]>();
  const collect = (record: RawRecord, rankCounts = false): void => {
    const key = postKey(record);
    if (!key) return;
    const list = grouped.get(key);
    const entry = { record, rankCounts };
    if (list) list.push(entry);
    else grouped.set(key, [entry]);
  };

  // 读的时候工具可能正在写：残缺的行跳过不算错，但一行都读不出就是文件有问题。
  let lines = 0;
  let parsed = 0;
  for (const line of postsText.split("\n")) {
    if (!line.trim()) continue;
    lines += 1;
    try {
      const value = parseJsonLossless(line);
      if (isRecord(value)) {
        parsed += 1;
        collect(value);
      }
    } catch {
      // 残缺的一行：忽略
    }
  }
  if (lines > 0 && parsed === 0) {
    throw new DomainError("VALIDATION", "out/posts.jsonl 读不出内容，可能还没导出完：请稍后再试");
  }
  // 名次只认最近的那一份：采集工具每次排名或下载都会整体重排，旧的一份上的名次已经过时。
  // 旧榜单上的帖子仍然是爆款（留着互动总分），只是不再带名次。两份一样新时算榜单的。
  const rankItems = await readOptionalItems(dir, "out/rank.json", "rank");
  const manifestItems = await readOptionalItems(dir, "out/hot_manifest.json", "download");
  const manifestWins = latestCapturedAt(manifestItems) > latestCapturedAt(rankItems);
  for (const item of rankItems) collect(item, !manifestWins);
  for (const item of manifestItems) collect(item, manifestWins);

  // 媒体目录里只有 instaHub 下载的文件才认：靠文件名的格式，不靠清单（清单可能是另一次筛选留下的）。
  const media = new Map<string, ParsedMediaFile[]>();
  for (const name of await readdir(path.join(dir, "media")).catch(() => [])) {
    if (name.startsWith(".")) continue;
    const parsedFile = parseMediaName(name);
    if (!parsedFile) continue;
    const list = media.get(parsedFile.postId);
    if (list) list.push(parsedFile);
    else media.set(parsedFile.postId, [parsedFile]);
  }

  const posts: ParsedViralPost[] = [];
  let skipped = 0;
  for (const [key, entries] of grouped) {
    // 广告不是自然跑出来的爆款，不进库。
    if (entries.some((entry) => entry.record.is_ad === true)) {
      skipped += 1;
      continue;
    }
    // 没有作者的“纯媒体桩”只用来补媒体地址，不进库；除非这条帖子下载过文件，那就把文件留下来。
    if (
      !firstText(
        entries.map((entry) => entry.record),
        "owner_username",
      )
    ) {
      if (!media.has(key)) {
        skipped += 1;
        continue;
      }
      posts.push(
        mediaOnlyPost(key, media.get(key) ?? [], resolvePlatform(entries.map((entry) => entry.record))),
      );
      continue;
    }
    posts.push(mergeRecords(key, entries));
  }
  // 下载过、但几份文件里都没有资料的帖子（例如采集工具重置过数据）：也进库，至少还能看。
  let orphans = 0;
  for (const [key, files] of media) {
    if (grouped.has(key)) continue;
    orphans += 1;
    posts.push(mediaOnlyPost(key, files));
  }

  const comments = await readOptionalComments(dir, posts);

  return { dir, posts, media, comments, read: grouped.size + orphans, skipped };
}

/** 读一个媒体文件的内容。路径由上面读目录的结果拼出来，不来自请求。 */
export function readMediaFile(dir: string, name: string): Promise<Buffer> {
  return readFile(path.join(dir, "media", name));
}
