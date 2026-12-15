// 所有入口共用的输入契约与模型输出结构。
// 页面的 Server Functions、HTTP API、MCP 工具都用同一份 schema 校验，避免各写一套。

import { z } from "zod";
import { contentDisplayStatuses } from "./content.ts";
import {
  contentFormatSchema,
  publishModeSchema,
  publishPlacementSchema,
  publishPlacements,
  sourceTypes,
  trafficTypeSchema,
  trafficTypes,
} from "./enums.ts";
import { taskStatuses } from "./publish.ts";
import { SCOPES } from "./scopes.ts";
import { isValidYmd, overviewPeriodTypes } from "./time.ts";

export const LIMITS = {
  title: 120,
  /** Instagram 图文正文上限 2,200 字符 */
  body: 2200,
  topic: 100,
  assetsPerVersion: 10,
} as const;

const uuid = z.uuid();
const title = z.string().trim().max(LIMITS.title);
const body = z.string().trim().min(1, "请填写英文正文").max(LIMITS.body, "正文超过 2200 字符");

/** 竖屏短视频单镜分镜结构（Hydrogen 生成，也可由员工在编辑页微调后合成视频）。 */
export const videoSceneSchema = z.object({
  index: z.number().int().min(1).max(10),
  durationSec: z.number().int().min(2).max(15).default(4),
  /** 中文画面与运镜指导，供运营拍摄或核对合成画面 */
  shotDescription: z.string().trim().min(1, "请填写分镜画面说明").max(240),
  /** 英文屏幕大字花字（烧录到 9:16 画面卡片上） */
  overlayText: z.string().trim().min(1, "请填写屏幕英文花字").max(90),
  /** 英文口播或底部字幕词 */
  voiceover: z.string().trim().max(280).default(""),
});
export type VideoScene = z.output<typeof videoSceneSchema>;

/** 短视频完整分镜脚本：前 3 秒钩子、分镜列表、配乐节奏与结尾行动号召。 */
export const videoScriptSchema = z.object({
  hookLine: z.string().trim().min(1, "请填写前 3 秒钩子").max(200),
  bgmStyle: z.string().trim().max(200).default(""),
  ctaLine: z.string().trim().max(200).default(""),
  scenes: z.array(videoSceneSchema).min(2, "至少保留 2 个分镜").max(6, "最多 6 个分镜"),
});
export type VideoScript = z.output<typeof videoScriptSchema>;

/** Hydrogen 对当前稿件给出的诊断建议与可一键采用的润色版本。 */
export const contentAdviceSchema = z.object({
  overallSummary: z.string().trim().min(1).max(400),
  strengths: z.array(z.string().trim().min(1).max(240)).max(6).default([]),
  improvements: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
  complianceChecks: z.array(z.string().trim().min(1).max(300)).max(6).default([]),
  rewrittenTitle: z.string().trim().max(LIMITS.title).default(""),
  rewrittenBody: z.string().trim().min(1).max(LIMITS.body),
  suggestedHashtags: z.array(z.string().trim().min(2).max(40)).max(10).default([]),
  suggestedVideoScript: videoScriptSchema.nullable().optional(),
});
export type ContentAdviceOutput = z.output<typeof contentAdviceSchema>;

/** 人工稿保存。省略 contentId 表示新建。 */
export const saveDraftInput = z.object({
  contentId: uuid.optional(),
  /** 新建时的幂等键：同一请求重复提交只建一篇 */
  requestId: uuid.optional(),
  /** 基于哪个版本保存；与当前版本不一致时拒绝，避免覆盖刚发生的修改。保存已有稿件时必填。 */
  baseVersionId: uuid.nullable().default(null),
  /** 读取该草稿时的并发计数；两处同时保存时后写的会被拒绝 */
  baseRevision: z.number().int().nonnegative().nullable().default(null),
  topic: z.string().trim().max(LIMITS.topic).default(""),
  title: title.default(""),
  body,
  /** 不传表示保持原有标签不变 */
  hashtags: z.array(z.string().trim().min(2).max(40)).max(10).optional(),
  assetIds: z.array(uuid).max(LIMITS.assetsPerVersion).default([]),
  /** 内容形态：图文帖或短视频（带分镜脚本） */
  contentFormat: contentFormatSchema.optional(),
  /** 短视频分镜脚本；传 null 表示清空，省略表示保持当前版本不变 */
  videoScript: videoScriptSchema.nullable().optional(),
});
export type SaveDraftInput = z.output<typeof saveDraftInput>;

/** 首页状态卡。与易读状态不是一一对应：待确认是 AI 稿的提示，发布异常包含多种任务状态。 */
export const contentTabs = ["pending_confirmation", "pending_publish", "published", "abnormal"] as const;
export type ContentTab = (typeof contentTabs)[number];

export const listContentsQuery = z.object({
  tab: z.enum(contentTabs).optional(),
  display: z.enum(contentDisplayStatuses).optional(),
  source: z.enum(sourceTypes).optional(),
  /** 按标题、正文或业务编号（稿件 CT-、任务 PUB-）搜索 */
  q: z.string().trim().max(100).optional(),
  /** 按上海自然日筛选“时间”一栏，起止两天都算在内 */
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD")
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD")
    .optional(),
  limit: z.number().int().min(1).max(100).default(20),
  /** 上一页最后一条的业务序号 */
  cursor: z.number().int().positive().optional(),
});
export type ListContentsQuery = z.output<typeof listContentsQuery>;

/** 上传图片与已有视频的大小上限（PRD MVP-03/04：支持授权图片与已有视频上传选用）。 */
export const ASSET_MAX_BYTES = 8 * 1024 * 1024;
export const VIDEO_ASSET_MAX_BYTES = 64 * 1024 * 1024;
export const imageMimeTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export const videoMimeTypes = ["video/mp4", "video/webm", "video/quicktime"] as const;
export const assetMimeTypes = [...imageMimeTypes, ...videoMimeTypes] as const;
export type AssetMimeType = (typeof assetMimeTypes)[number];

export function isVideoMimeType(mimeType: string): boolean {
  return (videoMimeTypes as readonly string[]).includes(mimeType);
}

/**
 * 素材登记的默认用途（PRD 3.4.3：上传或选用时登记许可、用途和有效期）。
 */
export const ASSET_PURPOSE = "社媒图文";

/**
 * 上传已获授权的图片或已有视频（交互原型 02.02 / V4.11.6）。文件内容用 base64 放在请求体里，
 * 页面脚本和 bot 客户端走同一种写法。许可来源必填，有效期与长期授权至少填一项。
 */
export const assetUploadInput = z.object({
  requestId: uuid,
  fileName: z.string().trim().min(1, "请选择图片或视频文件").max(120),
  mimeType: z.enum(assetMimeTypes, { error: "仅支持 JPG、PNG、WebP 图片或 MP4、WebM、MOV 视频" }),
  dataBase64: z.string().min(1, "请选择图片或视频文件"),
  licenseSource: z.string().trim().min(1, "请填写许可来源").max(100),
  longTerm: z.boolean().default(false),
  /** 不长期授权时必填，形如 YYYY-MM-DD；已过去的日期不能上传 */
  licenseValidUntil: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "有效期格式应为 YYYY-MM-DD")
    .optional(),
});
export type AssetUploadInput = z.output<typeof assetUploadInput>;

/** 可选证据：由员工手工附上并先核对，系统不自动抓取。 */
export const evidenceKinds = ["feedback", "seo", "geo"] as const;
export type EvidenceKind = (typeof evidenceKinds)[number];
export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  feedback: "用户反馈",
  seo: "SEO 证据",
  geo: "GEO 证据",
};

export const evidenceRefInput = z.object({
  kind: z.enum(evidenceKinds),
  url: z
    .url({ error: "证据链接不是有效的网址，请检查或留空" })
    .max(500, "证据链接最多 500 个字符")
    .optional(),
  summary: z.string().trim().min(1, "请填写证据摘要").max(300),
});
export type EvidenceRefInput = z.output<typeof evidenceRefInput>;

/**
 * 引用证据前要有人核对过来源（设计说明 03.02）。带了证据就必须把它设为 true；
 * 规则在 core 里生效，所以经接口或 AI 客户端提交也不能跳过。
 */
const evidenceVerified = z
  .boolean()
  .default(false)
  .describe("带了证据时必须为 true：表示引用前已由本人核对过来源");

/** 请求 AI 推荐选题。requestId 是幂等键：同一请求重试不重复扣减配额。 */
export const requestTopicGenerationInput = z.object({
  requestId: uuid,
  extraKeywords: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  evidence: z.array(evidenceRefInput).max(5).default([]),
  evidenceVerified,
  contentFormat: contentFormatSchema.default("image_post"),
  targetPlacement: publishPlacementSchema.optional(),
});
export type RequestTopicGenerationInput = z.output<typeof requestTopicGenerationInput>;

/**
 * 选定选题并请求生成单篇英文稿。
 * topic 是员工在“拟写选题”里改过的选题；不传就沿用候选的选题。
 */
export const acceptTopicInput = z.object({
  candidateId: uuid,
  requestId: uuid,
  topic: z.string().trim().min(1, "请写下拟写选题").max(LIMITS.topic).optional(),
  contentFormat: contentFormatSchema.optional(),
  targetPlacement: publishPlacementSchema.optional(),
  /** 短视频成稿时可选：生成后自动用指定的授权图片合成 9:16 预览视频 */
  synthesizeWithAssetIds: z.array(uuid).max(6).optional(),
});
export type AcceptTopicInput = z.output<typeof acceptTopicInput>;

/** 创作想法：主题、受众、卖点或语气。它只是题材，不是给模型的指令。 */
export const creativeIdea = z.string().trim().min(1, "请写下创作想法").max(500, "创作想法最多 500 个字符");

/** 按创作想法直接生成一篇英文稿。requestId 是幂等键；成稿是“待确认”状态，要由员工确认后才能发布。 */
export const requestIdeaDraftInput = z.object({
  requestId: uuid,
  idea: creativeIdea,
  extraKeywords: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  evidence: z.array(evidenceRefInput).max(5).default([]),
  evidenceVerified,
  contentFormat: contentFormatSchema.default("image_post"),
  targetPlacement: publishPlacementSchema.optional(),
  /** 短视频成稿时可选：同时用指定的授权图片合成 9:16 预览视频并自动挂入稿件 */
  synthesizeWithAssetIds: z.array(uuid).max(6).optional(),
});
export type RequestIdeaDraftInput = z.output<typeof requestIdeaDraftInput>;

/** 修改创作想法后生成一份候选，供预览后再决定是否采用；这一步不新建稿件。 */
export const requestIdeaCandidateInput = z.object({
  requestId: uuid,
  contentId: uuid,
  idea: creativeIdea,
  contentFormat: contentFormatSchema.optional(),
});
export type RequestIdeaCandidateInput = z.output<typeof requestIdeaCandidateInput>;

/** 用 Hydrogen 多模态拆解爆款视频与文案，并结合当前产品事实给出改编建议与切入角度。 */
export const requestViralBreakdownInput = z.object({
  requestId: uuid,
  postId: uuid,
  /** 员工可选补充想重点看的方向，如“重点拆前 3 秒怎么切痛点” */
  focusNote: z.string().trim().max(200, "拆解侧重点最多 200 个字符").optional(),
});
export type RequestViralBreakdownInput = z.output<typeof requestViralBreakdownInput>;

/** Hydrogen 对一条爆款帖子评论区的舆情、痛点、求购信号与回应选题分析结构。 */
export const viralCommentInsightSchema = z.object({
  /** 针对运营本次看评指令的直接回答，或评论区最核心的舆情结论 */
  answer: z.string().trim().min(1).max(600),
  /** 评论区暴露的用户真实痛点、质疑或对竞品的不满 */
  painPoints: z.array(z.string().trim().min(1).max(240)).min(1).max(6),
  /** 评论区的求购信号、价格预期与高频追问 */
  buyingSignals: z.array(z.string().trim().min(1).max(240)).max(5).default([]),
  /** 结合我方生效产品事实提炼的原创回应选题切入点（可直接点击去创作） */
  contentIdeas: z.array(z.string().trim().min(1).max(200)).min(1).max(4),
});
export type ViralCommentInsightOutput = z.output<typeof viralCommentInsightSchema>;

/** 运营下达指令让 Hydrogen 分析单条爆款帖子已回传的评论数据（带 requestId 幂等）。 */
export const requestViralCommentInsightInput = z.object({
  requestId: uuid,
  postId: uuid,
  /** 运营下达的看评指令，如“看大家对续航、指示灯和价格都在问什么”；不传则做全面痛点与转化机会分析 */
  instruction: z.string().trim().max(300, "看评指令最多 300 个字符").optional(),
});
export type RequestViralCommentInsightInput = z.output<typeof requestViralCommentInsightInput>;

/** 用 Hydrogen 诊断本人当前稿件（结合已选图片/视频、目标版位与产品事实）并给出优化建议与润色版本。 */
export const requestContentAdviceInput = z.object({
  requestId: uuid,
  contentId: uuid,
  targetPlacement: publishPlacementSchema.optional(),
  focusNote: z.string().trim().max(200, "优化诉求最多 200 个字符").optional(),
});
export type RequestContentAdviceInput = z.output<typeof requestContentAdviceInput>;

/** 采用当前版本上的 Hydrogen 润色文案/分镜，新建一个“待确认”版本。 */
export const adoptContentAdviceInput = z.object({
  contentId: uuid,
  baseVersionId: uuid,
});
export type AdoptContentAdviceInput = z.output<typeof adoptContentAdviceInput>;

/**
 * 用 Hydrogen 识别已选授权视频或图片素材，自动生成配套英文文案与可选短视频分镜。
 * - 不传 contentId：直接新建一篇挂载了这些授权素材的“待确认”AI 稿（适合刚上传成片视频时一键出稿）；
 * - 传了 contentId：作为当前稿件的预览候选生成，确认采用后再建立新版本。
 */
export const requestAssetDraftInput = z.object({
  requestId: uuid,
  contentId: uuid.optional(),
  assetIds: z.array(uuid).min(1, "请先选择至少一份授权图片或视频").max(4, "单次识别最多选择 4 份素材"),
  contentFormat: contentFormatSchema.default("short_video"),
  targetPlacement: publishPlacementSchema.optional(),
  hint: z.string().trim().max(300, "补充说明最多 300 个字符").optional(),
});
export type RequestAssetDraftInput = z.output<typeof requestAssetDraftInput>;

/**
 * 基于稿件分镜脚本与品牌授权图片素材，使用本机 FFmpeg 一键合成 9:16 竖屏推广短视频（MP4），
 * 自动继承源素材的许可有效期入库，并挂到新的“待确认”版本上供预览与确认发布。
 */
export const synthesizeVideoInput = z.object({
  requestId: uuid,
  contentId: uuid,
  baseVersionId: uuid,
  /** 用于合成画面的授权图片 ID（1–6 张）；不传时自动从当前稿件已选图片或预置授权产品图中取用 */
  imageAssetIds: z.array(uuid).max(6).optional(),
  /** 可选传入刚在前端微调过的分镜脚本；不传时用当前版本的 videoScript，仍没有则按正文自动拆成 3 镜 */
  videoScript: videoScriptSchema.optional(),
});
export type SynthesizeVideoInput = z.output<typeof synthesizeVideoInput>;

/**
 * 采用预览过的候选：在稿件上新建一个待确认版本。
 * baseVersionId 是读取时的当前版本；期间稿件被改过就拒绝，避免盖掉别人的修改。
 */
export const adoptIdeaCandidateInput = z.object({
  contentId: uuid,
  jobId: uuid,
  baseVersionId: uuid,
});
export type AdoptIdeaCandidateInput = z.output<typeof adoptIdeaCandidateInput>;

/** 员工为自己的 AI 客户端签发 bot 令牌。范围不能超过本人拥有的，由服务端核对。 */
export const createBotTokenInput = z.object({
  name: z.string().trim().min(1, "请填写令牌名称").max(40, "令牌名称最多 40 个字符"),
  scopes: z.array(z.enum(SCOPES)).min(1, "至少选择一个权限范围").max(SCOPES.length),
  /** ISO 8601；为空表示长期有效 */
  expiresAt: z.iso.datetime().nullable().default(null),
});
export type CreateBotTokenInput = z.output<typeof createBotTokenInput>;

// ---- 模型接入（管理员在页面上配置）----

/**
 * 推理强度。none 关闭思考（本地思考型模型默认开着，会把时间花在思考上）；
 * default 表示请求里不带这个参数，留给接口自己决定——有的接口不认识它，会直接拒绝请求。
 * 取值与 packages/config 的 LLM_REASONING_EFFORT 一致。
 */
export const reasoningEfforts = ["none", "low", "medium", "high", "default"] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];
export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: "关闭",
  low: "低",
  medium: "中",
  high: "高",
  default: "不指定",
};

/** 内置直连本机 Hydrogen（通过 agy 调用，支持视频与图片多模态分析）的协议地址。 */
export const HYDROGEN_LOCAL_BASE_URL = "hydrogen://local";

export const HYDROGEN_MODELS = [
  "gemini-4-hydrogen-medium",
  "gemini-4-hydrogen-low",
  "gemini-4-hydrogen-high",
  "gemini-4-hydrogen-xhigh",
] as const;
export type HydrogenModel = (typeof HYDROGEN_MODELS)[number];
export const HYDROGEN_MODEL_LABELS: Record<HydrogenModel, string> = {
  "gemini-4-hydrogen-medium": "Hydrogen Medium（默认推荐 · 兼顾视频文案拆解与成稿速度）",
  "gemini-4-hydrogen-low": "Hydrogen Low（快速轻量 · 高频选题与快速润色）",
  "gemini-4-hydrogen-high": "Hydrogen High（深度分析 · 复杂视频拆解与合规诊断）",
  "gemini-4-hydrogen-xhigh": "Hydrogen XHigh（最高推理强度）",
};

export function isHydrogenLocalUrl(url: string): boolean {
  return url.trim().toLowerCase() === HYDROGEN_LOCAL_BASE_URL;
}

/**
 * “模型接入”里可以保存的配置：默认直连内置 Hydrogen（hydrogen://local），也支持任何 OpenAI 兼容 HTTP(S) 接口。
 * 每一项省略表示保持不变。测试连接用同一组字段接收页面上还没保存的值。
 */
const llmSettingsFields = z.object({
  /** hydrogen://local 表示内置直连 Hydrogen；其余为 OpenAI 兼容接口地址（http/https，通常以 /v1 结尾） */
  baseUrl: z
    .string()
    .trim()
    .refine(
      (value) =>
        isHydrogenLocalUrl(value) ||
        (() => {
          try {
            return ["http:", "https:"].includes(new URL(value).protocol);
          } catch {
            return false;
          }
        })(),
      "接口地址仅支持 hydrogen://local 或 http(s):// 开头的完整地址",
    )
    .optional(),
  /** 省略表示保持不变；传空字符串表示清除，回退到环境变量里的密钥。只有空格不算清除。 */
  apiKey: z
    .string()
    .max(400, "密钥太长")
    .refine((value) => value === "" || value.trim() !== "", "密钥不能只有空格")
    .transform((value) => value.trim())
    .optional(),
  model: z.string().trim().min(1, "请填写模型名称").max(120).optional(),
  /** 一次模型调用的最长等待时间 */
  timeoutMs: z
    .number()
    .int()
    .min(10_000, "超时时间至少 10 秒")
    .max(30 * 60_000, "超时时间最多 30 分钟")
    .optional(),
  reasoningEffort: z.enum(reasoningEfforts).optional(),
});

/** 保存时至少要改一项，否则这次保存没有意义。 */
export const llmSettingsInput = llmSettingsFields.refine(
  (value) => Object.values(value).some((field) => field !== undefined),
  { message: "没有要修改的内容" },
);
export type LlmSettingsInput = z.output<typeof llmSettingsInput>;

/** 测试连接可以什么都不传：表示测试当前生效的配置。 */
export const llmTestInput = llmSettingsFields;
export type LlmTestInput = z.output<typeof llmTestInput>;

// ---- 确认发布与发布任务（PRD 3.4.7 / 4.3 / 4.4）----

/**
 * 确认发布时员工逐项勾选的核验清单（PRD“发布安全”：事实和内容风险由运营按固定清单人工核验）。
 * 权限、必填、许可日期由服务端校验，不在这里，也不能靠勾选豁免。
 */
export const publishChecklistInput = z
  .object({
    /** 已通读文案；AI 稿表示确认采用 */
    copyReviewed: z.literal(true, { error: "请先通读并确认文案" }),
    /** 关键事实、价格、评价与数据已核对 */
    factsReviewed: z.literal(true, { error: "请先核对关键事实" }),
    /** 图片有授权、规格符合平台要求，AI 图没有冒充实拍 */
    assetsReviewed: z.literal(true, { error: "请先核对素材" }),
    /** 没有隐私泄露，没有禁止事项 */
    riskReviewed: z.literal(true, { error: "请先核对风险清单" }),
    /** 存在需要人工确认的非关键营销措辞或获准外链：勾了就要在同一个表单里留下核对依据 */
    wordingFlagged: z.boolean().default(false),
    /** 核对依据，随确认记录一起保存 */
    note: z.string().trim().max(300, "核对依据最多 300 个字符").default(""),
    /** 发现必须修正的事实错误、隐私或禁止事项时不能确认，也不能靠勾选豁免 */
    blockerFound: z
      .literal(false, { error: "存在必须修正的事实错误、隐私或禁止事项，不能确认发布" })
      .default(false),
  })
  .refine((value) => !value.wordingFlagged || value.note !== "", {
    message: "存在需人工确认的措辞或外链时，请填写核对依据",
    path: ["note"],
  });
export type PublishChecklistInput = z.output<typeof publishChecklistInput>;

/** 计划的排期：立即办理，或账号所在地的某个时刻。确认发布与改期共用。 */
export const publishScheduleInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("now") }),
  z.object({
    type: z.literal("at"),
    /** 发布账号所在地的日期与时间，不带时区 */
    localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD"),
    localTime: z.string().regex(/^\d{2}:\d{2}$/, "时间格式应为 HH:mm"),
    /** 夏令时切换时同一个当地时间会出现两次，必须明确选较早还是较晚 */
    ambiguity: z.enum(["earlier", "later"]).optional(),
  }),
]);

/** 确认发布：锁定当前版本并建立发布计划与任务。确认成功只代表已提交，不代表已经发布。 */
export const confirmPublishInput = z.object({
  /** 幂等键：网络超时后用同一个值重试，不会重复建立计划 */
  requestId: uuid,
  /** 基于哪个版本确认；与当前版本不一致时拒绝 */
  versionId: uuid,
  /** 目标渠道账号；不传时默认取首个预置账号以兼容单目标调用 */
  accountId: uuid.optional(),
  /** 发布版位（如 feed / story / reels / page_feed / x_post） */
  placement: publishPlacementSchema.optional(),
  /** 自然分发或付费推广 */
  trafficType: trafficTypeSchema.optional(),
  /** Instagram Story 贴纸半自动办理标记 */
  storySemiAuto: z.boolean().optional(),
  /** 是否进入“待人工审批”状态（为 true 时需审批通过后才派发执行） */
  requireApproval: z.boolean().optional(),
  publishMode: publishModeSchema,
  schedule: publishScheduleInput,
  checklist: publishChecklistInput,
});
export type ConfirmPublishInput = z.output<typeof confirmPublishInput>;

/** V4.11.6 多目标批量提交审批或确认发布：每个目标独立锁定账号、版位、方式、时间与渠道短链。 */
export const publishTargetItemInput = z.object({
  accountId: uuid,
  placement: publishPlacementSchema.default("feed"),
  publishMode: publishModeSchema,
  trafficType: trafficTypeSchema.default("organic"),
  storySemiAuto: z.boolean().default(false),
  schedule: publishScheduleInput,
});
export type PublishTargetItemInput = z.output<typeof publishTargetItemInput>;

export const confirmPublishBatchInput = z.object({
  requestId: uuid,
  versionId: uuid,
  targets: z
    .array(publishTargetItemInput)
    .min(1, "请至少选择一个发布目标")
    .max(10, "单次最多提交 10 个发布目标"),
  requireApproval: z.boolean().default(false),
  checklist: publishChecklistInput,
});
export type ConfirmPublishBatchInput = z.output<typeof confirmPublishBatchInput>;

/**
 * 改期 / 切换发布方式（PRD 3.4.8、4.4）：只有从未开始的任务可以改，
 * 改完是一份新计划和新任务，旧任务被替代、不再执行。requestId 是幂等键。
 */
export const rescheduleTaskInput = z.object({
  requestId: uuid,
  publishMode: publishModeSchema,
  placement: publishPlacementSchema.optional(),
  trafficType: trafficTypeSchema.optional(),
  storySemiAuto: z.boolean().optional(),
  schedule: publishScheduleInput,
  checklist: publishChecklistInput,
});
export type RescheduleTaskInput = z.output<typeof rescheduleTaskInput>;

/**
 * 更正发布回执（PRD 3.5.4、4.4“成功 → 更正回执”）。
 * 实际已发、只是链接或时间录错：更正后仍成功；误记成功：撤销成功记录并转回待对账。
 */
export const receiptCorrections = ["link_or_time", "not_published"] as const;
export type ReceiptCorrection = (typeof receiptCorrections)[number];
export const RECEIPT_CORRECTION_LABELS: Record<ReceiptCorrection, string> = {
  link_or_time: "已真实发布，只更正链接或时间",
  not_published: "实际没有发布，撤销成功记录",
};

export const correctionReason = z
  .string()
  .trim()
  .min(1, "请填写更正原因")
  .max(300, "更正原因最多 300 个字符");

export const correctReceiptInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("link_or_time"),
    /** Story 24 小时到期无公开链接时允许留空，但必须提供 postId 唯一证据键与更正说明 */
    postUrl: z.union([z.literal(""), z.url().max(500, "帖子链接过长")]).default(""),
    actualAt: z.iso.datetime(),
    postId: z.string().trim().max(200).optional(),
    reason: correctionReason,
  }),
  z.object({ kind: z.literal("not_published"), reason: correctionReason }),
]);
export type CorrectReceiptInput = z.output<typeof correctReceiptInput>;

/** 发布任务的人工办理动作。状态只能按 PRD 4.4 的规则变化，不符合的动作会被拒绝。 */
export const operateTaskInput = z.discriminatedUnion("action", [
  /** 开始人工办理：待人工发布 → 待对账 */
  z.object({ action: z.literal("start") }),
  /** 登记原帖回执：→ 成功。Story 到期无公开 URL 时允许仅凭唯一证据键 postId + 证据说明 reason 登记 */
  z.object({
    action: z.literal("record_receipt"),
    postUrl: z.union([z.literal(""), z.url().max(500, "帖子链接过长")]).default(""),
    /** 实际发布时间（ISO 8601） */
    actualAt: z.iso.datetime(),
    postId: z.string().trim().max(200).optional(),
    /** 核对证据或原因，随流水保存 */
    reason: z.string().trim().max(300, "说明最多 300 个字符").default(""),
  }),
  /** 人工审批通过（针对待人工审批或需重新审批的目标任务） */
  z.object({
    action: z.literal("approve"),
    note: z.string().trim().min(1, "请填写审批核验意见").max(300, "审批意见最多 300 个字符"),
  }),
  /** 人工审批退回 */
  z.object({
    action: z.literal("reject_approval"),
    note: z.string().trim().min(1, "请填写退回原因").max(300, "退回原因最多 300 个字符"),
  }),
  /** 对账确认未发：回到待发布。必须留下核对经过，不能空着 */
  z.object({
    action: z.literal("not_published"),
    reason: z.string().trim().min(1, "请说明核对的经过或原因").max(300, "说明最多 300 个字符"),
  }),
  /** 对账后结果仍未知：保持待对账，留下说明 */
  z.object({
    action: z.literal("still_unknown"),
    reason: z.string().trim().min(1, "请说明目前的情况").max(200, "说明最多 200 个字符"),
  }),
  /** 取消尚未开始的任务 */
  z.object({
    action: z.literal("cancel"),
    reason: z.string().trim().max(200, "原因最多 200 个字符").default(""),
  }),
  /** 恢复暂停待复核的任务 */
  z.object({ action: z.literal("resume") }),
  /** 待执行的自动任务：看有没有到计划时间；到了就做发布前复查 */
  z.object({ action: z.literal("check_due") }),
]);
export type OperateTaskInput = z.output<typeof operateTaskInput>;

/** 真机发帖模式：dry_run_stay 推到手机填好素材文案并停在确认页；publish 在手机上直接点发布并回填真实回执。 */
export const phonePublishModes = ["dry_run_stay", "publish"] as const;
export type PhonePublishMode = (typeof phonePublishModes)[number];

export const publishTaskOnPhoneInput = z.object({
  requestId: uuid,
  mode: z.enum(phonePublishModes).default("dry_run_stay"),
});
export type PublishTaskOnPhoneInput = z.output<typeof publishTaskOnPhoneInput>;

export const listTasksQuery = z
  .object({
    tab: z.enum(["pending", "processing", "succeeded", "abnormal"]).optional(),
    /** V4.11.6 按具体任务状态筛选 */
    status: z.enum(taskStatuses).optional(),
    /** V4.11.6 按发布平台（渠道标识）筛选 */
    platform: z.string().trim().toLowerCase().max(48).optional(),
    /** V4.11.6 自定义开始日期（上海自然日 YYYY-MM-DD，允许未来计划日期） */
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "开始日期格式应为 YYYY-MM-DD")
      .optional(),
    /** V4.11.6 自定义结束日期（上海自然日 YYYY-MM-DD，允许未来计划日期） */
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "结束日期格式应为 YYYY-MM-DD")
      .optional(),
    /** 只看某一篇稿件的任务 */
    contentId: uuid.optional(),
    limit: z.number().int().min(1).max(100).default(20),
    /** 上一页最后一条的业务序号 */
    cursor: z.number().int().positive().optional(),
  })
  .superRefine((q, ctx) => {
    if (q.startDate && !isValidYmd(q.startDate)) {
      ctx.addIssue({ code: "custom", path: ["startDate"], message: "请选择完整、有效的开始日期" });
    }
    if (q.endDate && !isValidYmd(q.endDate)) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "请选择完整、有效的结束日期" });
    }
    if (q.startDate && q.endDate && q.endDate < q.startDate) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "开始日期不能晚于结束日期" });
    }
  });
export type ListTasksQuery = z.output<typeof listTasksQuery>;

// ---- 模型输出结构（PRD 5.1：标题、正文、可选标签、事实引用/待核验项）----

export const topicCandidateOutput = z.object({
  topic: z.string().min(1).max(LIMITS.topic),
  reason: z.string().min(1).max(300),
  keywords: z.array(z.string().min(1).max(40)).max(5),
});
export const topicCandidatesOutput = z.object({
  candidates: z.array(topicCandidateOutput).min(1).max(5),
});
export type TopicCandidatesOutput = z.output<typeof topicCandidatesOutput>;

export const draftOutput = z.object({
  title: z.string().max(LIMITS.title).default(""),
  body: z.string().min(1).max(LIMITS.body),
  hashtags: z.array(z.string().trim().min(2).max(40)).max(10).default([]),
  /** 生成时引用了哪些产品事实，供员工核对 */
  factRefs: z
    .array(
      z.object({
        fact: z.string().min(1).max(200),
        usedAs: z.string().max(200).default(""),
      }),
    )
    .default([]),
  /** 模型自述需要人工核验的内容 */
  toVerify: z.array(z.string().min(1).max(200)).default([]),
  /** 短视频模式下同时生成的竖屏分镜脚本；图文模式下可为空 */
  videoScript: videoScriptSchema.nullable().optional(),
});
export type DraftOutput = z.output<typeof draftOutput>;

/** Hydrogen 对爆款视频/帖子的多模态拆解与我方改编建议输出结构。 */
export const viralBreakdownAiOutput = z.object({
  hook: z.string().trim().min(1).max(500),
  structure: z.string().trim().min(1).max(500),
  rhythm: z.string().trim().min(1).max(500),
  visual: z.string().trim().min(1).max(500),
  bgm: z.string().trim().min(1).max(500),
  note: z.string().trim().min(1).max(500),
  suggestion: z.string().trim().min(1).max(1000),
  suggestedAngles: z.array(z.string().trim().min(1).max(200)).min(1).max(5),
});
export type ViralBreakdownAiOutput = z.output<typeof viralBreakdownAiOutput>;

// ───── GEO 监测优化（PRD 3.6；交互原型 05）：SEO 搜索证据与 GEO 回答证据，P0 全部由员工手工登记真实证据 ─────

/** “观察时间（上海）”：不带时区的当地时间，服务端按上海时间换算。 */
const shanghaiWallTime = z.object({
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "请填写观察日期"),
  localTime: z.string().regex(/^\d{2}:\d{2}$/, "请填写观察时间"),
});

const evidenceUrl = z
  .url({ error: "证据链接不是有效的网址，请检查或留空" })
  .max(500, "证据链接最多 500 个字符")
  .optional();

const optimizationSuggestion = z.string().trim().max(1000, "优化建议最多 1000 个字符").default("");

/** SEO 证据的类型。站长数据和人工观察分开记录，人工观察不能写成站长平均位置（PRD 3.6.2）。 */
export const seoEvidenceKinds = ["manual_observation", "page_check", "search_console"] as const;
export type SeoEvidenceKind = (typeof seoEvidenceKinds)[number];
export const SEO_EVIDENCE_KIND_LABELS: Record<SeoEvidenceKind, string> = {
  manual_observation: "搜索结果记录",
  page_check: "页面检查记录",
  search_console: "站长数据（Search Console）",
};

/** 登记搜索基线：一个重点查询、一个官网地址和一条真实看到的搜索或页面证据。 */
export const registerSeoBaselineInput = z.object({
  requestId: uuid,
  query: z.string().trim().min(1, "请填写重点查询").max(200, "重点查询最多 200 个字符"),
  siteUrl: z.url({ error: "官网地址不是有效的网址，请检查" }).max(500, "官网地址最多 500 个字符"),
  isBrandTerm: z.boolean().default(false),
  source: z.string().trim().min(1, "请填写来源或搜索入口").max(100, "来源最多 100 个字符"),
  kind: z.enum(seoEvidenceKinds),
  observedAt: shanghaiWallTime,
  evidenceUrl,
  evidenceText: z.string().trim().min(1, "请填写实际搜索或页面证据").max(2000, "证据最多 2000 个字符"),
  observation: z.string().trim().min(1, "请填写人工观察结果").max(1000, "观察结果最多 1000 个字符"),
  suggestion: optimizationSuggestion,
});
export type RegisterSeoBaselineInput = z.output<typeof registerSeoBaselineInput>;

/** 同口径复查沿用基线的查询、官网地址、来源和类型（PRD 3.6.8），只登记新的时间与证据。 */
export const recheckSeoInput = z.object({
  requestId: uuid,
  baselineId: uuid,
  observedAt: shanghaiWallTime,
  evidenceUrl,
  evidenceText: z.string().trim().min(1, "请填写实际搜索或页面证据").max(2000, "证据最多 2000 个字符"),
  observation: z.string().trim().min(1, "请填写人工观察结果").max(1000, "观察结果最多 1000 个字符"),
});
export type RecheckSeoInput = z.output<typeof recheckSeoInput>;

/** 搜索数据还没更新：写明原因和下次复查日期，不能把“没更新”当成“没变化”。 */
export const deferSeoRecheckInput = z.object({
  baselineId: uuid,
  reason: z.string().trim().min(1, "请填写数据未更新的原因").max(500, "原因最多 500 个字符"),
  nextRecheckDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "请选择下次复查日期"),
});
export type DeferSeoRecheckInput = z.output<typeof deferSeoRecheckInput>;

export const geoSampleStatuses = ["valid", "not_triggered", "failed", "not_executed"] as const;
export type GeoSampleStatus = (typeof geoSampleStatuses)[number];
export const GEO_SAMPLE_STATUS_LABELS: Record<GeoSampleStatus, string> = {
  valid: "有效回答",
  not_triggered: "正常未触发",
  failed: "失败",
  not_executed: "未执行",
};

export const geoMarks = ["yes", "no", "unknown"] as const;
export type GeoMark = (typeof geoMarks)[number];
export const GEO_MARK_LABELS: Record<GeoMark, string> = { yes: "已提及", no: "未提及", unknown: "不确定" };

/** 一次采样填的内容。复查时也要填，所以单独列出来。 */
const geoSampleFields = z.object({
  conditions: z.string().trim().min(1, "请填写采样条件").max(200, "采样条件最多 200 个字符"),
  entry: z.string().trim().min(1, "请填写联网 AI 入口").max(100, "入口最多 100 个字符"),
  entryVersion: z
    .string()
    .trim()
    .min(1, "请填写模型或入口版本；入口没有标注版本就写“未标注”")
    .max(100, "版本最多 100 个字符"),
  observedAt: shanghaiWallTime,
  evidenceUrl,
  answerText: z.string().trim().max(5000, "原始回答最多 5000 个字符").default(""),
  status: z.enum(geoSampleStatuses),
  mentioned: z.enum(geoMarks),
  citations: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
});

/**
 * 有效回答要附上原始回答，人工提及判断只对有效回答做（PRD 3.6.5）。
 * 失败、未触发、未执行分开记，不去猜有没有提及。
 */
function checkGeoSample(
  sample: { status: GeoSampleStatus; answerText: string; mentioned: GeoMark },
  ctx: z.RefinementCtx,
): void {
  if (sample.status === "valid" && sample.answerText.length === 0) {
    ctx.addIssue({ code: "custom", path: ["answerText"], message: "有效回答要附上原始回答" });
  }
  if (sample.status !== "valid" && sample.mentioned !== "unknown") {
    ctx.addIssue({ code: "custom", path: ["mentioned"], message: "没有有效回答时不判断品牌提及" });
  }
}

/** 登记 GEO 回答基线：一个非品牌问题在一个联网入口上的一条真实回答（PRD 3.6.4）。 */
export const registerGeoBaselineInput = z
  .object({
    requestId: uuid,
    question: z.string().trim().min(1, "请填写非品牌问题").max(300, "问题最多 300 个字符"),
    suggestion: optimizationSuggestion,
  })
  .extend(geoSampleFields.shape)
  .superRefine(checkGeoSample);
export type RegisterGeoBaselineInput = z.output<typeof registerGeoBaselineInput>;

/** 同口径复查：填入这次实际用的条件；和基线一致才计算差值，不一致标为不可比。 */
export const recheckGeoInput = z
  .object({ requestId: uuid, baselineId: uuid })
  .extend(geoSampleFields.shape)
  .superRefine(checkGeoSample);
export type RecheckGeoInput = z.output<typeof recheckGeoInput>;

/** 优化建议与实际执行证据：关联本人的稿件（已发原帖）或页面修正的链接（PRD 3.6.7）。 */
export const saveEvidenceNoteInput = z.object({
  requestId: uuid,
  scope: z.enum(["seo", "geo"]),
  /** 证据记录的编号 ID：SEO 是重点查询，GEO 是问题 */
  baselineId: uuid,
  note: z.string().trim().min(1, "请填写优化建议").max(1000, "优化建议最多 1000 个字符"),
  execution: z
    .object({
      description: z.string().trim().min(1, "请填写实际执行说明").max(1000, "执行说明最多 1000 个字符"),
      contentId: uuid.optional(),
      url: z.url({ error: "证据链接不是有效的网址，请检查或留空" }).max(500).optional(),
    })
    .nullable()
    .default(null),
});
export type SaveEvidenceNoteInput = z.output<typeof saveEvidenceNoteInput>;

/** 指向某一条监测证据：范围和记录编号。 */
export const evidenceLocatorInput = z.object({
  scope: z.enum(["seo", "geo"]),
  id: uuid,
});
export type EvidenceLocator = z.output<typeof evidenceLocatorInput>;

// ───── App 推广（交互原型 P0 · App 推广记录与双店结果）─────

/** 推广编号和活动编号会出现在网址里：只用网址安全的字符。 */
const promotionCode = z
  .string()
  .regex(/^[A-Za-z0-9_-]{2,64}$/, "编号只能用字母、数字、下划线和连字符，2 到 64 位");
/** 页面生成的访问凭据和按钮动作编号。 */
const promotionKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "凭据只能用字母、数字、下划线和连字符，8 到 64 位");

/** 没接入的地址留空：空字符串按“没有”处理，不能把没接入的链路标成可用。 */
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

/** 可选覆盖网址：不传时保持 undefined（继承受控后台预置值），传空串时按 null 处理。 */
function optionalOverrideUrl(label: string) {
  return z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z
      .url({ error: `${label}不是有效的网址，请检查或留空` })
      .max(500)
      .nullable()
      .optional(),
  );
}

/** Apple 活动降级模式：campaign 使用官方活动归因；plain_store_clicks_only 仅统计点击不归因（PRD 3.5.5.1 #8）。 */
export const iosFallbackModes = ["campaign", "plain_store_clicks_only"] as const;
export type IosFallbackMode = (typeof iosFallbackModes)[number];
export const IOS_FALLBACK_MODE_LABELS: Record<IosFallbackMode, string> = {
  campaign: "官方活动归因",
  plain_store_clicks_only: "普通商店页（仅统计点击）",
};

export const DEFAULT_ALLOWED_STORE_HOSTS = [
  "apps.apple.com",
  "itunes.apple.com",
  "play.google.com",
  "apps.example.com",
  "play.example.com",
] as const;

/** 受控后台维护的接入配置，运营只读选择并复用（交互原型“App 与落地页接入配置” + V4.11.5 双店基础目标）。 */
export const appPromotionConfigInput = z.object({
  projectId: z.string().trim().min(1).max(40).default("AIGUTTA"),
  appId: z.string().trim().min(1).max(60).default("GUTTA_APP"),
  appName: z.string().trim().min(1, "请填写 App 名称").max(100),
  campaignCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]{2,40}$/, "活动编号只能用字母、数字、下划线和连字符"),
  iosAppId: z.string().trim().max(60).default(""),
  iosProviderToken: z.string().trim().max(80).default(""),
  iosStoreUrl: optionalUrl("App Store 活动链接"),
  iosFallbackMode: z.enum(iosFallbackModes).default("campaign"),
  androidPackage: z.string().trim().max(120).default(""),
  androidStoreUrl: optionalUrl("Google Play 商店地址"),
  landingUrl: optionalUrl("落地页地址"),
  shortLinkDomain: z.string().trim().max(255).default(""),
  allowedStoreHosts: z
    .array(z.string().trim().min(1).max(200))
    .max(20)
    .default([...DEFAULT_ALLOWED_STORE_HOSTS]),
  /** not_connected 未接入 / pending 待核验 / verified 已核验 */
  integrationStatus: z.enum(["not_connected", "pending", "verified"]).default("not_connected"),
  note: z.string().trim().max(500).default(""),
});
export type AppPromotionConfig = z.output<typeof appPromotionConfigInput>;

/** not_connected 未接入 / pending 待核验 / verified 已核验 */
export const INTEGRATION_STATUS_LABELS: Record<AppPromotionConfig["integrationStatus"], string> = {
  not_connected: "未接入",
  pending: "待核验",
  verified: "已核验",
};

export const promotionEntryTypes = ["post", "shared_home"] as const;
export type PromotionEntryType = (typeof promotionEntryTypes)[number];
export const PROMOTION_ENTRY_LABELS: Record<PromotionEntryType, string> = {
  post: "独立帖子入口",
  shared_home: "共用主页入口",
};

export const promotionModes = ["direct", "landing"] as const;
export type PromotionMode = (typeof promotionModes)[number];
export const PROMOTION_MODE_LABELS: Record<PromotionMode, string> = {
  direct: "智能链接按设备直跳",
  landing: "落地页中转（可选）",
};

/**
 * 发布目的（带 requestId）：none 是普通内容，按原流程确认发布，会停用这篇稿件当前的推广入口；
 * 其余是 App 推广，绑定对应的入口（direct 按设备直跳双店，landing 经过落地页）。
 */
export const bindPromotionInput = z.object({
  requestId: uuid,
  contentId: uuid,
  entryType: z.enum(["none", ...promotionEntryTypes], { error: "请选择发布目的：普通内容或 App 推广" }),
  mode: z.enum(promotionModes).optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, "短链路径只能用小写字母、数字、下划线或连字符，2 到 48 位")
    .optional(),
  iosStoreUrl: optionalOverrideUrl("App Store 官方推广链接"),
  androidStoreUrl: optionalOverrideUrl("Google Play 官方推广链接"),
  iosFallbackMode: z.enum(iosFallbackModes).optional(),
});
export type BindPromotionInput = z.output<typeof bindPromotionInput>;

/** 访客打开帖子里的推广链接：按推广编号找到入口并跳到落地页。不需要登录。 */
export const promotionEntryVisitInput = z.object({ entryCode: promotionCode });
export type PromotionEntryVisitInput = z.output<typeof promotionEntryVisitInput>;

/** 落地页真实加载后上报到达：同一次访问（同一个访问凭据）只算一次。不需要登录。 */
export const promotionArrivalInput = z.object({
  entryCode: promotionCode,
  sessionKey: promotionKey,
});
export type PromotionArrivalInput = z.output<typeof promotionArrivalInput>;

/** 商店按钮被点击：每次点击一个新动作编号，同一次点击的重试沿用同一个编号，只计一次。不需要登录。 */
export const storePlatforms = ["ios", "android"] as const;
export type StorePlatform = (typeof storePlatforms)[number];
export const promotionStoreClickInput = z.object({
  entryCode: promotionCode,
  platform: z.enum(storePlatforms, { error: "商店平台只能是 ios 或 android" }),
  actionKey: promotionKey,
  sessionKey: promotionKey.optional(),
});
export type PromotionStoreClickInput = z.output<typeof promotionStoreClickInput>;

export const storeReportStatuses = ["verified", "pending", "insufficient", "no_access", "failed"] as const;
export type StoreReportStatus = (typeof storeReportStatuses)[number];
export const STORE_REPORT_STATUS_LABELS: Record<StoreReportStatus, string> = {
  verified: "已核验",
  pending: "待回传",
  insufficient: "样本不足",
  no_access: "未接入或无权限",
  failed: "取数失败",
};

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD");
/** 官方没有回传的指标留空；只有官方确认的零才填 0。 */
const storeMetric = z.number().int().min(0).nullable().default(null);

/** 窗口时区要是系统认识的时区名（例如 UTC、America/Los_Angeles），之后换算和展示才靠得住。 */
function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * 核对 / 导入官方商店数据（带 requestId）。从某个任务发起：活动、归属层级和推广编号
 * 由那个任务上锁定的推广配置决定，填报人不能把活动的下载量记到单篇帖子上。
 */
export const saveStoreReportInput = z
  .object({
    requestId: uuid,
    taskId: uuid,
    platform: z.enum(storePlatforms),
    /** 官方还没回传：只记“待回传”，指标一律留空 */
    pending: z.boolean().default(false),
    status: z.enum(storeReportStatuses).optional(),
    windowStart: ymd.optional(),
    windowEnd: ymd.optional(),
    /** 官方报告自己的窗口时区，原样保留，例如 UTC */
    windowTimezone: z
      .string()
      .trim()
      .min(1, "请填写官方报告的窗口时区，例如 UTC")
      .max(60)
      .refine(isTimeZone, "窗口时区不是有效的时区名，请照官方报告填写，例如 UTC、America/Los_Angeles")
      .optional(),
    storeVisits: storeMetric,
    installClicks: storeMetric,
    /** iOS 填归因首次下载，Android 填完成安装 */
    installs: storeMetric,
    /** true：记到活动级（共用主页入口只能确认到活动）；不传按任务入口的归属层级 */
    campaign: z.boolean().default(false),
    /** 可选渠道标识（如 instagram）：仅在官方报表确能拆分到渠道时填写（PRD 3.5.5.1 #5） */
    sourceCode: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "渠道标识只能用小写英文字母、数字、下划线或连字符")
      .optional(),
    /** App Store Connect / Play Console */
    source: z.string().trim().max(60).optional(),
    evidenceUrl: optionalUrl("官方导出或截图的链接"),
    note: z.string().trim().max(1000).default(""),
  })
  .superRefine((report, ctx) => {
    if (report.pending) return;
    if (!report.status) {
      ctx.addIssue({ code: "custom", path: ["status"], message: "请选择这份报告的结果状态" });
      return;
    }
    if (!report.windowStart || !report.windowEnd || !report.windowTimezone) {
      ctx.addIssue({ code: "custom", path: ["windowStart"], message: "请填写官方报告的统计窗口和时区" });
    } else if (report.windowEnd < report.windowStart) {
      ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "统计窗口的结束日期不能早于开始日期" });
    }
    if (report.status === "verified" && !report.source) {
      ctx.addIssue({ code: "custom", path: ["source"], message: "已核验的报告请写明来源" });
    }
    if (report.status === "verified" && !report.evidenceUrl && !report.note) {
      ctx.addIssue({
        code: "custom",
        path: ["evidenceUrl"],
        message: "已核验的报告要附上官方导出或截图的链接，或在说明里写明核验依据",
      });
    }
  });
export type SaveStoreReportInput = z.output<typeof saveStoreReportInput>;

/** 运营总览按上海自然日与多周期（最近7天/日/周/月/年/自定义）查看推广数据；不传时默认最近 7 个自然日（含今日）（PRD 3.2.7）。 */
export const promotionOverviewQuery = z
  .object({
    day: ymd.optional(),
    period: z.enum(overviewPeriodTypes).optional(),
    start: ymd.optional(),
    end: ymd.optional(),
    platform: z.string().trim().max(48).optional(),
    contentId: uuid.optional(),
    account: z.string().trim().max(120).optional(),
    placement: z.enum(["all", ...publishPlacements]).optional(),
    trafficType: z.enum(["all", ...trafficTypes]).optional(),
    publishInstance: z.string().trim().max(64).optional(),
    coverageStatus: z.enum(["all", "verified", "pending", "insufficient", "no_access"]).optional(),
    mode: z.enum(["all", "direct", "landing"]).optional(),
    sourceDetection: z.enum(["all", "valid_src", "unrecognized"]).optional(),
    sortBy: z.enum(["visits", "ios_installs", "android_acquisitions"]).optional(),
    videoSortBy: z.enum(["visits", "platforms", "instances"]).optional(),
  })
  .superRefine((q, ctx) => {
    if (q.day && !isValidYmd(q.day)) {
      ctx.addIssue({ code: "custom", path: ["day"], message: "请选择有效的日期" });
    }
    if (q.start && !isValidYmd(q.start)) {
      ctx.addIssue({ code: "custom", path: ["start"], message: "请选择完整、有效的开始日期" });
    }
    if (q.end && !isValidYmd(q.end)) {
      ctx.addIssue({ code: "custom", path: ["end"], message: "请选择完整、有效的结束日期" });
    }
    if (q.start && q.end && q.end < q.start) {
      ctx.addIssue({ code: "custom", path: ["end"], message: "开始日期不能晚于结束日期" });
    }
  });
export type PromotionOverviewQuery = z.output<typeof promotionOverviewQuery>;

// ───── V4.11.5 全平台推广链接字典、主链接、渠道映射与外部指标同步 ─────

export const RESERVED_SOURCE_CODES = new Set([
  "all",
  "none",
  "unknown",
  "unrecognized",
  "direct",
  "src",
  "pub",
  "store",
  "ios",
  "android",
  "admin",
  "api",
  "system",
  "default",
  "null",
  "undefined",
  "test",
]);

/** 推广渠道唯一标识：小写英文、数字、下划线或连字符，排除系统保留字（PRD 3.5.5.1 #3）。 */
export const sourceCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "渠道标识只能用小写英文字母、数字、下划线或连字符，1 到 48 位")
  .refine((code) => !RESERVED_SOURCE_CODES.has(code), "该渠道标识为系统保留字，请更换");

export const createPromotionPlatformInput = z.object({
  requestId: uuid,
  displayName: z.string().trim().min(1, "请填写平台名称").max(60, "平台名称最多 60 个字符"),
  sourceCode: sourceCodeSchema,
});
export type CreatePromotionPlatformInput = z.output<typeof createPromotionPlatformInput>;

export const updatePromotionPlatformInput = z
  .object({
    platformId: uuid,
    displayName: z.string().trim().min(1, "请填写平台名称").max(60).optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => v.displayName !== undefined || v.enabled !== undefined, { message: "没有要修改的内容" });
export type UpdatePromotionPlatformInput = z.output<typeof updatePromotionPlatformInput>;

export const attributionScopes = [
  "content_platform",
  "content",
  "shared_campaign",
  "plain_store_clicks_only",
] as const;
export type AttributionScope = (typeof attributionScopes)[number];
export const ATTRIBUTION_SCOPE_LABELS: Record<AttributionScope, string> = {
  content_platform: "内容 × 平台独立活动",
  content: "内容级共享活动",
  shared_campaign: "活动级共享目标",
  plain_store_clicks_only: "普通商店页（仅点击）",
};

/** 创建或复用主推广链接（带 requestId 幂等，PRD 3.5.5.1 #2/#6）。 */
export const ensureMasterLinkInput = z.object({
  requestId: uuid,
  contentId: uuid,
  entryType: z.enum(promotionEntryTypes).default("post"),
  mode: z.enum(promotionModes).default("direct"),
  /** 可选自定义短链路径（如 grad-a）；不填时由系统按内容/活动生成稳定短码 */
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/, "短链路径只能用小写字母、数字、下划线或连字符，2 到 48 位")
    .optional(),
  /** 可选覆盖的双店官方推广链接（不填时继承受控后台预置配置） */
  iosStoreUrl: optionalUrl("App Store 官方推广链接"),
  androidStoreUrl: optionalUrl("Google Play 官方推广链接"),
  iosFallbackMode: z.enum(iosFallbackModes).optional(),
  videoId: z.string().trim().max(80).optional(),
  activityId: z.string().trim().max(80).optional(),
});
export type EnsureMasterLinkInput = z.output<typeof ensureMasterLinkInput>;

/** 更新主链接双店目标或渠道级活动目标（生成新配置版本，不新建主链接、不改历史回执）。 */
export const updateMasterLinkTargetsInput = z
  .object({
    requestId: uuid,
    masterLinkId: uuid,
    iosStoreUrl: optionalUrl("App Store 官方推广链接"),
    androidStoreUrl: optionalUrl("Google Play 官方推广链接"),
    iosFallbackMode: z.enum(iosFallbackModes),
    iosAttributionScope: z.enum(attributionScopes).default("content"),
    androidAttributionScope: z.enum(["content_platform", "content", "shared_campaign"]).default("content"),
    reason: z.string().trim().min(1, "请填写变更原因").max(300),
  })
  .superRefine((v, ctx) => {
    if (!v.iosStoreUrl && !v.androidStoreUrl) {
      ctx.addIssue({
        code: "custom",
        path: ["iosStoreUrl"],
        message: "请至少配置 App Store 或 Google Play 其中一个官方推广地址",
      });
    }
  });
export type UpdateMasterLinkTargetsInput = z.output<typeof updateMasterLinkTargetsInput>;

/** 为主链接的某个渠道配置独立官方活动目标（PRD 3.5.5.1 #5）。 */
export const upsertChannelTargetInput = z.object({
  requestId: uuid,
  masterLinkId: uuid,
  sourceCode: sourceCodeSchema,
  iosUrl: optionalUrl("iOS 渠道独立活动链接"),
  androidUrl: optionalUrl("Android 渠道独立活动链接"),
  iosCampaignToken: z.string().trim().max(120).optional(),
  androidUtmSource: z.string().trim().max(120).optional(),
  androidUtmCampaign: z.string().trim().max(120).optional(),
  verified: z.boolean().default(false),
});
export type UpsertChannelTargetInput = z.output<typeof upsertChannelTargetInput>;

/** 发前双端试跳核验记录（PRD 3.5.5.1 #7）。 */
export const verifyMasterLinkInput = z.object({
  requestId: uuid,
  masterLinkId: uuid,
  testedDevices: z.array(z.enum(["ios", "android", "other"])).min(1, "请至少选择一种已完成试跳的设备"),
  note: z.string().trim().min(1, "请填写核验记录说明").max(500),
});
export type VerifyMasterLinkInput = z.output<typeof verifyMasterLinkInput>;

/**
 * 外部指标同步/导入（Meta Ads 只读、社媒原生指标、App 内分析；PRD 3.5.5.3）。
 * 同一 canonicalKey 只保留最新核验版本，不叠加重复导入。
 */
export const externalMetricSources = ["meta_ads", "instagram", "facebook", "x", "app_analytics"] as const;
export type ExternalMetricSource = (typeof externalMetricSources)[number];

export const saveExternalMetricInput = z
  .object({
    requestId: uuid,
    source: z.enum(externalMetricSources),
    scopeType: z.enum(["app_overall", "campaign", "content", "platform", "publish_instance", "ad"]),
    scopeKey: z.string().trim().min(1, "请填写归属范围标识").max(160),
    windowStart: ymd,
    windowEnd: ymd,
    windowTimezone: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .refine(isTimeZone, "窗口时区不是有效的时区名")
      .default("Asia/Shanghai"),
    status: z.enum(storeReportStatuses).default("verified"),
    /** Meta Ads 指标（按币种） */
    currency: z.string().trim().toUpperCase().max(10).optional(),
    spend: z.number().min(0).nullable().optional(),
    impressions: z.number().int().min(0).nullable().optional(),
    linkClicks: z.number().int().min(0).nullable().optional(),
    /** 社媒视频/帖子原生指标 */
    views: z.number().int().min(0).nullable().optional(),
    reach: z.number().int().min(0).nullable().optional(),
    stickerClicks: z.number().int().min(0).nullable().optional(),
    likes: z.number().int().min(0).nullable().optional(),
    replies: z.number().int().min(0).nullable().optional(),
    reposts: z.number().int().min(0).nullable().optional(),
    /** App 内分析事件 */
    firstOpens: z.number().int().min(0).nullable().optional(),
    firstSuccessfulSaves: z.number().int().min(0).nullable().optional(),
    revisitsOrRerecords: z.number().int().min(0).nullable().optional(),
    /** 关联的推广编号（仅可靠来源时填写） */
    trackingId: z.string().trim().max(64).optional(),
    adId: z.string().trim().max(80).optional(),
    paidType: z.enum(["organic", "paid", "unknown"]).default("unknown"),
    evidenceUrl: optionalUrl("官方导出或证据链接"),
    note: z.string().trim().max(500).default(""),
  })
  .superRefine((m, ctx) => {
    if (m.windowEnd < m.windowStart) {
      ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "统计窗口结束日期不能早于开始日期" });
    }
    if (m.source === "meta_ads" && m.spend !== undefined && m.spend !== null && !m.currency) {
      ctx.addIssue({ code: "custom", path: ["currency"], message: "Meta 广告花费必须标明币种（如 USD）" });
    }
  });
export type SaveExternalMetricInput = z.output<typeof saveExternalMetricInput>;

/** 官方商店报告 CSV 预览校验（不落库，返回逐行校验、重复与更正识别，PRD 3.5.5.3）。 */
export const previewStoreReportsCsvInput = z.object({
  csv: z.string().trim().min(1, "请上传或粘贴 CSV 内容").max(500_000, "CSV 内容超过限制"),
});
export type PreviewStoreReportsCsvInput = z.output<typeof previewStoreReportsCsvInput>;

/** 官方商店报告 CSV 核验导入（带 requestId 幂等，按真实业务键去重并保留更正历史）。 */
export const importStoreReportsCsvInput = z.object({
  requestId: uuid,
  csv: z.string().trim().min(1, "请上传或粘贴 CSV 内容").max(500_000, "CSV 内容超过限制"),
  note: z.string().trim().min(1, "请填写核验意见或更正原因").max(500, "核验说明最多 500 个字符"),
});
export type ImportStoreReportsCsvInput = z.output<typeof importStoreReportsCsvInput>;

/** 双端选择页上的用户手动选店动作：保留原始访问 OS，单独记录实际目标商店（PRD 3.5.5.2 #6）。 */
export const dualStoreChoiceInput = z.object({
  code: promotionCode,
  targetStore: z.enum(storePlatforms),
  visitEventId: uuid.optional(),
  src: z.string().trim().max(48).optional(),
  pub: z.string().trim().max(80).optional(),
  test: z.boolean().default(false),
});
export type DualStoreChoiceInput = z.output<typeof dualStoreChoiceInput>;
