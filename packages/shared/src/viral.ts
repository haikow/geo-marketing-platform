// 爆款库与达人库的契约。
// 爆款帖子来自采集工具的导出（目前是 instaHub），只作选题与仿写的参考，不是可以发布的授权素材；
// 达人由爆款作者自动沉淀，也可以手工登记。建联只做记录：系统不自动获取联系方式，也不代发消息。

import { z } from "zod";

const uuid = z.uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD");

/** 帖子的来源平台。instagram、tiktok、x 由 instaHub 采集；其余平台目前支持手工登记达人。 */
export const viralPlatforms = [
  "instagram",
  "x",
  "tiktok",
  "xiaohongshu",
  "douyin",
  "youtube",
  "reddit",
  "kickstarter",
  "other",
] as const;
export type ViralPlatform = (typeof viralPlatforms)[number];
export const VIRAL_PLATFORM_LABELS: Record<ViralPlatform, string> = {
  instagram: "Instagram",
  x: "X",
  tiktok: "TikTok",
  xiaohongshu: "小红书",
  douyin: "抖音",
  youtube: "YouTube",
  reddit: "Reddit",
  kickstarter: "Kickstarter",
  other: "其他",
};

export const viralPostTypes = ["IMAGE", "VIDEO", "CAROUSEL", "TEXT"] as const;
export type ViralPostType = (typeof viralPostTypes)[number];
export const VIRAL_POST_TYPE_LABELS: Record<ViralPostType, string> = {
  IMAGE: "图片",
  VIDEO: "视频",
  CAROUSEL: "轮播",
  TEXT: "文字",
};

/**
 * 数据来源目录：instaHub 的 pc 目录（里面是 out/ 和 media/）。
 * 由管理员保存；也可以先用环境变量 INSTAHUB_DIR，页面保存的值优先。
 */
export const viralSourceDirInput = z.object({
  dir: z.string().trim().min(1, "请填写 instaHub 的导出目录").max(1000, "目录路径最多 1000 个字符"),
});

/**
 * 从 instaHub 导入最新数据。requestId 是幂等键：重复提交返回同一批结果，不会重复处理。
 * dir 只有运维命令可以带（指定本次读取的目录）；页面和接口只用保存好的目录。
 */
export const viralImportInput = z.object({
  requestId: uuid,
  dir: z.string().trim().min(1).max(1000).optional(),
});

/**
 * 从管理员已保存的 instaHub 目录只读同步单条帖子的最新回传评论（out/comments.jsonl）。
 * 供运营在手机打开该帖评论区回传导出后，直接在帖子弹窗内一键拉取最新评论（带 requestId 幂等）。
 */
export const viralPostCommentSyncInput = z.object({
  requestId: uuid,
});
export type ViralPostCommentSyncInput = z.output<typeof viralPostCommentSyncInput>;

/**
 * 在页面点一下直接通过已配置的本机 instaHub 驱动 USB 连接手机打开该条原帖、展开并滑动评论区、
 * 执行 sync + export 回传并同步入库（带 requestId 幂等）。
 */
export const viralPostPhoneCollectInput = z.object({
  requestId: uuid,
  /** 评论抽屉内下滑加载的屏数（默认 3 屏，兼顾高赞/热评覆盖率与响应耗时） */
  screens: z.number().int().min(1).max(8).default(3),
});
export type ViralPostPhoneCollectInput = z.output<typeof viralPostPhoneCollectInput>;

/** 归档（archived 为 true）或恢复一条帖子：与业务无关的帖子收起来，不再出现在默认范围里。 */
export const viralArchiveInput = z.object({ archived: z.boolean() });

/** hot 只看上了爆款榜单的；video 只看带视频的；archived 是已归档的。 */
export const viralListScopes = ["hot", "video", "all", "archived"] as const;
export type ViralListScope = (typeof viralListScopes)[number];

/** 爆款评论的价值标签：由 core 按点赞量、产品词库与购买/痛点意图统一判定。 */
export const viralCommentBadges = ["top_liked", "high_relevance", "buying_intent", "author_reply"] as const;
export type ViralCommentBadge = (typeof viralCommentBadges)[number];
export const VIRAL_COMMENT_BADGE_LABELS: Record<ViralCommentBadge, string> = {
  top_liked: "高赞",
  high_relevance: "强相关",
  buying_intent: "求购/问价",
  author_reply: "作者回复",
};

export const listViralPostsQuery = z.object({
  scope: z.enum(viralListScopes).default("hot"),
  platform: z.enum(viralPlatforms).optional(),
  type: z.enum(viralPostTypes).optional(),
  /** 仅看已采集到真实评论的帖子 */
  hasComments: z.boolean().optional(),
  /** 仅看低粉爆款（小粉丝高赞/高播/高藏赞比，排除纯大号惯性流量） */
  lowFollowerViral: z.boolean().optional(),
  /** 仅看带有转化/求购钩子的帖子（正文含挂车/Comment LINK/求链接或评论区密集求购问价） */
  hasCommerceCta: z.boolean().optional(),
  /** 排序方式：默认按榜单名次，也可按低粉爆款倍数、点赞量或最新时间排 */
  sortBy: z.enum(["rank", "low_follower_ratio", "likes", "recent"]).optional(),
  /** 按作者、文案、来源标签或已采集评论内容搜索 */
  q: z.string().trim().max(100).optional(),
  limit: z.number().int().min(1).max(100).default(24),
  /** 已经看过多少条 */
  cursor: z.number().int().nonnegative().default(0),
});
export type ListViralPostsQuery = z.output<typeof listViralPostsQuery>;

/**
 * 粘贴单条外部帖子/视频链接一键抓取无水印媒体与评论入库，并自动沉淀作者进达人候选池（带 requestId 幂等）。
 * 支持小红书 / Instagram / TikTok / YouTube / X / Reddit / Kickstarter 链接。
 */
export const viralUrlIngestInput = z.object({
  requestId: uuid,
  url: z
    .url({
      error:
        "请粘贴有效的帖子或视频链接（支持小红书 / Instagram / TikTok / YouTube / X / Reddit / Kickstarter）",
    })
    .max(1000, "链接最多 1000 个字符"),
  /** 采集时一并展开评论区拉取真实评论 */
  openComments: z.boolean().default(true),
  /** 采集后立即下载该帖的无水印原片或封面图 */
  downloadMedia: z.boolean().default(true),
});
export type ViralUrlIngestInput = z.output<typeof viralUrlIngestInput>;

/** 拆解的每一项都自由填写；全部留空表示清掉这份拆解。 */
const breakdownField = (label: string) => z.string().trim().max(500, `${label}最多 500 个字符`).default("");

/** 我的拆解：看明白这条内容为什么受欢迎，下次自己写的时候用得上。每人一份，互相看不到。 */
export const viralBreakdownInput = z.object({
  hook: breakdownField("开头钩子"),
  structure: breakdownField("内容结构"),
  rhythm: breakdownField("文案节奏"),
  visual: breakdownField("画面风格"),
  bgm: breakdownField("配乐"),
  note: breakdownField("可用之处"),
  /** Hydrogen 或本人整理的我方产品改编建议 */
  suggestion: z.string().trim().max(1000, "改编建议最多 1000 个字符").default(""),
  /** 可直接带入“AI 创建”的原创切入角度 */
  suggestedAngles: z.array(z.string().trim().min(1).max(200)).max(5).default([]),
});
export type ViralBreakdownInput = z.output<typeof viralBreakdownInput>;

/**
 * 达人的建联状态。候选 → 已邀约 → 已回复 → 合作中；对方拒绝后是已拒绝，不再跟进。
 * 状态由登记的建联记录带着变化，也可以由负责人在资料里直接改（例如标错了要改回来）。
 */
export const creatorStatuses = ["candidate", "contacted", "replied", "collaborating", "declined"] as const;
export type CreatorStatus = (typeof creatorStatuses)[number];
export const CREATOR_STATUS_LABELS: Record<CreatorStatus, string> = {
  candidate: "待联系",
  contacted: "已邀约",
  replied: "已回复",
  collaborating: "合作中",
  declined: "已拒绝",
};

/** 建联记录的类型。系统只记录员工实际做过的事，不替员工发送任何消息。 */
export const creatorEventKinds = ["outreach", "reply", "follow_up", "declined", "note"] as const;
export type CreatorEventKind = (typeof creatorEventKinds)[number];
export const CREATOR_EVENT_LABELS: Record<CreatorEventKind, string> = {
  outreach: "登记邀约",
  reply: "登记回复",
  follow_up: "登记跟进",
  declined: "标记拒绝",
  note: "写备注",
};

/** 没填的链接存成 null：空字符串不算一个网址。 */
function optionalUrl(label: string) {
  return z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z
      .url({ error: `${label}不是有效的网址，请检查或留空` })
      .max(500)
      .nullable()
      .default(null),
  );
}

/** 手工登记一位达人（带 requestId）。登记的人就是负责人。 */
export const addCreatorInput = z.object({
  requestId: uuid,
  platform: z.enum(viralPlatforms, { error: "请选择平台" }),
  username: z.string().trim().min(1, "请填写达人的账号名").max(100, "账号名最多 100 个字符"),
  displayName: z.string().trim().max(100).default(""),
  profileUrl: optionalUrl("主页链接"),
  note: z.string().trim().max(1000).default(""),
});
export type AddCreatorInput = z.output<typeof addCreatorInput>;

/** 修改达人资料：只传要改的项。负责人和管理员才能改。 */
export const updateCreatorInput = z
  .object({
    displayName: z.string().trim().max(100).optional(),
    followers: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    /** 领域、风格这类说明 */
    bio: z.string().trim().max(500).optional(),
    tags: z.array(z.string().trim().min(1).max(20)).max(10).optional(),
    /** 联系方式只能由员工手工登记；只有负责人和管理员看得到 */
    contact: z.string().trim().max(200).optional(),
    status: z.enum(creatorStatuses).optional(),
    /** 下次跟进的日子（上海自然日）；传 null 表示不再安排 */
    nextFollowUpDate: ymd.nullable().optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "没有要修改的内容",
  });
export type UpdateCreatorInput = z.output<typeof updateCreatorInput>;

/** 登记一条建联记录（带 requestId）。还没人负责的达人，登记的人就成为负责人。 */
export const logCreatorEventInput = z.object({
  requestId: uuid,
  kind: z.enum(creatorEventKinds),
  text: z.string().trim().min(1, "请写明做了什么，或对方怎么回的").max(1000, "最多 1000 个字符"),
  /** 实际发生的时间（ISO 8601）；不传按现在算 */
  happenedAt: z.iso.datetime().optional(),
  /** 这次之后下次跟进的日子；省略表示不改。登记邀约或跟进后，原先排的那次视为已办，先清掉。 */
  nextFollowUpDate: ymd.nullable().optional(),
});
export type LogCreatorEventInput = z.output<typeof logCreatorEventInput>;

export const listCreatorsQuery = z.object({
  platform: z.enum(viralPlatforms).optional(),
  status: z.enum(creatorStatuses).optional(),
  /** 按账号名、昵称或备注搜索 */
  q: z.string().trim().max(100).optional(),
  /** mine 只看我负责的；unassigned 只看还没人认领的 */
  owner: z.enum(["mine", "unassigned"]).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  /** 已经看过多少位 */
  cursor: z.number().int().nonnegative().default(0),
});
export type ListCreatorsQuery = z.output<typeof listCreatorsQuery>;

/** 达人审核台不通过时的结构化拒因标签，用于沉淀淘汰样本与校准预筛分数。 */
export const creatorRejectionReasons = [
  "low_metrics",
  "unstable_traffic",
  "brand_account",
  "style_mismatch",
  "inactive",
  "other",
] as const;
export type CreatorRejectionReason = (typeof creatorRejectionReasons)[number];
export const CREATOR_REJECTION_REASON_LABELS: Record<CreatorRejectionReason, string> = {
  low_metrics: "数据差",
  unstable_traffic: "数据不稳定",
  brand_account: "品牌号/官方号",
  style_mismatch: "风格不符",
  inactive: "更新太少",
  other: "其他原因",
};

export const creatorTriageDecisions = ["approve", "decline", "defer"] as const;
export type CreatorTriageDecision = (typeof creatorTriageDecisions)[number];

/**
 * 达人审核台一键分流（A 通过并认领建草稿 / D 不通过并记录拒因 / S 暂缓待定，带 requestId 幂等）。
 * 系统只记录员工审核结论并生成个性化外联草稿（供员工点击打开邮箱草稿确认后发送），绝不自动外发垃圾信。
 */
export const triageCreatorInput = z.object({
  requestId: uuid,
  decision: z.enum(creatorTriageDecisions),
  rejectionReason: z.enum(creatorRejectionReasons).optional(),
  outreachDraft: z.string().trim().max(1000, "破冰草稿最多 1000 个字符").optional(),
  contact: z.string().trim().max(200, "联系方式最多 200 个字符").optional(),
  tags: z.array(z.string().trim().min(1).max(20)).max(10).optional(),
  note: z.string().trim().max(1000, "备注最多 1000 个字符").optional(),
});
export type TriageCreatorInput = z.output<typeof triageCreatorInput>;
