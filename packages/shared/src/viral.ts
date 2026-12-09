// 爆款库与达人库的契约。
// 爆款帖子来自采集工具的导出（目前是 instaHub），只作选题与仿写的参考，不是可以发布的授权素材；
// 达人由爆款作者自动沉淀，也可以手工登记。建联只做记录：系统不自动获取联系方式，也不代发消息。

import { z } from "zod";

const uuid = z.uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD");

/** 帖子的来源平台。instagram 由 instaHub 采集；其余平台目前只支持手工登记达人，采集以后再接。 */
export const viralPlatforms = ["instagram", "xiaohongshu", "douyin", "tiktok", "youtube", "other"] as const;
export type ViralPlatform = (typeof viralPlatforms)[number];
export const VIRAL_PLATFORM_LABELS: Record<ViralPlatform, string> = {
  instagram: "Instagram",
  xiaohongshu: "小红书",
  douyin: "抖音",
  tiktok: "TikTok",
  youtube: "YouTube",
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

/** 归档（archived 为 true）或恢复一条帖子：与业务无关的帖子收起来，不再出现在默认范围里。 */
export const viralArchiveInput = z.object({ archived: z.boolean() });

/** hot 只看上了爆款榜单的；video 只看带视频的；archived 是已归档的。 */
export const viralListScopes = ["hot", "video", "all", "archived"] as const;
export type ViralListScope = (typeof viralListScopes)[number];

export const listViralPostsQuery = z.object({
  scope: z.enum(viralListScopes).default("hot"),
  type: z.enum(viralPostTypes).optional(),
  /** 按作者、文案或来源标签搜索 */
  q: z.string().trim().max(100).optional(),
  limit: z.number().int().min(1).max(100).default(24),
  /** 已经看过多少条 */
  cursor: z.number().int().nonnegative().default(0),
});
export type ListViralPostsQuery = z.output<typeof listViralPostsQuery>;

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
