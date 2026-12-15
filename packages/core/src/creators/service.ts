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
  CREATOR_REJECTION_REASON_LABELS,
  type CreatorEventKind,
  type CreatorRejectionReason,
  type CreatorStatus,
  type CreatorTriageDecision,
  creatorStatuses,
  DomainError,
  type ListCreatorsQuery,
  listCreatorsQuery,
  logCreatorEventInput,
  type TriageCreatorInput,
  triageCreatorInput,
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

export interface CreatorSparklinePoint {
  id: string;
  postType: string;
  caption: string;
  permalink: string | null;
  coverUrl: string | null;
  likeCount: number | null;
  playCount: number | null;
  /** 波动柱状图采用的数值（优先播放量，无播放量时用点赞量） */
  metricValue: number;
  metricKind: "play" | "like";
  /** 是否属于低流量异常帖（播放 < 1,000 或无播放时点赞 < 35），页面标红提醒 */
  isLowTraffic: boolean;
  hasVideo: boolean;
  publishedAt: Date | null;
}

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
  /** 审核台记录的不通过原因标签；未淘汰为 null */
  rejectionReason: CreatorRejectionReason | null;
  /** 已保存的个性化破冰草稿；仅负责人与管理员可见，其余人为 null */
  outreachDraft: string | null;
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
  /** 名下帖子的点赞中位数（比平均数更能过滤单篇爆款幸存者偏差） */
  medianLikeCount: number | null;
  /** 名下帖子的播放中位数 */
  medianPlayCount: number | null;
  /** 近 12 条帖子中低流量（<1000 播放或 <35 赞）的条数 */
  lowTrafficPostCount: number;
  /** 近 12 条帖子的中位数波动柱状图与 12 宫格封面预览数据 */
  recentPostMetrics: CreatorSparklinePoint[];
  /** 基于近期帖子文案、采集标签与简介自动识别的视觉/内容场景标签 */
  visualSceneTags: string[];
  /** 是否疑似官方品牌号/店铺号（外联应避开竞品官方号） */
  isLikelyBrandAccount: boolean;
  /** 综合中位数稳定性、垂类契合度与非品牌号计算的预估通过分数（0~100） */
  preScreenScore: number;
  /** 公开简介中识别出的商务邮箱提示（仅负责人、管理员或未认领审核态可见） */
  extractedEmail: string | null;
  /** 引用该达人真实代表作与场景标签自动生成的个性化破冰邀约草稿 */
  suggestedIcebreaker: string;
}

export interface CreatorTriageResult {
  creator: CreatorView;
  decision: CreatorTriageDecision;
  /** 识别到或登记了邮箱时生成的 mailto: 草稿唤起链接（员工确认后自行发送） */
  mailtoUrl: string | null;
  /** 识别到或登记了邮箱时生成的 Gmail Web 写信草稿链接 */
  gmailComposeUrl: string | null;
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

interface CreatorPostStats {
  coverUrl: string | null;
  medianLikeCount: number | null;
  medianPlayCount: number | null;
  lowTrafficPostCount: number;
  recentPostMetrics: CreatorSparklinePoint[];
  visualSceneTags: string[];
  topPostCaption: string;
}

const SCENE_TAG_RULES: Array<{ tag: string; re: RegExp }> = [
  {
    tag: "会议办公",
    re: /\b(meeting|office|work\s+from|desk\s+setup|zoom|teams|call|minutes)\b|(会议|办公|工位|桌面|开会|职场|纪要)/i,
  },
  {
    tag: "AI录音/转写",
    re: /\b(voice\s+recorder|transcrib|note\s*taking|ai\s+note|summary|plaud|limitless|pendant)\b|(录音|转写|语音转文字|总结|吊坠|录音卡)/i,
  },
  {
    tag: "数码EDC开箱",
    re: /\b(edc|everyday\s+carry|unbox|gadget|tech\s+review|setup|gear)\b|(开箱|数码|测评|好物|装备|极客|硬件)/i,
  },
  {
    tag: "穿戴实测",
    re: /\b(wearable|necklace|pendant|pin|hands-?free|ootd|outfit)\b|(穿戴|项链|佩戴|随身|穿搭|免手持)/i,
  },
  {
    tag: "效率/学习笔记",
    re: /\b(productivity|workflow|study|lecture|adhd|second\s+brain|obsidian|notion)\b|(效率|工作流|学习|课堂|讲座|笔记|复盘)/i,
  },
  {
    tag: "差旅通勤",
    re: /\b(travel|commute|trip|airport|pack\s+with\s+me|on\s+the\s+go)\b|(旅行|差旅|通勤|出差|随身带)/i,
  },
];

const BRAND_ACCOUNT_RE =
  /(?:^|[^a-z0-9])(official|flagship|headquarters|hq|store|shop|inc|corp)(?:$|[^a-z0-9])|(官方|旗舰店|专卖店|品牌方|官方号)/i;
const PUBLIC_EMAIL_RE = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,12})\b/;

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return Math.round((left + right) / 2);
}

function buildIcebreakerDraft(params: {
  platform: ViralPlatform;
  username: string;
  displayName: string;
  sceneTags: string[];
  topPostCaption: string;
}): string {
  const name = params.displayName.trim() || `@${params.username}`;
  const snippet = params.topPostCaption
    .replace(/\s+/g, " ")
    .replace(/#[\w\u4e00-\u9fa5]+/g, "")
    .trim()
    .slice(0, 48);
  const tagText = params.sceneTags.slice(0, 2).join(" / ");
  const isChinese =
    params.platform === "xiaohongshu" ||
    params.platform === "douyin" ||
    /[\u4e00-\u9fa5]/.test(`${params.displayName}${params.topPostCaption}`);

  if (isChinese) {
    const refPart = snippet ? `刚刷到你那条「${snippet}」的内容，` : "很喜欢你近期分享的实测内容，";
    const scenePart = tagText ? `在 ${tagText} 场景下的切入角度特别真实。` : "镜头节奏和痛点切入非常真实。";
    return `Hi ${name}，${refPart}${scenePart}我们正在做 AIGUTTA 随身轻量化 AI 智能吊坠硬件（主打日常无感佩戴与主流手机协同记录），感觉和你的受众非常契合，想寄一台样机给你自由体验实测，方便聊聊合作吗？`;
  }

  const refEn = snippet ? `Just watched your post on "${snippet}" — ` : "Loved your recent content — ";
  const sceneEn = tagText
    ? `your take on everyday workflow & gear really stood out.`
    : `your hands-on storytelling really stood out.`;
  return `Hi ${name}, ${refEn}${sceneEn} We're building the AIGUTTA Pendant (a lightweight everyday wearable designed for effortless hands-free capture with mainstream smartphones). Would love to send you a unit to try out—open to a quick collab chat?`;
}

export function buildOutreachComposeLinks(
  email: string | null,
  username: string,
  draft: string,
): { mailtoUrl: string | null; gmailComposeUrl: string | null } {
  const cleanEmail = email?.trim() ?? "";
  if (!cleanEmail || !PUBLIC_EMAIL_RE.test(cleanEmail)) {
    return { mailtoUrl: null, gmailComposeUrl: null };
  }
  const addr = cleanEmail.match(PUBLIC_EMAIL_RE)?.[1] ?? cleanEmail;
  const isCn = /[\u4e00-\u9fa5]/.test(draft);
  const subject = isCn
    ? `AIGUTTA 智能穿戴硬件体验合作邀约 × @${username}`
    : `Collab Inquiry: AIGUTTA Wearable Pendant × @${username}`;
  const mailtoUrl = `mailto:${encodeURIComponent(addr)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(draft)}`;
  const gmailComposeUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(addr)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(draft)}`;
  return { mailtoUrl, gmailComposeUrl };
}

/** 一次汇总每位达人的最佳封面、近 12 帖中位数波动柱状图、低流量预警与场景标签。 */
async function postStatsByCreator(tx: Tx, rows: CreatorQueryRow[]): Promise<Map<string, CreatorPostStats>> {
  const ids = rows.map((row) => row.creator.id);
  if (ids.length === 0) return new Map();

  const posts = await tx
    .select({
      id: viralPostTable.id,
      creatorId: viralPostTable.creatorId,
      postType: viralPostTable.postType,
      caption: viralPostTable.caption,
      permalink: viralPostTable.permalink,
      likeCount: viralPostTable.likeCount,
      playCount: viralPostTable.playCount,
      hotRank: viralPostTable.hotRank,
      score: viralPostTable.score,
      sources: viralPostTable.sources,
      publishedAt: viralPostTable.publishedAt,
      lastImportedAt: viralPostTable.lastImportedAt,
      externalId: viralPostTable.externalId,
    })
    .from(viralPostTable)
    .where(and(inArray(viralPostTable.creatorId, ids), isNull(viralPostTable.archivedAt)));

  const postIds = posts.map((p) => p.id);
  const mediaRows =
    postIds.length > 0
      ? await tx
          .select({
            postId: viralMediaTable.postId,
            kind: viralMediaTable.kind,
            storageKey: viralMediaTable.storageKey,
            sortOrder: viralMediaTable.sortOrder,
          })
          .from(viralMediaTable)
          .where(inArray(viralMediaTable.postId, postIds))
          .orderBy(asc(viralMediaTable.sortOrder))
      : [];

  const coverOfPost = new Map<string, string>();
  const videoOfPost = new Set<string>();
  for (const m of mediaRows) {
    if (m.kind === "image" && !coverOfPost.has(m.postId)) {
      coverOfPost.set(m.postId, viralMediaUrl(m.storageKey));
    }
    if (m.kind === "video") {
      videoOfPost.add(m.postId);
    }
  }

  const postsByCreator = new Map<string, typeof posts>();
  for (const p of posts) {
    if (!p.creatorId) continue;
    const list = postsByCreator.get(p.creatorId);
    if (list) list.push(p);
    else postsByCreator.set(p.creatorId, [p]);
  }

  const rankOf = (post: (typeof posts)[number]) => post.hotRank ?? Number.MAX_SAFE_INTEGER;
  const result = new Map<string, CreatorPostStats>();

  for (const row of rows) {
    const cid = row.creator.id;
    const cPosts = postsByCreator.get(cid) ?? [];
    const byBest = [...cPosts].sort(
      (a, b) =>
        rankOf(a) - rankOf(b) ||
        (b.score ?? -1) - (a.score ?? -1) ||
        (b.likeCount ?? -1) - (a.likeCount ?? -1) ||
        (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0) ||
        a.externalId.localeCompare(b.externalId),
    );
    const bestPost = byBest[0];
    let bestCover: string | null = null;
    for (const p of byBest) {
      const url = coverOfPost.get(p.id);
      if (url) {
        bestCover = url;
        break;
      }
    }

    // 近 12 帖按发布时间（无发布时间按入库时间）从旧到新排成波动柱状图，最新一帖在最右侧
    const recent12Desc = [...cPosts]
      .sort(
        (a, b) =>
          (b.publishedAt?.getTime() ?? b.lastImportedAt.getTime()) -
            (a.publishedAt?.getTime() ?? a.lastImportedAt.getTime()) ||
          b.externalId.localeCompare(a.externalId),
      )
      .slice(0, 12);
    const recentChrono = [...recent12Desc].reverse();

    const likeVals = recent12Desc.map((p) => p.likeCount).filter((v): v is number => v !== null);
    const playVals = recent12Desc.map((p) => p.playCount).filter((v): v is number => v !== null);
    const medianLikeCount = computeMedian(likeVals);
    const medianPlayCount = computeMedian(playVals);
    const usePlayMetric = playVals.length >= Math.ceil(recent12Desc.length / 2) && playVals.length > 0;

    const recentPostMetrics: CreatorSparklinePoint[] = recentChrono.map((p) => {
      const metricKind: "play" | "like" = usePlayMetric && p.playCount !== null ? "play" : "like";
      const metricValue = metricKind === "play" ? (p.playCount ?? 0) : (p.likeCount ?? 0);
      const isLowTraffic =
        p.playCount !== null ? p.playCount < 1000 : p.likeCount !== null ? p.likeCount < 35 : false;
      return {
        id: p.id,
        postType: p.postType,
        caption: p.caption,
        permalink: p.permalink,
        coverUrl: coverOfPost.get(p.id) ?? null,
        likeCount: p.likeCount,
        playCount: p.playCount,
        metricValue,
        metricKind,
        isLowTraffic,
        hasVideo: p.postType === "VIDEO" || videoOfPost.has(p.id),
        publishedAt: p.publishedAt,
      };
    });

    const lowTrafficPostCount = recentPostMetrics.filter((p) => p.isLowTraffic).length;
    const corpus = [
      row.creator.bio,
      ...row.creator.tags,
      ...recent12Desc.map((p) => `${p.caption}\n${p.sources.join(" ")}`),
    ].join("\n");

    const visualSceneTags: string[] = [...row.creator.tags];
    for (const rule of SCENE_TAG_RULES) {
      if (visualSceneTags.length >= 5) break;
      if (!visualSceneTags.includes(rule.tag) && rule.re.test(corpus)) {
        visualSceneTags.push(rule.tag);
      }
    }

    result.set(cid, {
      coverUrl: bestCover,
      medianLikeCount,
      medianPlayCount,
      lowTrafficPostCount,
      recentPostMetrics,
      visualSceneTags,
      topPostCaption: bestPost?.caption ?? "",
    });
  }
  return result;
}

function toView(row: CreatorQueryRow, actor: Actor, stats: CreatorPostStats | undefined): CreatorView {
  const creator = row.creator;
  const manageable = canManageAs(actor, creator.ownerId);
  const canPreviewUnassigned = manageable || creator.ownerId === null;
  const medianLikeCount = stats?.medianLikeCount ?? null;
  const medianPlayCount = stats?.medianPlayCount ?? null;
  const lowTrafficPostCount = stats?.lowTrafficPostCount ?? 0;
  const recentPostMetrics = stats?.recentPostMetrics ?? [];
  const visualSceneTags = stats?.visualSceneTags ?? creator.tags;
  const isLikelyBrandAccount = BRAND_ACCOUNT_RE.test(
    `${creator.username} ${creator.displayName} ${creator.bio}`,
  );

  let score = 48;
  if (row.hotCount >= 2) score += 16;
  else if (row.hotCount === 1) score += 10;
  if ((medianPlayCount ?? 0) >= 5000 || (medianLikeCount ?? 0) >= 200) score += 18;
  else if ((medianPlayCount ?? 0) >= 1500 || (medianLikeCount ?? 0) >= 60) score += 10;
  if (visualSceneTags.length >= 2) score += 12;
  else if (visualSceneTags.length === 1) score += 6;
  if (creator.followers !== null && creator.followers >= 1000 && creator.followers <= 150_000) {
    score += 8; // 中小垂类腰尾部达人性价比与回复率最高
  }
  if (recentPostMetrics.length >= 3 && lowTrafficPostCount > recentPostMetrics.length / 2) {
    score -= 22;
  } else if (lowTrafficPostCount >= 2) {
    score -= 10;
  }
  if (isLikelyBrandAccount) score -= 30;
  const preScreenScore = Math.max(5, Math.min(98, Math.round(score)));

  const emailMatch = `${creator.bio}\n${manageable ? creator.contact : ""}`.match(PUBLIC_EMAIL_RE);
  const extractedEmail = canPreviewUnassigned ? (emailMatch?.[1] ?? null) : null;

  const suggestedIcebreaker = buildIcebreakerDraft({
    platform: creator.platform as ViralPlatform,
    username: creator.username,
    displayName: creator.displayName,
    sceneTags: visualSceneTags,
    topPostCaption: stats?.topPostCaption ?? "",
  });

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
    rejectionReason: (creator.rejectionReason as CreatorRejectionReason | null) ?? null,
    outreachDraft: manageable ? creator.outreachDraft || null : null,
    source: creator.source,
    createdAt: creator.createdAt,
    updatedAt: creator.updatedAt,
    postCount: row.postCount,
    hotCount: row.hotCount,
    bestRank: row.bestRank,
    bestScore: row.bestScore,
    coverUrl: stats?.coverUrl ?? null,
    medianLikeCount,
    medianPlayCount,
    lowTrafficPostCount,
    recentPostMetrics,
    visualSceneTags,
    isLikelyBrandAccount,
    preScreenScore,
    extractedEmail,
    suggestedIcebreaker,
  };
}

async function viewsOf(tx: Tx, actor: Actor, rows: CreatorQueryRow[]): Promise<CreatorView[]> {
  const statsMap = await postStatsByCreator(tx, rows);
  return rows.map((row) => toView(row, actor, statsMap.get(row.creator.id)));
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
    if (query.platform) conditions.push(eq(creatorTable.platform, query.platform));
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

/**
 * 达人审核台一秒分流（A 通过并认领保存破冰草稿 / D 不通过并记录拒因 / S 待定跳过，带 requestId 幂等）。
 * 系统绝不自动给达人发消息：通过后仅在库内保存破冰草稿，并在有邮箱时返回 mailto/Gmail 草稿链接供人工确认后发送。
 */
export async function triageCreator(
  db: Db,
  actor: Actor,
  creatorId: string,
  raw: unknown,
): Promise<CreatorTriageResult> {
  requireScope(actor, "viral:write");
  const input: TriageCreatorInput = parseInput(triageCreatorInput, raw);

  return db.transaction(async (tx) => {
    const row = await findCreator(tx, creatorId);
    if (row.ownerId !== null && !canManageAs(actor, row.ownerId)) {
      throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
    }

    const [doneEvent] = await tx
      .select()
      .from(creatorEventTable)
      .where(eq(creatorEventTable.requestId, input.requestId))
      .limit(1);
    if (doneEvent) {
      const [view] = await loadDetailViews(tx, actor, [creatorId]);
      if (!view) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
      const draft = view.outreachDraft || view.suggestedIcebreaker;
      const links = buildOutreachComposeLinks(view.contact || view.extractedEmail, view.username, draft);
      return {
        creator: view,
        decision: input.decision,
        ...links,
      };
    }

    const now = new Date();
    if (input.decision === "defer") {
      const [view] = await loadDetailViews(tx, actor, [creatorId]);
      if (!view) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");
      await writeAudit(tx, {
        actor,
        objectType: "creator",
        objectId: creatorId,
        action: "creator.triage.defer",
        requestId: input.requestId,
      });
      return {
        creator: view,
        decision: "defer",
        mailtoUrl: null,
        gmailComposeUrl: null,
      };
    }

    const [beforeView] = await loadDetailViews(tx, actor, [creatorId]);
    if (!beforeView) throw new DomainError("NOT_FOUND", "记录不存在或无权访问");

    const nextOwnerId = row.ownerId ?? actor.userId;
    if (input.decision === "approve") {
      const draft = (input.outreachDraft?.trim() || beforeView.suggestedIcebreaker).slice(0, 1000);
      const nextContact = input.contact !== undefined ? input.contact : row.contact;
      const nextTags =
        input.tags !== undefined
          ? input.tags
          : beforeView.visualSceneTags.length > 0
            ? beforeView.visualSceneTags.slice(0, 8)
            : row.tags;
      const nextStatus: CreatorStatus =
        row.status === "declined" ? "candidate" : (row.status as CreatorStatus);

      await tx
        .update(creatorTable)
        .set({
          ownerId: nextOwnerId,
          status: nextStatus,
          rejectionReason: null,
          outreachDraft: draft,
          contact: nextContact,
          tags: nextTags,
          ...(input.note !== undefined ? { note: input.note } : {}),
          updatedAt: now,
        })
        .where(eq(creatorTable.id, creatorId));

      await tx.insert(creatorEventTable).values({
        creatorId,
        requestId: input.requestId,
        kind: "note",
        text: `审核台通过（预估契合度 ${beforeView.preScreenScore}%）：已认领并准备个性化外联破冰草稿`,
        happenedAt: now,
        fromStatus: row.status,
        toStatus: nextStatus,
        createdBy: actor.userId,
        createdAt: now,
      });

      await writeAudit(tx, {
        actor,
        objectType: "creator",
        objectId: creatorId,
        action: "creator.triage.approve",
        fromStatus: row.status,
        toStatus: nextStatus,
        requestId: input.requestId,
      });

      const [updated] = await loadDetailViews(tx, actor, [creatorId]);
      if (!updated) throw new DomainError("INTERNAL", "读取达人审核结果失败");
      const links = buildOutreachComposeLinks(
        updated.contact || updated.extractedEmail,
        updated.username,
        draft,
      );
      return {
        creator: updated,
        decision: "approve",
        ...links,
      };
    }

    // decision === "decline"
    const reason: CreatorRejectionReason = input.rejectionReason ?? "other";
    const reasonLabel = CREATOR_REJECTION_REASON_LABELS[reason];
    const extraNote = input.note?.trim() ? ` · ${input.note.trim()}` : "";

    await tx
      .update(creatorTable)
      .set({
        ownerId: nextOwnerId,
        status: "declined",
        rejectionReason: reason,
        nextFollowUpDate: null,
        ...(input.note !== undefined ? { note: input.note } : {}),
        updatedAt: now,
      })
      .where(eq(creatorTable.id, creatorId));

    await tx.insert(creatorEventTable).values({
      creatorId,
      requestId: input.requestId,
      kind: "declined",
      text: `审核台淘汰（原因：${reasonLabel}）${extraNote}`,
      happenedAt: now,
      fromStatus: row.status,
      toStatus: "declined",
      createdBy: actor.userId,
      createdAt: now,
    });

    await writeAudit(tx, {
      actor,
      objectType: "creator",
      objectId: creatorId,
      action: "creator.triage.decline",
      fromStatus: row.status,
      toStatus: "declined",
      requestId: input.requestId,
      metadata: { rejectionReason: reason },
    });

    const [updated] = await loadDetailViews(tx, actor, [creatorId]);
    if (!updated) throw new DomainError("INTERNAL", "读取达人淘汰结果失败");
    return {
      creator: updated,
      decision: "decline",
      mailtoUrl: null,
      gmailComposeUrl: null,
    };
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
