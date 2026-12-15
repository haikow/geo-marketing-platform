// core 的组装点。页面、HTTP API、MCP、后台任务都从这里拿到同一套服务。

import type { ActorVia } from "@geo-platform/db";
import { type Db, getDb } from "@geo-platform/db";
import type { LlmGateway } from "@geo-platform/llm";
import { DomainError } from "@geo-platform/shared";
import { type Actor, requireAdmin, requireScope, systemActor } from "./actor.ts";
import {
  type AssetStore,
  type AssetView,
  type ChannelAccountView,
  type EffectiveCatalog,
  findAssetByKey,
  getChannelAccount,
  getEffectiveCatalog,
  listAssets,
  listChannelAccounts,
  SETTING_KEYS,
  setSetting,
  type UploadedAsset,
  uploadAsset,
} from "./catalog.ts";
import {
  countContents,
  getContentDetail,
  getVersionSnapshot,
  listContents,
  saveDraft,
} from "./content/service.ts";
import {
  addCreator,
  type CreatorDetailView,
  type CreatorEventView,
  type CreatorList,
  type CreatorTriageResult,
  type CreatorView,
  claimCreator,
  getCreator,
  listCreators,
  logCreatorEvent,
  triageCreator,
  updateCreator,
} from "./creators/service.ts";
import {
  acceptTopic,
  adoptContentAdvice,
  adoptIdeaCandidate,
  candidateJobFor,
  contentAdviceJobFor,
  GENERATION_JOB_NAME,
  type GenerationDeps,
  getJob,
  getQuota,
  listTodayJobs,
  type Queue,
  type QuotaView,
  requestAssetDraft,
  requestContentAdvice,
  requestIdeaCandidate,
  requestIdeaDraft,
  requestTopics,
  requestViralBreakdown,
  requestViralCommentInsight,
  resolveDailyLimit,
  retryJob,
  runGenerationJob,
  runStaleQueuedJobs,
  type SynthesizeVideoResult,
  synthesizeContentVideo,
  viralBreakdownJobFor,
  viralCommentInsightJobFor,
} from "./generation/service.ts";
import type { VideoSynthesizer } from "./generation/video-synthesizer.ts";
import {
  deferSeoRecheck,
  getCitation,
  getEvidence,
  listEvidence,
  recheckGeo,
  recheckSeo,
  registerGeoBaseline,
  registerSeoBaseline,
  saveEvidenceNote,
} from "./geo/service.ts";
import {
  type CreateEmployeeInput,
  createEmployee,
  disableEmployee,
  type EmployeeView,
  enableEmployee,
  findEmployeeByUsername,
  getEmployee,
  listEmployees,
  resetPassword,
  setPostingEligible,
} from "./identity/admin.ts";
import { type Auth, getAuth } from "./identity/auth.ts";
import { resolveActor } from "./identity/session.ts";
import { type SignInResult, signInWithPassword } from "./identity/sign-in.ts";
import type { BotTokenView } from "./identity/tokens.ts";
import { createBotToken, createOwnBotToken, listBotTokens, revokeBotToken } from "./identity/tokens.ts";
import {
  getLlmSettings,
  type LlmSettingsView,
  type LlmTestResult,
  pingLlm,
  resolveLlmConfig,
  testLlmSettings,
  updateLlmSettings,
} from "./llm-settings.ts";
import {
  type CsvImportResult,
  type CsvPreviewResult,
  type ExternalMetricView,
  importStoreReportsCsv,
  previewStoreReportsCsv,
  saveExternalMetric,
} from "./promotion/analytics.ts";
import {
  createPromotionPlatform,
  ensureMasterLink,
  getDualStoreFallbackPageData,
  getMasterLinkForContent,
  listPromotionMappings,
  listPromotionPlatforms,
  resolveDualStoreChoice,
  resolveSmartRedirect,
  serializeMappingsCsv,
  updateMasterLinkTargets,
  updatePromotionPlatform,
  upsertChannelTarget,
  verifyMasterLink,
} from "./promotion/master-links.ts";
import {
  bindPromotion,
  getBinding,
  getCampaignFunnel,
  getFunnel,
  getPromotionConfig,
  getPromotionOverview,
  listCampaignClicks,
  listClicks,
  recordArrival,
  recordEntryVisit,
  recordStoreClick,
  saveStoreReport,
  setPromotionConfig,
} from "./promotion/service.ts";
import { confirmBatchPublish, confirmPublish, rescheduleTask } from "./publishing/confirm.ts";
import {
  defaultPhonePublisher,
  type PhonePublisher,
  type PhonePublishOutput,
  type PhonePublishRequest,
} from "./publishing/phone-publisher.ts";
import {
  correctReceipt,
  getPublishTask,
  listPublishTasks,
  operateTask,
  type PhonePublishTaskResult,
  publishTaskOnPhone,
} from "./publishing/service.ts";
import {
  type DualVideoSynthesizer,
  defaultDualVideoSynthesizer,
  type JianYingDraftExportBundle,
} from "./shooting/ffmpeg-remix.ts";
import {
  type AssetClipView,
  autoSliceAssetToClips,
  createAssetClip,
  createShootingOrder,
  exportShootingOrderJianYingDraft,
  getShootingOrder,
  listAssetClips,
  listShootingOrders,
  type ShootingOrderDetailView,
  type ShootingOrderList,
  synthesizeShootingOrder,
  updateShootingOrder,
  updateShootingShot,
} from "./shooting/service.ts";
import { applyTaskEvent, pauseUnpublishedTasksForOwner } from "./tasks.ts";
import {
  defaultViralPhoneCollector,
  defaultViralUrlIngestor,
  type ViralPhoneCollectOutput,
  type ViralPhoneCollector,
  type ViralPhoneCollectRequest,
  type ViralUrlIngestor,
} from "./viral/phone-collector.ts";
import {
  collectViralPostCommentsOnPhone,
  findReadableViralMedia,
  getViralFunnelReport,
  getViralIdeaSeed,
  getViralPost,
  getViralSource,
  importFromInstaHub,
  ingestViralUrl,
  lastViralImport,
  listViralPosts,
  saveViralBreakdown,
  setViralArchived,
  setViralSource,
  syncViralPostComments,
  type ViralFunnelReport,
  type ViralIdeaSeedOptions,
  type ViralIdeaSeedView,
  type ViralImportResult,
  type ViralMediaLookup,
  type ViralPostCommentSyncResult,
  type ViralPostList,
  type ViralPostPhoneCollectResult,
  type ViralPostView,
  type ViralSourceView,
  type ViralUrlIngestResult,
} from "./viral/service.ts";

/**
 * 受控操作的身份门槛：规则在 actor.ts 的 requireAdmin 里，这里保留“原样返回操作者”的写法，
 * 调用处可以直接把它传给后面的函数。
 */
function adminOnly(actor: Actor): Actor {
  requireAdmin(actor);
  return actor;
}

export interface CoreDeps {
  db: Db;
  /** 测试里注入假的模型网关；不注入时按“模型接入”里保存的配置调用。 */
  llm: LlmGateway | null;
  queue: Queue | null;
  now: () => Date;
  /** 上传文件的存放处。应用在启动时接入；没有接入时不能上传。 */
  assetStore: AssetStore | null;
  /** 短视频合成器；测试里可注入假实现，默认走本机 FFmpeg。 */
  videoSynthesizer?: VideoSynthesizer | null;
  /** 单帖真机自动开评采集器；测试里注入假实现，默认走本机 instaHub + USB adb。 */
  viralPhoneCollector?: ViralPhoneCollector | null;
  /** 单链即抓入库驱动器；测试里注入假实现，默认走本机 instaHub。 */
  viralUrlIngestor?: ViralUrlIngestor | null;
  /** 双版混剪短视频合成器；测试里注入假实现，默认走本机 FFmpeg。 */
  dualVideoSynthesizer?: DualVideoSynthesizer | null;
  /** 真机发帖驱动器；测试里注入假实现，默认走本机 instaHub post + USB adb。 */
  phonePublisher?: PhonePublisher | null;
}

export interface Core {
  readonly deps: GenerationDeps;
  content: {
    saveDraft(actor: Actor, raw: unknown): ReturnType<typeof saveDraft>;
    listContents(actor: Actor, raw: unknown): ReturnType<typeof listContents>;
    getContentDetail(actor: Actor, contentId: string): ReturnType<typeof getContentDetail>;
    getVersionSnapshot(
      actor: Actor,
      contentId: string,
      versionId: string,
    ): ReturnType<typeof getVersionSnapshot>;
    countContents(ownerId: string): ReturnType<typeof countContents>;
  };
  generation: {
    requestTopics(actor: Actor, raw: unknown): ReturnType<typeof requestTopics>;
    acceptTopic(actor: Actor, raw: unknown): ReturnType<typeof acceptTopic>;
    /** 按创作想法直接成稿；成稿是“待确认”的 AI 稿 */
    requestIdeaDraft(actor: Actor, raw: unknown): ReturnType<typeof requestIdeaDraft>;
    /** 修改创作想法：只生成供预览的候选，不动现有稿件 */
    requestIdeaCandidate(actor: Actor, raw: unknown): ReturnType<typeof requestIdeaCandidate>;
    /** 采用候选：新建待确认版本接替当前版本 */
    adoptIdeaCandidate(actor: Actor, raw: unknown): ReturnType<typeof adoptIdeaCandidate>;
    /** 用 Hydrogen 多模态拆解爆款视频与文案，自动保存到本人的拆解记录 */
    requestViralBreakdown(actor: Actor, raw: unknown): ReturnType<typeof requestViralBreakdown>;
    /** 某条爆款当天未完成的 Hydrogen 拆解任务 */
    viralBreakdownJobFor(actor: Actor, postId: string): ReturnType<typeof viralBreakdownJobFor>;
    /** 运营下达指令让 Hydrogen 深度分析单条爆款帖子已回传的评论区洞察 */
    requestViralCommentInsight(actor: Actor, raw: unknown): ReturnType<typeof requestViralCommentInsight>;
    /** 某条爆款当天未完成的 Hydrogen 评论洞察任务 */
    viralCommentInsightJobFor(actor: Actor, postId: string): ReturnType<typeof viralCommentInsightJobFor>;
    /** 用 Hydrogen 诊断当前稿件（结合已选图片/视频与版位）并给出优化建议 */
    requestContentAdvice(actor: Actor, raw: unknown): ReturnType<typeof requestContentAdvice>;
    /** 某篇稿件当天未完成的 Hydrogen 诊断建议任务 */
    contentAdviceJobFor(actor: Actor, contentId: string): ReturnType<typeof contentAdviceJobFor>;
    /** 一键采用当前版本上的 Hydrogen 润色文案与分镜，新建待确认版本 */
    adoptContentAdvice(actor: Actor, raw: unknown): ReturnType<typeof adoptContentAdvice>;
    /** 用 Hydrogen 直接识别已选授权视频或图片生成候选或新稿 */
    requestAssetDraft(actor: Actor, raw: unknown): ReturnType<typeof requestAssetDraft>;
    /** 基于分镜脚本与授权产品图片一键合成 9:16 短视频 MP4 并挂入稿件 */
    synthesizeVideo(actor: Actor, raw: unknown): Promise<SynthesizeVideoResult>;
    retryJob(actor: Actor, jobId: string): ReturnType<typeof retryJob>;
    getJob(actor: Actor, jobId: string): ReturnType<typeof getJob>;
    /** 后台进程调用 */
    runJob(jobId: string): Promise<void>;
    /** worker 兜底：执行排队超过 olderThan 仍未开始的任务，返回执行数量。 */
    runStaleQueued(olderThan: Date): Promise<number>;
    /** 某人今日的 AI 请求用量（只读） */
    getQuota(actor: Actor): Promise<QuotaView>;
    /** 某人当天还没处理完的生成任务；页面刷新后据此接着显示生成中、待选择或失败 */
    todayJobs(actor: Actor): ReturnType<typeof listTodayJobs>;
    /** 某篇稿件当天还没处理完的“修改想法”候选；别人的稿件与不存在的稿件都报 NOT_FOUND */
    candidateJobFor(actor: Actor, contentId: string): ReturnType<typeof candidateJobFor>;
  };
  geo: {
    /** 某个页签（seo / geo）下本人的全部监测证据 */
    listEvidence(actor: Actor, scope: "seo" | "geo"): ReturnType<typeof listEvidence>;
    getEvidence(actor: Actor, raw: unknown): ReturnType<typeof getEvidence>;
    /** 以下登记类接口都带 requestId，重复提交返回同一条记录 */
    registerSeoBaseline(actor: Actor, raw: unknown): ReturnType<typeof registerSeoBaseline>;
    recheckSeo(actor: Actor, raw: unknown): ReturnType<typeof recheckSeo>;
    deferSeoRecheck(actor: Actor, raw: unknown): ReturnType<typeof deferSeoRecheck>;
    registerGeoBaseline(actor: Actor, raw: unknown): ReturnType<typeof registerGeoBaseline>;
    recheckGeo(actor: Actor, raw: unknown): ReturnType<typeof recheckGeo>;
    saveEvidenceNote(actor: Actor, raw: unknown): ReturnType<typeof saveEvidenceNote>;
    /** “在新选题中引用”：把一条证据整理成创作入口的证据摘要 */
    getCitation(actor: Actor, raw: unknown): ReturnType<typeof getCitation>;
  };
  promotion: {
    /** App 推广的接入配置（App、活动、落地页、双店地址）。登录后可读，修改要求管理范围。 */
    getConfig(): ReturnType<typeof getPromotionConfig>;
    setConfig(actor: Actor, raw: unknown): ReturnType<typeof setPromotionConfig>;
    /** 发布目的（幂等）：普通内容停用当前的推广入口，App 推广绑定入口；getBinding 取稿件当前生效的那一份 */
    bindPromotion(actor: Actor, raw: unknown): ReturnType<typeof bindPromotion>;
    getBinding(actor: Actor, contentId: string): ReturnType<typeof getBinding>;
    /** 推广漏斗与官方商店数据：只有发帖资格的员工能看、能登记 */
    getFunnel(actor: Actor, taskId: string): ReturnType<typeof getFunnel>;
    /** 共用主页汇总：从一条 App 推广任务看同一个活动的共用入口和活动级结果 */
    getCampaignFunnel(actor: Actor, taskId: string): ReturnType<typeof getCampaignFunnel>;
    saveStoreReport(actor: Actor, raw: unknown): ReturnType<typeof saveStoreReport>;
    /** 某个任务、或当前活动下全部入口的跳转与到达记录，新的在前 */
    listClicks(actor: Actor, taskId: string): ReturnType<typeof listClicks>;
    listCampaignClicks(actor: Actor): ReturnType<typeof listCampaignClicks>;
    /** 运营总览：按上海自然日看当前活动的过程指标和官方结果 */
    getOverview(actor: Actor, raw: unknown): ReturnType<typeof getPromotionOverview>;
    /** 推广链路上的三个公开动作：访客没有登录，所以不经过操作者，也不提供给 bot 令牌 */
    recordEntryVisit(raw: unknown): ReturnType<typeof recordEntryVisit>;
    recordArrival(raw: unknown): ReturnType<typeof recordArrival>;
    recordStoreClick(raw: unknown): ReturnType<typeof recordStoreClick>;
    /** 主推广链接与平台字典：管理员维护，登录后可读 */
    listPlatforms(includeDisabled?: boolean): ReturnType<typeof listPromotionPlatforms>;
    createPlatform(actor: Actor, raw: unknown): ReturnType<typeof createPromotionPlatform>;
    updatePlatform(actor: Actor, raw: unknown): ReturnType<typeof updatePromotionPlatform>;
    /** 确保（或更新）一条主推广链接；幂等，重复提交返回已有记录 */
    ensureMasterLink(actor: Actor, raw: unknown): ReturnType<typeof ensureMasterLink>;
    updateMasterLinkTargets(actor: Actor, raw: unknown): ReturnType<typeof updateMasterLinkTargets>;
    upsertChannelTarget(actor: Actor, raw: unknown): ReturnType<typeof upsertChannelTarget>;
    verifyMasterLink(actor: Actor, raw: unknown): ReturnType<typeof verifyMasterLink>;
    /** 取某篇稿件对应的主推广链接 */
    getMasterLinkForContent(actor: Actor, contentId: string): ReturnType<typeof getMasterLinkForContent>;
    /** /r/[slug] 智能跳转：设备识别 → 渠道分流 → 商店直跳或双店落地页 */
    resolveSmartRedirect(
      input: Parameters<typeof resolveSmartRedirect>[1],
    ): ReturnType<typeof resolveSmartRedirect>;
    /** /promo/[trackingId] 双店选择页上的用户手动选店动作：保留原设备 OS，记录实际目标端跳转 */
    resolveDualStoreChoice(
      raw: unknown,
      meta?: Parameters<typeof resolveDualStoreChoice>[2],
    ): ReturnType<typeof resolveDualStoreChoice>;
    /** /promo/[trackingId] 双店落地页数据 */
    getDualStoreFallbackPageData(
      code: string,
      src?: string | null,
    ): ReturnType<typeof getDualStoreFallbackPageData>;
    /** 全部推广链接的平铺映射（查询与导出 CSV） */
    listMappings(actor: Actor): ReturnType<typeof listPromotionMappings>;
    serializeMappingsCsv: typeof serializeMappingsCsv;
    /** 官方商店报表 CSV 预览与幂等导入（PRD 3.5.5.3） */
    previewStoreReportsCsv(actor: Actor, raw: unknown): Promise<CsvPreviewResult>;
    importStoreReportsCsv(actor: Actor, raw: unknown): Promise<CsvImportResult>;
    /** 外部只读指标登记/同步（Meta Ads 币种花费、社媒原生指标、App 内业务事件） */
    saveExternalMetric(actor: Actor, raw: unknown): Promise<ExternalMetricView>;
  };
  identity: {
    auth(): Auth;
    /** 登录。失败原因对外统一，调用方只需把 message 显示出来。 */
    signIn(input: { username: string; password: string }, headers?: Headers): Promise<SignInResult>;
    resolveActor(headers: Headers, via?: ActorVia): ReturnType<typeof resolveActor>;
    getEmployee(userId: string): Promise<EmployeeView | null>;
    findEmployeeByUsername(username: string): ReturnType<typeof findEmployeeByUsername>;
    listEmployees(): ReturnType<typeof listEmployees>;
    /** 员工自助：用自己的浏览器会话创建自己的 bot 令牌，范围不能超过本人。 */
    createOwnBotToken(
      actor: Actor,
      input: { name: string; scopes: readonly string[]; expiresAt?: Date | null },
    ): Promise<{ token: string; view: BotTokenView }>;
    /** 本人撤销自己的令牌；撤销他人的需要 admin 范围。 */
    revokeBotToken(actor: Actor, tokenId: string): ReturnType<typeof revokeBotToken>;
    /** 查看本人的令牌；查看他人的需要 admin 范围。bot 令牌不能管理令牌。 */
    listBotTokens(actor: Actor, ownerId?: string): ReturnType<typeof listBotTokens>;
    /** 以下为受控操作：后台脚本或具 admin 范围的身份使用。 */
    createEmployee(input: CreateEmployeeInput, actor?: Actor): Promise<EmployeeView>;
    disableEmployee(userId: string, reason: string, actor?: Actor): Promise<{ pausedTasks: number }>;
    enableEmployee(userId: string, actor?: Actor): Promise<void>;
    resetPassword(userId: string, newPassword: string, actor?: Actor): Promise<void>;
    setPostingEligible(userId: string, eligible: boolean, actor?: Actor): Promise<{ pausedTasks: number }>;
    /** 直接为指定员工签发令牌，不经过身份门槛。只有后台脚本使用。 */
    createBotToken(input: {
      ownerId: string;
      name: string;
      scopes: readonly string[];
      expiresAt?: Date | null;
      createdBy: string;
    }): Promise<{ token: string; view: BotTokenView }>;
  };
  settings: {
    getDailyLimit(): Promise<number>;
    setDailyLimit(perOwner: number, actor?: Actor): Promise<void>;
    /** “模型接入”的当前配置（不含密钥明文）。读取和修改都要求管理范围。 */
    getLlm(actor: Actor): Promise<LlmSettingsView>;
    /** 只传要改的项；API Key 省略表示不变，传空字符串表示清除。 */
    updateLlm(input: unknown, actor: Actor): Promise<LlmSettingsView>;
    /** 用页面上填的值真的调用一次模型，验证连得上、也能按格式返回。 */
    testLlm(input: unknown, actor: Actor): Promise<LlmTestResult>;
    /** 当前生效的模型名称与超时时间，页面上展示给员工看，并据此决定等多久。 */
    currentLlm(): Promise<{ model: string; timeoutMs: number }>;
    /** 连通性检查（受控后台的 llm-ping）。 */
    pingLlm(): Promise<{ ok: boolean; detail?: string; model: string }>;
  };
  catalog: {
    getEffectiveCatalog(): Promise<EffectiveCatalog>;
    getChannelAccount(): Promise<ChannelAccountView | null>;
    listChannelAccounts(): Promise<ChannelAccountView[]>;
    /** 可选素材：素材库预置的与本人上传的 */
    listAssets(ownerId: string | null): Promise<AssetView[]>;
    /** 上传已获授权的图片（幂等） */
    uploadAsset(actor: Actor, raw: unknown): Promise<UploadedAsset>;
    /** 读取上传文件前核对归属：素材库的人人可读，上传的只有上传者本人可读。无权或查不到返回 null。 */
    findReadableAsset(actor: Actor, storageKey: string): Promise<{ mimeType: string } | null>;
  };
  publishing: {
    /** 确认发布：发布前检查、锁定版本、建立计划与任务（幂等） */
    confirm(actor: Actor, raw: unknown): ReturnType<typeof confirmPublish>;
    /** V4.11.6 多目标批量确认或提交人工审批：逐目标独立锁定账号、版位、时间与渠道短链（幂等） */
    confirmBatch(actor: Actor, raw: unknown): ReturnType<typeof confirmBatchPublish>;
    listTasks(actor: Actor, raw: unknown): ReturnType<typeof listPublishTasks>;
    getTask(actor: Actor, taskId: string): ReturnType<typeof getPublishTask>;
    /** 人工办理：开始办理、登记回执、对账、取消、恢复、检查是否到期 */
    operateTask(actor: Actor, taskId: string, raw: unknown): ReturnType<typeof operateTask>;
    /** 改期 / 切换方式：新计划和新任务替代还没开始的旧任务（幂等） */
    reschedule(actor: Actor, taskId: string, raw: unknown): ReturnType<typeof rescheduleTask>;
    /** 更正成功任务的回执：只改链接或时间，或撤销误记的成功 */
    correctReceipt(actor: Actor, taskId: string, raw: unknown): ReturnType<typeof correctReceipt>;
    /** 通过本机 instaHub 将已获确认的发布任务推到手机确认页（--stay）或真机直发并回填回执（--publish） */
    publishOnPhone(actor: Actor, taskId: string, raw: unknown): Promise<PhonePublishTaskResult>;
  };
  tasks: {
    applyTaskEvent: typeof applyTaskEvent;
  };
  viral: {
    /** 数据来源目录（instaHub 的 pc 目录）：页面保存的值优先于环境变量。读取和修改要求管理范围。 */
    getSource(actor: Actor): Promise<ViralSourceView>;
    setSource(actor: Actor, raw: unknown): Promise<ViralSourceView>;
    /** 从 instaHub 导入最新数据（幂等）。受控操作；只有运维命令可以在请求里带 dir。 */
    importFromInstaHub(actor: Actor, raw: unknown): Promise<ViralImportResult>;
    /** 上一次导入的结果；还没导入过为 null */
    lastImport(): Promise<ViralImportResult | null>;
    /** 爆款库列表与计数（全公司共享，人人可看） */
    listPosts(actor: Actor, raw: unknown): Promise<ViralPostList>;
    getPost(actor: Actor, postId: string): Promise<ViralPostView>;
    /** 只读同步单条帖子在已保存导出目录（out/comments.jsonl）里最新回传的评论（带 requestId 幂等） */
    syncPostComments(actor: Actor, postId: string, raw: unknown): Promise<ViralPostCommentSyncResult>;
    /** 页面一键驱动本机 USB 手机打开该帖评论区滑动采集、回传并同步入库（带 requestId 幂等） */
    collectPostCommentsOnPhone(
      actor: Actor,
      postId: string,
      raw: unknown,
    ): Promise<ViralPostPhoneCollectResult>;
    /** 保存我对这条帖子的拆解；每人一份，互相看不到 */
    saveBreakdown(actor: Actor, postId: string, raw: unknown): Promise<ViralPostView>;
    /** 归档 / 恢复（受控操作） */
    setArchived(actor: Actor, postId: string, raw: unknown): Promise<ViralPostView>;
    /** “参考它创作”：带进创作入口的一句话及推荐形态；成稿仍是待确认的 AI 稿 */
    getIdeaSeed(actor: Actor, postId: string, options?: ViralIdeaSeedOptions): Promise<ViralIdeaSeedView>;
    /** 粘贴单帖链接秒抓无水印原片/封面与评论入库，并自动沉淀作者进达人候选池（带 requestId 幂等） */
    ingestUrl(actor: Actor, raw: unknown): Promise<ViralUrlIngestResult>;
    /** 渠道与采集词入池转化漏斗报告（含零产出低效词预警） */
    getFunnelReport(actor: Actor): Promise<ViralFunnelReport>;
    /** 读取爆款帖子的媒体文件前核对权限，返回存储里的键和格式。无权时抛错，查不到返回 null。 */
    findReadableMedia(actor: Actor, storageKey: string): Promise<ViralMediaLookup | null>;
  };
  creators: {
    /** 达人库列表、各状态计数，以及我今天该跟进的 */
    list(actor: Actor, raw: unknown): Promise<CreatorList>;
    get(actor: Actor, creatorId: string): Promise<CreatorDetailView>;
    /** 手工登记一位达人（幂等）；登记的人就是负责人 */
    add(actor: Actor, raw: unknown): Promise<CreatorView>;
    /** 修改达人资料：只有负责人和管理员能改 */
    update(actor: Actor, creatorId: string, raw: unknown): Promise<CreatorView>;
    /** 认领还没人负责的达人 */
    claim(actor: Actor, creatorId: string): Promise<CreatorView>;
    /** 登记一条建联记录（幂等）：邀约、回复、跟进、拒绝或备注 */
    logEvent(actor: Actor, creatorId: string, raw: unknown): Promise<CreatorEventView>;
    /** 达人审核台一秒分流（A 通过并保存破冰草稿 / D 不通过并记录拒因 / S 待定，带 requestId 幂等） */
    triage(actor: Actor, creatorId: string, raw: unknown): Promise<CreatorTriageResult>;
  };
  shooting: {
    listClips(actor: Actor, raw?: unknown): Promise<AssetClipView[]>;
    createClip(actor: Actor, raw: unknown): Promise<AssetClipView>;
    autoSliceClips(actor: Actor, raw: unknown): Promise<AssetClipView[]>;
    createOrder(actor: Actor, raw: unknown): Promise<ShootingOrderDetailView>;
    listOrders(actor: Actor, raw?: unknown): Promise<ShootingOrderList>;
    getOrder(actor: Actor, orderId: string): Promise<ShootingOrderDetailView>;
    updateOrder(actor: Actor, orderId: string, raw: unknown): Promise<ShootingOrderDetailView>;
    updateShot(actor: Actor, orderId: string, shotId: string, raw: unknown): Promise<ShootingOrderDetailView>;
    synthesizeOrder(actor: Actor, orderId: string, raw: unknown): Promise<ShootingOrderDetailView>;
    exportJianYingDraft(actor: Actor, orderId: string): Promise<JianYingDraftExportBundle>;
  };
}

function createCore(overrides: Partial<CoreDeps> = {}): Core {
  const deps: GenerationDeps = {
    db: overrides.db ?? getDb(),
    llm: overrides.llm ?? null,
    queue: overrides.queue ?? globalThis.__geoPlatformQueue ?? null,
    now: overrides.now ?? (() => new Date()),
    assetStore: overrides.assetStore ?? globalThis.__geoPlatformAssetStore ?? null,
    videoSynthesizer: overrides.videoSynthesizer ?? null,
  };
  const { db } = deps;
  const auth = () => getAuth();
  const viralCollector = overrides.viralPhoneCollector ?? defaultViralPhoneCollector;
  const viralUrlIngestor = overrides.viralUrlIngestor ?? defaultViralUrlIngestor;
  const dualSynthesizer = overrides.dualVideoSynthesizer ?? defaultDualVideoSynthesizer;
  const phonePublisher = overrides.phonePublisher ?? defaultPhonePublisher;

  // 受控操作一律写成 async 箭头函数：权限校验失败也走 Promise 拒绝，调用方统一 try/catch 即可。
  return {
    deps,
    content: {
      saveDraft: (actor, raw) => saveDraft(db, actor, raw),
      listContents: (actor, raw) => listContents(db, actor, raw),
      getContentDetail: (actor, contentId) => getContentDetail(db, actor, contentId),
      getVersionSnapshot: (actor, contentId, versionId) =>
        getVersionSnapshot(db, actor, contentId, versionId),
      countContents: (ownerId) => countContents(db, ownerId),
    },
    generation: {
      requestTopics: (actor, raw) => requestTopics(deps, actor, raw),
      acceptTopic: (actor, raw) => acceptTopic(deps, actor, raw),
      requestIdeaDraft: (actor, raw) => requestIdeaDraft(deps, actor, raw),
      requestIdeaCandidate: (actor, raw) => requestIdeaCandidate(deps, actor, raw),
      adoptIdeaCandidate: (actor, raw) => adoptIdeaCandidate(deps, actor, raw),
      requestViralBreakdown: (actor, raw) => requestViralBreakdown(deps, actor, raw),
      viralBreakdownJobFor: (actor, postId) => viralBreakdownJobFor(deps, actor, postId),
      requestViralCommentInsight: (actor, raw) => requestViralCommentInsight(deps, actor, raw),
      viralCommentInsightJobFor: (actor, postId) => viralCommentInsightJobFor(deps, actor, postId),
      requestContentAdvice: (actor, raw) => requestContentAdvice(deps, actor, raw),
      contentAdviceJobFor: (actor, contentId) => contentAdviceJobFor(deps, actor, contentId),
      adoptContentAdvice: (actor, raw) => adoptContentAdvice(deps, actor, raw),
      requestAssetDraft: (actor, raw) => requestAssetDraft(deps, actor, raw),
      synthesizeVideo: (actor, raw) => synthesizeContentVideo(deps, actor, raw),
      retryJob: (actor, jobId) => retryJob(deps, actor, jobId),
      getJob: (actor, jobId) => getJob(deps, actor, jobId),
      getQuota: (actor) => getQuota(deps, actor),
      todayJobs: (actor) => listTodayJobs(deps, actor),
      candidateJobFor: (actor, contentId) => candidateJobFor(deps, actor, contentId),
      runJob: (jobId) => runGenerationJob(deps, jobId),
      runStaleQueued: (olderThan) => runStaleQueuedJobs(deps, olderThan),
    },
    geo: {
      listEvidence: (actor, scope) => listEvidence(db, actor, scope),
      getEvidence: (actor, raw) => getEvidence(db, actor, raw),
      registerSeoBaseline: (actor, raw) => registerSeoBaseline(db, actor, raw),
      recheckSeo: (actor, raw) => recheckSeo(db, actor, raw),
      deferSeoRecheck: (actor, raw) => deferSeoRecheck(db, actor, raw),
      registerGeoBaseline: (actor, raw) => registerGeoBaseline(db, actor, raw),
      recheckGeo: (actor, raw) => recheckGeo(db, actor, raw),
      saveEvidenceNote: (actor, raw) => saveEvidenceNote(db, actor, raw),
      getCitation: (actor, raw) => getCitation(db, actor, raw),
    },
    promotion: {
      getConfig: () => getPromotionConfig(db),
      setConfig: (actor, raw) => setPromotionConfig(db, actor, raw),
      bindPromotion: (actor, raw) => bindPromotion(db, actor, raw),
      getBinding: (actor, contentId) => getBinding(db, actor, contentId),
      getFunnel: (actor, taskId) => getFunnel(db, actor, taskId),
      getCampaignFunnel: (actor, taskId) => getCampaignFunnel(db, actor, taskId),
      saveStoreReport: (actor, raw) => saveStoreReport(db, actor, raw),
      listClicks: (actor, taskId) => listClicks(db, actor, taskId),
      listCampaignClicks: (actor) => listCampaignClicks(db, actor),
      getOverview: (actor, raw) => getPromotionOverview(db, actor, raw),
      recordEntryVisit: (raw) => recordEntryVisit(db, raw),
      recordArrival: (raw) => recordArrival(db, raw),
      recordStoreClick: (raw) => recordStoreClick(db, raw),
      listPlatforms: (includeDisabled = true) => listPromotionPlatforms(db, includeDisabled),
      createPlatform: (actor, raw) => createPromotionPlatform(db, actor, raw),
      updatePlatform: (actor, raw) => updatePromotionPlatform(db, actor, raw),
      ensureMasterLink: (actor, raw) => ensureMasterLink(db, actor, raw),
      updateMasterLinkTargets: (actor, raw) => updateMasterLinkTargets(db, actor, raw),
      upsertChannelTarget: (actor, raw) => upsertChannelTarget(db, actor, raw),
      verifyMasterLink: (actor, raw) => verifyMasterLink(db, actor, raw),
      getMasterLinkForContent: (actor, contentId) => getMasterLinkForContent(db, actor, contentId),
      resolveSmartRedirect: (input) => resolveSmartRedirect(db, input),
      resolveDualStoreChoice: (raw, meta) => resolveDualStoreChoice(db, raw, meta),
      getDualStoreFallbackPageData: (code, src) => getDualStoreFallbackPageData(db, code, src),
      listMappings: (actor) => listPromotionMappings(db, actor),
      serializeMappingsCsv,
      previewStoreReportsCsv: (actor, raw) => previewStoreReportsCsv(db, actor, raw),
      importStoreReportsCsv: (actor, raw) => importStoreReportsCsv(db, actor, raw),
      saveExternalMetric: (actor, raw) => saveExternalMetric(db, actor, raw),
    },
    identity: {
      auth,
      signIn: (input, headers) => signInWithPassword(db, auth(), input, headers),
      resolveActor: (headers, via) => resolveActor(headers, via),
      getEmployee: (userId) => getEmployee(db, userId),
      findEmployeeByUsername: (username) => findEmployeeByUsername(db, username),
      listEmployees: () => listEmployees(db),
      createOwnBotToken: (actor, input) => createOwnBotToken(db, actor, input),
      revokeBotToken: (actor, tokenId) => revokeBotToken(db, actor, tokenId),
      listBotTokens: (actor, ownerId) => listBotTokens(db, actor, ownerId),
      createEmployee: async (input, actor = systemActor()) =>
        createEmployee(db, auth(), input, adminOnly(actor)),
      disableEmployee: async (userId, reason, actor = systemActor()) =>
        disableEmployee(db, userId, reason, adminOnly(actor)),
      enableEmployee: async (userId, actor = systemActor()) => enableEmployee(db, userId, adminOnly(actor)),
      resetPassword: async (userId, newPassword, actor = systemActor()) =>
        resetPassword(db, userId, newPassword, adminOnly(actor)),
      setPostingEligible: async (userId, eligible, actor = systemActor()) =>
        setPostingEligible(db, userId, eligible, adminOnly(actor)),
      createBotToken: (input) => createBotToken(db, input),
    },
    settings: {
      getDailyLimit: () => db.transaction((tx) => resolveDailyLimit(tx)),
      setDailyLimit: async (perOwner, actor = systemActor()) => {
        if (!Number.isInteger(perOwner) || perOwner < 0) {
          throw new DomainError("VALIDATION", "每人每日次数必须是不小于 0 的整数");
        }
        await db.transaction((tx) =>
          setSetting(tx, adminOnly(actor), SETTING_KEYS.dailyLimitPerOwner, perOwner),
        );
      },
      getLlm: async (actor) => {
        requireScope(actor, "admin");
        return db.transaction((tx) => getLlmSettings(tx));
      },
      updateLlm: (input, actor) => updateLlmSettings(db, actor, input),
      testLlm: (input, actor) => testLlmSettings(db, actor, input),
      currentLlm: async () => {
        const config = await db.transaction((tx) => resolveLlmConfig(tx));
        return { model: config.LLM_MODEL, timeoutMs: config.LLM_TIMEOUT_MS };
      },
      pingLlm: () => pingLlm(db),
    },
    catalog: {
      getEffectiveCatalog: () => db.transaction((tx) => getEffectiveCatalog(tx)),
      getChannelAccount: () => db.transaction((tx) => getChannelAccount(tx)),
      listChannelAccounts: () => db.transaction((tx) => listChannelAccounts(tx)),
      listAssets: (ownerId) => db.transaction((tx) => listAssets(tx, ownerId)),
      uploadAsset: (actor, raw) => uploadAsset(db, deps.assetStore, actor, raw),
      findReadableAsset: async (actor, storageKey) => {
        const asset = await db.transaction((tx) => findAssetByKey(tx, storageKey));
        // 素材库预置素材 ownerId 为空，所有人可读；上传的只有上传者本人可读。
        return asset && (asset.ownerId === null || asset.ownerId === actor.userId) ? asset : null;
      },
    },
    publishing: {
      confirm: (actor, raw) => confirmPublish(db, actor, raw),
      confirmBatch: (actor, raw) => confirmBatchPublish(db, actor, raw),
      listTasks: (actor, raw) => listPublishTasks(db, actor, raw),
      getTask: (actor, taskId) => getPublishTask(db, actor, taskId),
      operateTask: (actor, taskId, raw) => operateTask(db, actor, taskId, raw),
      reschedule: (actor, taskId, raw) => rescheduleTask(db, actor, taskId, raw),
      correctReceipt: (actor, taskId, raw) => correctReceipt(db, actor, taskId, raw),
      publishOnPhone: (actor, taskId, raw) =>
        publishTaskOnPhone(db, deps.assetStore, actor, taskId, raw, phonePublisher),
    },
    tasks: {
      applyTaskEvent,
    },
    viral: {
      getSource: (actor) => getViralSource(db, actor),
      setSource: (actor, raw) => setViralSource(db, actor, raw),
      importFromInstaHub: (actor, raw) => importFromInstaHub(db, deps.assetStore, actor, raw),
      lastImport: () => lastViralImport(db),
      listPosts: (actor, raw) => listViralPosts(db, actor, raw),
      getPost: (actor, postId) => getViralPost(db, actor, postId),
      syncPostComments: (actor, postId, raw) => syncViralPostComments(db, actor, postId, raw),
      collectPostCommentsOnPhone: (actor, postId, raw) =>
        collectViralPostCommentsOnPhone(db, actor, postId, raw, viralCollector),
      saveBreakdown: (actor, postId, raw) => saveViralBreakdown(db, actor, postId, raw),
      setArchived: (actor, postId, raw) => setViralArchived(db, actor, postId, raw),
      getIdeaSeed: (actor, postId, options) => getViralIdeaSeed(db, actor, postId, options),
      ingestUrl: (actor, raw) => ingestViralUrl(db, deps.assetStore, actor, raw, viralUrlIngestor),
      getFunnelReport: (actor) => getViralFunnelReport(db, actor),
      findReadableMedia: (actor, storageKey) => findReadableViralMedia(db, actor, storageKey),
    },
    creators: {
      list: (actor, raw) => listCreators(db, actor, raw),
      get: (actor, creatorId) => getCreator(db, actor, creatorId),
      add: (actor, raw) => addCreator(db, actor, raw),
      update: (actor, creatorId, raw) => updateCreator(db, actor, creatorId, raw),
      claim: (actor, creatorId) => claimCreator(db, actor, creatorId),
      logEvent: (actor, creatorId, raw) => logCreatorEvent(db, actor, creatorId, raw),
      triage: (actor, creatorId, raw) => triageCreator(db, actor, creatorId, raw),
    },
    shooting: {
      listClips: (actor, raw) => listAssetClips(db, actor, raw),
      createClip: (actor, raw) => createAssetClip(db, actor, raw),
      autoSliceClips: (actor, raw) => autoSliceAssetToClips(db, deps.assetStore, actor, raw),
      createOrder: (actor, raw) => createShootingOrder(db, deps.assetStore, actor, raw),
      listOrders: (actor, raw) => listShootingOrders(db, actor, raw),
      getOrder: (actor, orderId) => getShootingOrder(db, actor, orderId),
      updateOrder: (actor, orderId, raw) => updateShootingOrder(db, actor, orderId, raw),
      updateShot: (actor, orderId, shotId, raw) => updateShootingShot(db, actor, orderId, shotId, raw),
      synthesizeOrder: (actor, orderId, raw) =>
        synthesizeShootingOrder(db, deps.assetStore, actor, orderId, raw, dualSynthesizer),
      exportJianYingDraft: (actor, orderId) => exportShootingOrderJianYingDraft(db, actor, orderId),
    },
  };
}

declare global {
  var __geoPlatformCoreState: { key: unknown; core: Core } | undefined;
  var __geoPlatformQueue: Queue | null | undefined;
  var __geoPlatformAssetStore: AssetStore | null | undefined;
}

// 开发模式热更新会重新执行本模块：用每次执行都是新值的 Symbol 作标记，
// 标记变了就重建 core，改过的业务代码才会立即生效（进程里的全局变量不会随模块重置）。
const MODULE_KEY = Symbol("geo-platform/core");

/** 应用进程使用的单例。队列由应用在自己的启动阶段接入（attachQueue）。 */
export function getCore(): Core {
  let state = globalThis.__geoPlatformCoreState;
  if (!state || state.key !== MODULE_KEY) {
    state = { key: MODULE_KEY, core: createCore() };
    globalThis.__geoPlatformCoreState = state;
  }
  return state.core;
}

/**
 * 应用接入后台队列。不接入时任务仍会创建，只是要等 worker 的兜底扫描才会执行。
 * 队列记在进程全局变量里，热更新重建 core 之后不需要重新接入。
 */
export function attachQueue(queue: Queue): void {
  globalThis.__geoPlatformQueue = queue;
  Object.assign(getCore().deps, { queue });
}

/**
 * 应用接入上传文件的存储。与队列一样记在进程全局变量里，热更新重建 core 之后不需要重新接入。
 */
export function attachAssetStore(store: AssetStore): void {
  globalThis.__geoPlatformAssetStore = store;
  Object.assign(getCore().deps, { assetStore: store });
}

export {
  createCore,
  GENERATION_JOB_NAME,
  type PhonePublishOutput,
  type PhonePublishRequest,
  pauseUnpublishedTasksForOwner,
  type ViralPhoneCollectOutput,
  type ViralPhoneCollectRequest,
};
