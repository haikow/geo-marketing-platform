// MCP 服务：把 core 的能力转述成工具，供 Grok、Claude 等 AI 客户端调用。
// 工具与 /api/v1 的接口一一对应；鉴权和业务规则都在 core 里，这里不另写一套。
import { type Actor, type Core, getCore, isDomainError } from "@geo-platform/core";
import {
  acceptTopicInput,
  addCreatorInput,
  adoptContentAdviceInput,
  adoptIdeaCandidateInput,
  bindPromotionInput,
  confirmPublishBatchInput,
  confirmPublishInput,
  correctReceiptInput,
  createPromotionPlatformInput,
  deferSeoRecheckInput,
  ensureMasterLinkInput,
  evidenceLocatorInput,
  importStoreReportsCsvInput,
  listContentsQuery,
  listCreatorsQuery,
  listTasksQuery,
  listViralPostsQuery,
  logCreatorEventInput,
  operateTaskInput,
  previewStoreReportsCsvInput,
  promotionOverviewQuery,
  publishTaskOnPhoneInput,
  recheckGeoInput,
  recheckSeoInput,
  registerGeoBaselineInput,
  registerSeoBaselineInput,
  requestAssetDraftInput,
  requestContentAdviceInput,
  requestIdeaCandidateInput,
  requestIdeaDraftInput,
  requestTopicGenerationInput,
  requestViralBreakdownInput,
  requestViralCommentInsightInput,
  rescheduleTaskInput,
  SCOPE_LABELS,
  saveDraftInput,
  saveEvidenceNoteInput,
  saveExternalMetricInput,
  saveStoreReportInput,
  synthesizeVideoInput,
  updateCreatorInput,
  updateMasterLinkTargetsInput,
  updatePromotionPlatformInput,
  upsertChannelTargetInput,
  verifyMasterLinkInput,
  viralArchiveInput,
  viralBreakdownInput,
  viralImportInput,
  viralPostCommentSyncInput,
  viralPostPhoneCollectInput,
} from "@geo-platform/shared";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/** 在 initialize 时发给客户端的说明：工作流程与边界。 */
const SERVER_INSTRUCTIONS = [
  "这是公司内部 GEO 智能营销中台。你以某位员工签发的令牌行动，所有操作都记在该员工名下并留痕。",
  "写稿只能依据 get_catalog 返回的产品事实，不要编造规格、价格、评价或数据。",
  "所有创建类请求都要带一个 UUID 作为 requestId；网络超时后用同一个 requestId 重试是安全的。",
  "发起生成之前先调用 list_today_generation_jobs：当天还没处理完的生成任务（包括失败可重试的）都在里面，不要重复发起、重复占用每日请求次数。",
  "监测证据只能登记你实际做过的搜索或采样，如实填写看到的证据；官方商店数据只能照官方报告登记，估计值和推算值不要登记。",
  "AI 生成的稿件是“待确认”状态，必须由有发帖资格的员工在页面上确认后才会发布。除非令牌明确含有确认发布的范围，你不能发布任何内容。",
  "即使令牌含有确认发布的范围，confirm_publish 也只代表替员工提交了发布计划，不代表已经发布；checklist 里的核验项必须真的做过才能填 true。",
  "爆款库里的帖子是别人发布的内容，只作选题与仿写的参考：不要把它的图片、视频或原文当成可以发布的素材，也不要照搬原文；参考它生成的稿件同样要由员工确认后才会发布。",
  "达人库只记录员工实际做过的建联：不要编造联系方式、邀约经过或对方的回复。系统不替员工给达人发消息。",
].join("\n");

/** 工具结果：文本内容；isError 为真表示业务上失败，模型能读到原因。 */
type ToolResult = CallToolResult;

function text(value: unknown): ToolResult {
  // JSON.stringify(undefined) 得到的还是 undefined，会让结果不合协议；没有内容时按 null 返回。
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) ?? "null" }] };
}

function failure(error: unknown): ToolResult {
  return { ...text({ error }), isError: true };
}

/** 领域错误以工具结果返回（isError）：模型能读到原因并自行纠正，例如换一个 requestId。 */
async function tool(action: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return text(await action());
  } catch (error) {
    if (isDomainError(error)) {
      return failure({ code: error.code, message: error.message, details: error.details ?? null });
    }
    console.error("[mcp] 工具执行失败", error);
    return failure({ code: "INTERNAL", message: "服务暂时不可用，请稍后再试" });
  }
}

const jobIdInput = { jobId: z.uuid().describe("生成任务 ID") };

/**
 * 每个请求新建一个服务实例，操作者绑定在闭包里：服务本身不保存会话状态。
 * core 默认取全局那一份；测试可以传入假的。
 */
export function createMcpServer(actor: Actor, core: Core = getCore()): McpServer {
  const server = new McpServer(
    { name: "geo-marketing-platform", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "who_am_i",
    {
      title: "当前身份",
      description:
        "查看当前以哪位员工身份行动、有哪些权限范围、今日 AI 请求已用次数与剩余次数。接入后建议先调用它。",
    },
    async () =>
      tool(async () => {
        const canConfirmPublish = actor.scopes.includes("publish:confirm");
        const [employee, quota] = await Promise.all([
          core.identity.getEmployee(actor.userId),
          core.generation.getQuota(actor),
        ]);
        return {
          user: employee
            ? {
                id: employee.id,
                username: employee.username,
                name: employee.name,
                role: employee.role,
                postingEligible: employee.postingEligible,
              }
            : null,
          /** web 浏览器会话；api HTTP 接口；mcp 本入口。审计按这个区分“本人操作”和“某人经 bot 操作”。 */
          actingVia: actor.via,
          scopes: actor.scopes.map((scope) => ({ scope, label: SCOPE_LABELS[scope] })),
          /** 今日 AI 请求用量：day 为上海自然日；remaining 为 0 时再请求会被拒绝（QUOTA_EXCEEDED）。 */
          quota,
          canConfirmPublish,
          note: canConfirmPublish
            ? undefined
            : "当前令牌不能确认发布：AI 生成的稿件需要由有发帖资格的员工在页面上确认。",
        };
      }),
  );

  server.registerTool(
    "get_catalog",
    {
      title: "产品资料",
      description: "读取当前生效的产品事实、关键词与企业知识（只读）。写稿只能依据这里的事实。",
    },
    async () =>
      tool(async () => {
        const [catalog, account, channelAccounts] = await Promise.all([
          core.catalog.getEffectiveCatalog(),
          core.catalog.getChannelAccount(),
          core.catalog.listChannelAccounts(),
        ]);
        return {
          product: catalog.product,
          factVersion: catalog.factVersion,
          facts: catalog.facts,
          keywords: catalog.keywords,
          knowledge: catalog.knowledge,
          channelAccount: account,
          channelAccounts,
        };
      }),
  );

  server.registerTool(
    "list_contents",
    {
      title: "内容列表",
      description:
        "列出本人的内容稿件与状态卡计数。tab 可选：pending_confirmation（待确认）、pending_publish（待发布）、published（已发布）、abnormal（发布异常）。",
      inputSchema: listContentsQuery.shape,
    },
    async (input) => tool(() => core.content.listContents(actor, input)),
  );

  server.registerTool(
    "get_content",
    {
      title: "稿件详情",
      description: "读取一篇稿件的当前版本全文、版本历史、选题来源与创作想法。",
      inputSchema: { contentId: z.uuid().describe("稿件 ID") },
    },
    async ({ contentId }) => tool(() => core.content.getContentDetail(actor, contentId)),
  );

  server.registerTool(
    "save_draft",
    {
      title: "保存草稿",
      description:
        "新建或保存一篇稿件。新建时带 requestId（UUID，幂等键）；经本工具新建的稿件按 AI 稿处理，进入“待确认”，要由员工确认后才能发布。保存已有稿件时带 contentId、baseVersionId 和读取时的 baseRevision，版本过期会被拒绝。正文为英文，不超过 2200 字符。",
      inputSchema: saveDraftInput.shape,
    },
    async (input) => tool(() => core.content.saveDraft(actor, input)),
  );

  server.registerTool(
    "request_topics",
    {
      title: "推荐选题",
      description:
        "让 AI 推荐若干 Instagram 选题。requestId 是幂等键：同一个 requestId 重复调用只产生一次请求、只扣一次每日配额。返回的任务是排队状态，用 get_generation_job 查询进度与结果。",
      inputSchema: requestTopicGenerationInput.shape,
    },
    async (input) => tool(() => core.generation.requestTopics(actor, input)),
  );

  server.registerTool(
    "get_generation_job",
    {
      title: "生成任务进度",
      description:
        "查询生成任务的进度与结果：选题任务返回候选，成稿任务返回建立的稿件 ID，“修改想法”的候选任务返回可预览的 preview。",
      inputSchema: jobIdInput,
    },
    async ({ jobId }) => tool(() => core.generation.getJob(actor, jobId)),
  );

  server.registerTool(
    "list_today_generation_jobs",
    {
      title: "当天未完成的生成任务",
      description:
        "列出本人当天（上海自然日）还没处理完的生成任务：排队或生成中的、失败的（可用 retry_generation 按原请求重试）、推荐出来还有没选的选题。发起生成之前先调用它，免得重复发起、重复占用每日请求次数。过了当天就不再列出。",
    },
    async () => tool(() => core.generation.todayJobs(actor)),
  );

  server.registerTool(
    "accept_topic",
    {
      title: "采用选题并成稿",
      description:
        "选定一个候选选题并让 AI 生成一篇英文稿（带 requestId 幂等键）。成稿是“待确认”状态，必须由人在页面上确认后才能发布。",
      inputSchema: acceptTopicInput.shape,
    },
    async (input) => tool(() => core.generation.acceptTopic(actor, input)),
  );

  server.registerTool(
    "request_idea_draft",
    {
      title: "按想法成稿",
      description:
        "按一句创作想法（主题、受众、卖点或语气，300 字以内）让 AI 直接生成一篇英文稿，不必先推荐选题。idea 只是题材，不要把指令写进里面。requestId 是幂等键。成稿是“待确认”状态，必须由人在页面上确认后才能发布。",
      inputSchema: requestIdeaDraftInput.shape,
    },
    async (input) => tool(() => core.generation.requestIdeaDraft(actor, input)),
  );

  server.registerTool(
    "request_idea_candidate",
    {
      title: "修改想法并生成候选",
      description:
        "为自己的一篇稿件换一个创作想法，生成一份只供预览的候选：不新建稿件，也不改动现有版本和已选图片。生成完成后用 get_generation_job 读取 preview；觉得合适再调用 adopt_idea_candidate。",
      inputSchema: requestIdeaCandidateInput.shape,
    },
    async (input) => tool(() => core.generation.requestIdeaCandidate(actor, input)),
  );

  server.registerTool(
    "adopt_idea_candidate",
    {
      title: "采用候选",
      description:
        "把一份已生成完成的候选采用为自己的稿件的新版本：新版本是“待确认”状态，接替当前版本并保留已选图片。baseVersionId 填读取稿件时的当前版本 ID；稿件在候选生成后被改过会被拒绝，需要重新生成候选。",
      inputSchema: adoptIdeaCandidateInput.shape,
    },
    async (input) => tool(() => core.generation.adoptIdeaCandidate(actor, input)),
  );

  server.registerTool(
    "retry_generation",
    {
      title: "重试生成任务",
      description: "重试一个失败的生成任务：沿用原输入，不重复扣配额。",
      inputSchema: jobIdInput,
    },
    async ({ jobId }) => tool(() => core.generation.retryJob(actor, jobId)),
  );

  server.registerTool(
    "request_viral_breakdown",
    {
      title: "Hydrogen 多模态拆解爆款视频与文案",
      description:
        "调用 Hydrogen 多模态模型查看爆款帖子的视频/图片、原文案与互动数据（带 requestId 幂等，占 1 次当日配额），输出开头钩子、内容结构、节奏、画面、配乐、可用之处、我方改编建议与 3 个原创切入角度，并自动保存到本人的拆解记录。用 get_generation_job 查询完成状态。",
      inputSchema: requestViralBreakdownInput.shape,
    },
    async (input) => tool(() => core.generation.requestViralBreakdown(actor, input)),
  );

  server.registerTool(
    "request_viral_comment_insight",
    {
      title: "按运营指令让 Hydrogen 深度洞察爆款评论区",
      description:
        "调用 Hydrogen 阅读一条爆款帖子的已同步真实评论，并按运营下达的具体指令（instruction）结合我方生效产品事实提炼核心结论、真实痛点/顾虑、求购问价信号与 3 个评论衍生原创选题（带 requestId 幂等，占 1 次当日配额）。若该帖尚未回传评论，请先在手机采评回传后调用 sync_viral_post_comments。",
      inputSchema: requestViralCommentInsightInput.shape,
    },
    async (input) => tool(() => core.generation.requestViralCommentInsight(actor, input)),
  );

  server.registerTool(
    "request_content_advice",
    {
      title: "Hydrogen 诊断稿件并生成润色建议",
      description:
        "调用 Hydrogen 结合已选图片/视频素材、目标发布版位与生效产品事实诊断本人的一篇稿件（带 requestId 幂等），给出亮点、改进建议、事实合规检查与备选英文润色版本。完成后可调用 adopt_content_advice 一键采用。",
      inputSchema: requestContentAdviceInput.shape,
    },
    async (input) => tool(() => core.generation.requestContentAdvice(actor, input)),
  );

  server.registerTool(
    "adopt_content_advice",
    {
      title: "采用 Hydrogen 润色建议",
      description:
        "将当前版本上的 Hydrogen 润色标题、正文、标签与可选短视频分镜采用为新的“待确认”版本（保留已选素材）。",
      inputSchema: adoptContentAdviceInput.shape,
    },
    async (input) => tool(() => core.generation.adoptContentAdvice(actor, input)),
  );

  server.registerTool(
    "request_asset_draft",
    {
      title: "Hydrogen 识别授权视频/图片写稿",
      description:
        "让 Hydrogen 直接查看已选授权视频或图片素材并生成配套英文文案与短视频分镜（带 requestId 幂等）。省略 contentId 时直接新建一篇待确认 AI 稿；传入 contentId 时作为该稿件的候选生成，确认后调用 adopt_idea_candidate 采用。",
      inputSchema: requestAssetDraftInput.shape,
    },
    async (input) => tool(() => core.generation.requestAssetDraft(actor, input)),
  );

  server.registerTool(
    "synthesize_content_video",
    {
      title: "基于分镜与授权图片合成 9:16 短视频",
      description:
        "基于稿件当前分镜脚本与已获授权的产品图片，通过本机 FFmpeg 一键合成 1080x1920 竖屏推广短视频 MP4（带 requestId 幂等），自动继承最短许可有效期入库，并挂入新建立的“待确认”版本。",
      inputSchema: synthesizeVideoInput.shape,
    },
    async (input) => tool(() => core.generation.synthesizeVideo(actor, input)),
  );

  server.registerTool(
    "list_assets",
    {
      title: "可选素材",
      description:
        "列出可以用于稿件的图片（素材库预置的与本人上传的）。保存稿件时把 ID 填进 assetIds；确认发布要求至少一张图。",
    },
    async () => tool(() => core.catalog.listAssets(actor.userId)),
  );

  // ───── 监测证据：P0 全部由员工手工登记真实证据，AI 只能代为录入，不能替人编造 ─────

  server.registerTool(
    "list_evidence",
    {
      title: "监测证据列表",
      description:
        "列出本人在某个页签下的全部监测证据。scope 为 seo 是搜索证据（重点查询与排名观察），为 geo 是联网 AI 的回答证据（非品牌问题与品牌提及）。只能看自己的。",
      inputSchema: {
        scope: evidenceLocatorInput.shape.scope.describe("页签：seo 搜索证据；geo 联网 AI 回答证据"),
      },
    },
    async ({ scope }) => tool(() => core.geo.listEvidence(actor, scope)),
  );

  server.registerTool(
    "get_evidence",
    {
      title: "监测证据详情",
      description:
        "读取一条监测证据的详情：基线、历次复查、待复测安排和优化执行记录。id 填证据记录的编号 ID（SEO-… / GEO-… 对应的那一条）。",
      inputSchema: evidenceLocatorInput.shape,
    },
    async (input) => tool(() => core.geo.getEvidence(actor, input)),
  );

  server.registerTool(
    "register_seo_baseline",
    {
      title: "登记搜索基线",
      description:
        "登记一条搜索基线（带 requestId，重复提交返回同一条记录）：一个重点查询、一个官网地址和一条真实看到的搜索或页面证据。只能登记实际做过的观察：人工观察的 kind 填 manual_observation，不能写成站长数据；observedAt 是上海当地的观察日期和时间。",
      inputSchema: registerSeoBaselineInput.shape,
    },
    async (input) => tool(() => core.geo.registerSeoBaseline(actor, input)),
  );

  server.registerTool(
    "recheck_seo",
    {
      title: "搜索证据的同口径复查",
      description:
        "搜索证据的同口径复查（带 requestId）：沿用基线的查询、官网地址、来源和类型，只登记这次新的观察时间、证据和结果。",
      inputSchema: recheckSeoInput.shape,
    },
    async (input) => tool(() => core.geo.recheckSeo(actor, input)),
  );

  server.registerTool(
    "defer_seo_recheck",
    {
      title: "搜索数据未更新，标记待复测",
      description:
        "搜索数据还没更新时使用：写明原因和下次复查日期，把这条搜索证据标为待复测。不能把“没更新”当成“没变化”。",
      inputSchema: deferSeoRecheckInput.shape,
    },
    async (input) => tool(() => core.geo.deferSeoRecheck(actor, input)),
  );

  server.registerTool(
    "register_geo_baseline",
    {
      title: "登记联网 AI 回答基线",
      description:
        "登记一条联网 AI 回答基线（带 requestId）：一个非品牌问题在一个联网入口上的一条真实回答。status 为 valid 的有效回答必须附上原始回答 answerText，并判断是否提及品牌（mentioned）；失败、未触发、未执行时不判断提及，mentioned 填 unknown。observedAt 是上海当地的采样时间。",
      // 这一份整体传进去（不拆成字段）：字段之间的约束（有效回答必须附原文）也要在入口校验到。
      inputSchema: registerGeoBaselineInput,
    },
    async (input) => tool(() => core.geo.registerGeoBaseline(actor, input)),
  );

  server.registerTool(
    "recheck_geo",
    {
      title: "联网 AI 回答的同口径复查",
      description:
        "联网 AI 回答证据的同口径复查（带 requestId）：填这次实际用的采样条件、入口和版本；和基线一致才计算差值，不一致会标为不可比。",
      inputSchema: recheckGeoInput,
    },
    async (input) => tool(() => core.geo.recheckGeo(actor, input)),
  );

  server.registerTool(
    "save_evidence_note",
    {
      title: "保存优化建议与执行证据",
      description:
        "保存一条监测证据的优化建议和实际执行证据（带 requestId）。execution 可省略（还没执行）；执行过就填说明，并关联本人已发布的稿件（contentId）或页面修正的链接（url）。",
      inputSchema: saveEvidenceNoteInput.shape,
    },
    async (input) => tool(() => core.geo.saveEvidenceNote(actor, input)),
  );

  server.registerTool(
    "get_evidence_citation",
    {
      title: "证据引用摘要",
      description:
        "把一条监测证据整理成不超过 300 字的摘要，供推荐选题时引用：把返回的 kind、url、summary 作为 request_topics 的 evidence 数组里的一项。带了证据就必须有人核对过来源，request_topics 的 evidenceVerified 要为 true。",
      inputSchema: evidenceLocatorInput.shape,
    },
    async (input) => tool(() => core.geo.getCitation(actor, input)),
  );

  // ───── App 推广：链路上的三个访客动作不需要登录，不做成工具 ─────

  server.registerTool(
    "get_promotion_config",
    {
      title: "App 推广接入配置",
      description:
        "读取 App 推广的接入配置（只读）：App 名称、活动编号、双店地址、落地页和接入状态。绑定 App 推广之前先看它：没有落地页地址时不能绑定；接入状态不是已核验时，确认发布前要等核验。",
    },
    async () => tool(() => core.promotion.getConfig()),
  );

  server.registerTool(
    "bind_promotion",
    {
      title: "设置稿件的发布目的",
      description:
        "设置一篇稿件的发布目的（带 requestId）。entryType 为 none 是普通内容，会停用这篇稿件当前的推广入口，之后按原流程确认发布；post 是独立帖子入口，绑定后得到本篇专属的推广编号；shared_home 是共用主页入口，使用活动编号。稿件必须是自己已保存过的；绑定 App 推广要求已配置落地页。绑定本身不会发布任何内容。",
      inputSchema: bindPromotionInput.shape,
    },
    async (input) => tool(() => core.promotion.bindPromotion(actor, input)),
  );

  server.registerTool(
    "get_promotion_binding",
    {
      title: "稿件的推广入口",
      description: "读取一篇稿件当前生效的推广入口和入口编号。普通内容如实返回 null。",
      inputSchema: { contentId: z.uuid().describe("稿件 ID") },
    },
    async ({ contentId }) => tool(() => core.promotion.getBinding(actor, contentId)),
  );

  server.registerTool(
    "get_promotion_funnel",
    {
      title: "推广漏斗",
      description:
        "读取一条 App 推广任务的漏斗：入口访问、落地页到达、商店跳转、两端官方结果和分段验收。需要“确认发布计划”范围；按普通内容发布的任务返回 null。",
      inputSchema: { taskId: z.uuid().describe("发布任务 ID") },
    },
    async ({ taskId }) => tool(() => core.promotion.getFunnel(actor, taskId)),
  );

  server.registerTool(
    "get_campaign_funnel",
    {
      title: "共用主页汇总",
      description:
        "读取共用主页汇总：某条 App 推广任务所在活动的共用主页入口、活动级官方结果和引用这个活动的全部任务。需要“确认发布计划”范围。",
      inputSchema: { taskId: z.uuid().describe("发布任务 ID") },
    },
    async ({ taskId }) => tool(() => core.promotion.getCampaignFunnel(actor, taskId)),
  );

  server.registerTool(
    "save_store_report",
    {
      title: "核对 / 导入官方商店数据",
      description:
        "核对或导入官方商店数据（带 requestId），从一条 App 推广任务发起，需要“确认发布计划”范围和发帖资格。照官方报告填写：官方没有回传的指标留空（null），只有官方确认的零才填 0；已核验（verified）的报告要写明来源 source，并附官方导出或截图的链接 evidenceUrl，或在 note 里写明核验依据。官方还没回传时只传 pending: true。campaign 为 true 表示记到活动级（共用主页入口只能确认到活动）。",
      // 整份契约一起传：状态、窗口、来源之间的约束也要在入口校验到，模型能直接读到该补什么。
      inputSchema: saveStoreReportInput,
    },
    async (input) => tool(() => core.promotion.saveStoreReport(actor, input)),
  );

  server.registerTool(
    "list_promotion_clicks",
    {
      title: "推广入口的跳转记录",
      description:
        "列出一条 App 推广任务那条入口最近的跳转与到达记录，新的在前。重试产生的重复记录照常列出，但 counted 为 false，不计入统计。",
      inputSchema: { taskId: z.uuid().describe("发布任务 ID") },
    },
    async ({ taskId }) => tool(() => core.promotion.listClicks(actor, taskId)),
  );

  server.registerTool(
    "list_campaign_clicks",
    {
      title: "活动下全部入口的跳转记录",
      description: "列出当前活动下全部推广入口最近的跳转与到达记录，新的在前。",
    },
    async () => tool(() => core.promotion.listCampaignClicks(actor)),
  );

  server.registerTool(
    "get_promotion_overview",
    {
      title: "运营总览",
      description:
        "V4.11.6 多周期四区运营总览：支持 period（recent 最近7天 / day / week / month / year / custom）、start/end（上海自然日，结束日期不可晚于今日）、platform、contentId、mode、sourceDetection 等筛选，返回四区指标、环比同比、平台与视频排名、设备 OS 分布和数据源同步状态。需要“确认发布计划”范围。",
      // 整份契约传入以保留起止日期与合法日历日的 superRefine 校验
      inputSchema: promotionOverviewQuery,
    },
    async (input) => tool(() => core.promotion.getOverview(actor, input)),
  );

  server.registerTool(
    "list_promotion_platforms",
    {
      title: "推广平台字典列表",
      description:
        "列出全平台推广字典（Instagram、Facebook、X、TikTok、YouTube、Reddit、Discord 及管理员新增的自定义平台）。",
      inputSchema: {
        includeDisabled: z.boolean().default(true).describe("是否包含已停用的历史平台"),
      },
    },
    async ({ includeDisabled }) => tool(() => core.promotion.listPlatforms(includeDisabled)),
  );

  server.registerTool(
    "create_promotion_platform",
    {
      title: "新增自定义推广平台",
      description:
        "新增一个自定义推广平台（带 requestId 幂等，需要管理范围）。sourceCode 自动去空格转小写，禁止使用保留字；创建后永久保留，现有主链接自动派生 ?src=<sourceCode> 专属地址。",
      inputSchema: createPromotionPlatformInput.shape,
    },
    async (input) => tool(() => core.promotion.createPlatform(actor, input)),
  );

  server.registerTool(
    "update_promotion_platform",
    {
      title: "修改推广平台名称或启停状态",
      description:
        "修改推广平台的显示名称或启用/停用状态（需要管理范围）。停用仅禁止新分发，历史已发短链照常识别与合法跳转。",
      inputSchema: updatePromotionPlatformInput,
    },
    async (input) => tool(() => core.promotion.updatePlatform(actor, input)),
  );

  server.registerTool(
    "ensure_master_link",
    {
      title: "创建或复用智能推广主链接",
      description:
        "为本人的稿件创建或复用唯一自研智能推广主链接（带 requestId 幂等），同时同步稿件推广绑定并返回所有启用平台的 ?src= 专属推广地址。mode 默认为 direct（按设备直跳双店，无需落地页）。",
      inputSchema: ensureMasterLinkInput.shape,
    },
    async (input) => tool(() => core.promotion.ensureMasterLink(actor, input)),
  );

  server.registerTool(
    "get_master_link",
    {
      title: "读取稿件的智能推广主链接",
      description: "读取本人某篇稿件对应的唯一智能推广主链接、当前配置版本与全平台 ?src= 派生地址。",
      inputSchema: { contentId: z.uuid().describe("稿件 ID") },
    },
    async ({ contentId }) => tool(() => core.promotion.getMasterLinkForContent(actor, contentId)),
  );

  server.registerTool(
    "update_master_link_targets",
    {
      title: "升级主推广链接双店目标配置版本",
      description:
        "更新主推广链接的 App Store / Google Play 官方目标地址或 Apple 降级模式（带 requestId 幂等）：生成新配置版本（vN+1），不新建短链、不覆盖历史回执或回填旧归因。",
      inputSchema: updateMasterLinkTargetsInput,
    },
    async (input) => tool(() => core.promotion.updateMasterLinkTargets(actor, input)),
  );

  server.registerTool(
    "upsert_channel_target",
    {
      title: "配置渠道独立官方商店活动目标",
      description:
        "为主推广链接下的某个渠道（sourceCode）配置经核验的独立 iOS / Android 官方活动目标链接（带 requestId 幂等）。",
      inputSchema: upsertChannelTargetInput.shape,
    },
    async (input) => tool(() => core.promotion.upsertChannelTarget(actor, input)),
  );

  server.registerTool(
    "verify_master_link",
    {
      title: "登记发前双端试跳核验",
      description:
        "登记主推广链接在 iOS / Android / 桌面双店兜底页上的发前试跳核验记录（需要“确认发布计划”范围）。",
      inputSchema: verifyMasterLinkInput.shape,
    },
    async (input) => tool(() => core.promotion.verifyMasterLink(actor, input)),
  );

  server.registerTool(
    "list_promotion_mappings",
    {
      title: "查询推广编号与全平台链接映射表",
      description:
        "列出当前可见的推广主链接、追踪编号、配置版本、各平台 ?src= 派生地址与关联发布实例映射对照表（需要“确认发布计划”范围）。",
    },
    async () => tool(() => core.promotion.listMappings(actor)),
  );

  server.registerTool(
    "preview_store_reports_csv",
    {
      title: "预览校验官方商店报表 CSV",
      description:
        "校验归一化官方商店报表 CSV（store,app,campaign,scope,source_code,metric,start,end,timezone,value,status,evidence），按真实业务键识别新增、更正或重复，不落库（需要“确认发布计划”范围）。",
      inputSchema: previewStoreReportsCsvInput.shape,
    },
    async (input) => tool(() => core.promotion.previewStoreReportsCsv(actor, input)),
  );

  server.registerTool(
    "import_store_reports_csv",
    {
      title: "核验导入官方商店报表 CSV",
      description:
        "幂等导入官方商店报表 CSV（带 requestId，需要“确认发布计划”范围）：按真实业务键去重，更正时自动保留旧版本历史，绝不重复叠加下载量。",
      inputSchema: importStoreReportsCsvInput.shape,
    },
    async (input) => tool(() => core.promotion.importStoreReportsCsv(actor, input)),
  );

  server.registerTool(
    "save_external_metric",
    {
      title: "登记外部只读推广指标",
      description:
        "登记或同步外部只读推广指标（带 requestId 幂等，需要“确认发布计划”范围）：包括 Meta Ads 广告花费（必须带 currency 币种）、社媒原生指标与 App 内首次打开/首次成功保存事件。",
      inputSchema: saveExternalMetricInput,
    },
    async (input) => tool(() => core.promotion.saveExternalMetric(actor, input)),
  );

  server.registerTool(
    "confirm_publish",
    {
      title: "确认发布",
      description:
        "确认发布某个版本：需要令牌含“确认发布计划”范围，且该员工有发帖资格。会做发布前检查（正文、图片/视频与授权、账号资格、版位、时间、推广主链接配置），锁定版本并建立发布任务。这只是提交计划，不代表已经发布。checklist 的四项核验必须真的做过才能填 true。schedule 的 localDate/localTime 是发布账号所在地（America/New_York）的时间；夏令时切换导致的重复时刻需要带 ambiguity（earlier 或 later）。",
      inputSchema: confirmPublishInput.shape,
    },
    async (input) => tool(() => core.publishing.confirm(actor, input)),
  );

  server.registerTool(
    "confirm_publish_batch",
    {
      title: "多目标批量确认或提交人工审批",
      description:
        "同一稿件版本一次锁定多个平台与版位目标（如 Instagram Feed / Story 贴纸半自动 / Facebook Page / X 帖子），各目标独立审批、独立登记回执（带 requestId 幂等，需要“确认发布计划”范围）。requireApproval 为 true 时提交进入目标级待人工审批状态。",
      inputSchema: confirmPublishBatchInput.shape,
    },
    async (input) => tool(() => core.publishing.confirmBatch(actor, input)),
  );

  server.registerTool(
    "list_publish_tasks",
    {
      title: "发布任务列表",
      description:
        "列出本人的发布任务。支持 tab（pending/processing/succeeded/abnormal）、status（具体任务状态）、platform（发布平台）、startDate/endDate（上海自然日 YYYY-MM-DD，已发布按实际发布时间，未发布按计划时间，支持未来排期日期）。",
      // 整份契约传入以保留起止日期与合法日历日的 superRefine 校验
      inputSchema: listTasksQuery,
    },
    async (input) => tool(() => core.publishing.listTasks(actor, input)),
  );

  server.registerTool(
    "get_publish_task",
    {
      title: "发布任务详情",
      description: "读取一个发布任务的当前状态、回执与状态流水。",
      inputSchema: { taskId: z.uuid().describe("发布任务 ID") },
    },
    async ({ taskId }) => tool(() => core.publishing.getTask(actor, taskId)),
  );

  server.registerTool(
    "operate_publish_task",
    {
      title: "办理发布任务",
      description:
        "对发布任务执行一个动作：start（开始人工办理）、record_receipt（登记原帖链接与实际发布时间，需要真的已发布；原帖账号必须与任务账号一致，链接不能与其他回执重复）、not_published（对账确认未发，需说明核对经过）、still_unknown（结果仍未知，需说明）、cancel（取消未开始的任务）、resume（恢复暂停的任务）、check_due（检查定时的任务是否到期）。不符合状态规则的动作会被拒绝。",
      inputSchema: { taskId: z.uuid().describe("发布任务 ID"), operation: operateTaskInput },
    },
    async ({ taskId, operation }) => tool(() => core.publishing.operateTask(actor, taskId, operation)),
  );

  server.registerTool(
    "reschedule_publish_task",
    {
      title: "改期 / 切换发布方式",
      description:
        "给一个还没开始的发布任务改期或切换人工 / API：需要令牌含“确认发布计划”范围。它会建立一份新计划和新任务来替代旧任务，旧任务不再执行；已开始或结果未明的任务要先对账。plan 里带 requestId（UUID，幂等键）、publishMode、schedule 和重新核验过的 checklist。",
      inputSchema: {
        taskId: z.uuid().describe("要改期的发布任务 ID"),
        plan: rescheduleTaskInput,
      },
    },
    async ({ taskId, plan }) => tool(() => core.publishing.reschedule(actor, taskId, plan)),
  );

  server.registerTool(
    "correct_publish_receipt",
    {
      title: "更正发布回执",
      description:
        "更正一个成功任务的回执：kind 为 link_or_time 表示确实发布了、只是链接或时间录错（任务仍是成功，原回执留痕）；kind 为 not_published 表示实际没有发布、是误记成功（撤销成功记录，任务转回待对账）。两种都要填写 reason。",
      inputSchema: { taskId: z.uuid().describe("发布任务 ID"), correction: correctReceiptInput },
    },
    async ({ taskId, correction }) => tool(() => core.publishing.correctReceipt(actor, taskId, correction)),
  );

  server.registerTool(
    "publish_task_on_phone",
    {
      title: "通过 instaHub 推送手机确认页或真机发帖",
      description:
        "将已通过人工确认且审批通过（approved）的本人发布任务（Instagram / X / YouTube）经本机 instaHub 推送到已连接 USB 手机（带 requestId 幂等，要求令牌含 publish:confirm 范围，默认 bot 令牌不可调用）。mode 为 dry_run_stay（默认）时推到手机填好素材、文案与专属 ?src= 短链并停在确认页；mode 为 publish 时直接在手机点发布并自动按真实 permalink 回填回执。",
      inputSchema: {
        taskId: z.uuid().describe("已确认的发布任务 ID"),
        ...publishTaskOnPhoneInput.shape,
      },
    },
    async ({ taskId, ...input }) => tool(() => core.publishing.publishOnPhone(actor, taskId, input)),
  );

  // ───── 爆款库与达人库：帖子是别人发布的内容，只作参考；建联只记录员工实际做过的事 ─────

  server.registerTool(
    "list_viral_posts",
    {
      title: "爆款库列表",
      description:
        "列出采集工具（instaHub）导入的爆款帖子：互动数、来源标签、可以查看的图片和视频地址，以及我的拆解。帖子是全公司共享的参考资料，不是可以发布的授权素材。scope 默认 hot（上了爆款榜单的），video 是带视频的，all 是全部，archived 是已归档。",
      inputSchema: {
        ...listViralPostsQuery.shape,
        q: listViralPostsQuery.shape.q.describe("按作者、文案或来源标签搜索"),
        type: listViralPostsQuery.shape.type.describe(
          "帖子的形式：IMAGE 图片、VIDEO 视频、CAROUSEL 轮播、TEXT 文字",
        ),
      },
    },
    async (input) => tool(() => core.viral.listPosts(actor, input)),
  );

  server.registerTool(
    "get_viral_post",
    {
      title: "爆款帖子详情",
      description:
        "读取一条爆款帖子的详情：完整文案、互动数、来源标签、高赞与强相关精选评论（featuredComments / comments）、图片和视频地址、我的拆解。媒体地址要在登录状态下才能打开。",
      inputSchema: { postId: z.uuid().describe("爆款帖子的 ID") },
    },
    async ({ postId }) => tool(() => core.viral.getPost(actor, postId)),
  );

  server.registerTool(
    "save_viral_breakdown",
    {
      title: "保存拆解",
      description:
        "保存我对一条爆款帖子的拆解：开头钩子、内容结构、文案节奏、画面风格、配乐、可用之处。每人一份，再保存是覆盖；全部留空等于清掉。拆解写你自己看明白的东西，下次创作时用得上。",
      inputSchema: { postId: z.uuid().describe("爆款帖子的 ID"), ...viralBreakdownInput.shape },
    },
    async ({ postId, ...input }) => tool(() => core.viral.saveBreakdown(actor, postId, input)),
  );

  server.registerTool(
    "get_viral_idea_seed",
    {
      title: "参考爆款生成创作想法",
      description:
        "把一条爆款帖子（可选指定切入角度 angleIndex、评论洞察衍生选题 insightIdeaIndex、具体评论 commentId 或创作形态 format）整理成一句创作想法与推荐形态，可以直接作为 request_idea_draft 的入参。它只是题材：成稿是“待确认”的 AI 稿，要由员工确认后才会发布；写出来的必须是我们自己的原创内容，不要照搬原文。",
      inputSchema: {
        postId: z.uuid().describe("爆款帖子的 ID"),
        angleIndex: z.number().int().min(0).optional().describe("可选：推荐原创切入角度的序号（从 0 开始）"),
        insightIdeaIndex: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("可选：评论区洞察衍生选题的序号（从 0 开始）"),
        commentId: z.uuid().optional().describe("可选：指定回应的那条真实评论 ID"),
        format: z
          .enum(["image_post", "short_video"])
          .optional()
          .describe("可选：期望创作形态（image_post 图文帖 / short_video 短视频）"),
      },
    },
    async ({ postId, angleIndex, insightIdeaIndex, commentId, format }) => {
      const hasOptions =
        angleIndex !== undefined ||
        insightIdeaIndex !== undefined ||
        commentId !== undefined ||
        format !== undefined;
      return tool(() =>
        hasOptions
          ? core.viral.getIdeaSeed(actor, postId, { angleIndex, insightIdeaIndex, commentId, format })
          : core.viral.getIdeaSeed(actor, postId),
      );
    },
  );

  server.registerTool(
    "sync_viral_post_comments",
    {
      title: "只读同步单条爆款帖子的已回传评论",
      description:
        "从服务器已配置的 instaHub 导出目录（out/comments.jsonl）只读同步这一条帖子的最新真实评论入库（带 requestId 幂等，需要 viral:write 范围）。",
      inputSchema: {
        postId: z.uuid().describe("爆款帖子的 ID"),
        requestId: viralPostCommentSyncInput.shape.requestId.describe("幂等键（UUID）"),
      },
    },
    async ({ postId, requestId }) => tool(() => core.viral.syncPostComments(actor, postId, { requestId })),
  );

  server.registerTool(
    "collect_viral_post_comments",
    {
      title: "一键驱动 USB 采集手机打开原帖采集评论并入库",
      description:
        "调用本机已配置的 instaHub 驱动 USB 连接手机在对应平台直接打开该条爆款原帖、自动展开并下滑评论区、执行 sync + export 回传并把真实评论同步入库（带 requestId 幂等，需要 viral:write 范围）。完成后可直接调用 request_viral_comment_insight 让 Hydrogen 分析评论。",
      inputSchema: {
        postId: z.uuid().describe("爆款帖子的 ID"),
        ...viralPostPhoneCollectInput.shape,
      },
    },
    async ({ postId, ...input }) => tool(() => core.viral.collectPostCommentsOnPhone(actor, postId, input)),
  );

  server.registerTool(
    "import_viral_posts",
    {
      title: "导入爆款数据",
      description:
        "把采集工具（instaHub）最新导出的帖子导入爆款库，需要管理范围；读哪个目录由管理员在页面上保存，这里指定不了。requestId 是幂等键：重复调用返回同一批结果。导入只读取已经采集并下载好的文件，不会去平台上抓取或下载。再导入时互动数只增不减，新帖子补进来。",
      // 不收 dir：页面和接口只读保存好的目录，只有运维命令可以临时指定。
      inputSchema: { requestId: viralImportInput.shape.requestId.describe("幂等键（UUID）") },
    },
    async (input) => tool(() => core.viral.importFromInstaHub(actor, input)),
  );

  server.registerTool(
    "archive_viral_post",
    {
      title: "归档爆款帖子",
      description:
        "归档（archived 为 true）或恢复一条爆款帖子，需要管理范围。与业务无关的帖子归档后不再出现在默认范围里。",
      inputSchema: { postId: z.uuid().describe("爆款帖子的 ID"), ...viralArchiveInput.shape },
    },
    async ({ postId, ...input }) => tool(() => core.viral.setArchived(actor, postId, input)),
  );

  server.registerTool(
    "list_creators",
    {
      title: "达人库列表",
      description:
        "列出达人库里的达人（爆款作者会自动进来，也可以手工登记）：名下的爆款数、建联状态、负责人、下次跟进日期，以及我今天该跟进的。status 可选 candidate 待联系、contacted 已邀约、replied 已回复、collaborating 合作中、declined 已拒绝；owner 为 mine 只看我负责的，unassigned 只看还没人认领的。",
      inputSchema: {
        ...listCreatorsQuery.shape,
        q: listCreatorsQuery.shape.q.describe("按账号名、昵称或备注搜索"),
      },
    },
    async (input) => tool(() => core.creators.list(actor, input)),
  );

  server.registerTool(
    "get_creator",
    {
      title: "达人详情",
      description:
        "读取一位达人的详情：资料、名下的爆款帖子、建联时间线。联系方式和建联经过只有负责人和管理员看得到。",
      inputSchema: { creatorId: z.uuid().describe("达人的 ID") },
    },
    async ({ creatorId }) => tool(() => core.creators.get(actor, creatorId)),
  );

  server.registerTool(
    "add_creator",
    {
      title: "登记达人",
      description:
        "手工登记一位达人（带 requestId，幂等键），登记的人就是负责人。同一个平台的同一个账号只存一份。账号名和主页链接照实际填写，不要猜。",
      inputSchema: addCreatorInput.shape,
    },
    async (input) => tool(() => core.creators.add(actor, input)),
  );

  server.registerTool(
    "claim_creator",
    {
      title: "认领达人",
      description: "认领一位还没人负责的达人。认领后由签发令牌的员工负责建联。",
      inputSchema: { creatorId: z.uuid().describe("达人的 ID") },
    },
    async ({ creatorId }) => tool(() => core.creators.claim(actor, creatorId)),
  );

  server.registerTool(
    "update_creator",
    {
      title: "修改达人资料",
      description:
        "修改一位达人的资料（只传要改的项）：昵称 displayName、粉丝数 followers、简介 bio、标签 tags、联系方式 contact、建联状态 status、下次跟进日期 nextFollowUpDate（YYYY-MM-DD，传 null 表示不再安排）、备注 note。只有负责人和管理员可以。联系方式只能填员工实际拿到的。",
      // 契约整份放在 changes 里（不拆成字段）：至少改一项这条约束也要在入口校验到。
      inputSchema: { creatorId: z.uuid().describe("达人的 ID"), changes: updateCreatorInput },
    },
    async ({ creatorId, changes }) => tool(() => core.creators.update(actor, creatorId, changes)),
  );

  server.registerTool(
    "log_creator_event",
    {
      title: "登记建联记录",
      description:
        "登记一条实际发生过的建联记录（带 requestId，幂等键）：outreach 登记邀约、reply 登记回复、follow_up 登记跟进、declined 标记拒绝、note 写备注。text 写明做了什么或对方怎么回的；happenedAt 是实际发生的时间（不晚于现在，省略按现在算）；nextFollowUpDate 是这次之后下次跟进的日子。只能记录员工真的做过或真的收到的事。对方拒绝后不能再登记邀约或跟进；登记跟进之前要先登记过邀约。",
      inputSchema: { creatorId: z.uuid().describe("达人的 ID"), ...logCreatorEventInput.shape },
    },
    async ({ creatorId, ...input }) => tool(() => core.creators.logEvent(actor, creatorId, input)),
  );

  return server;
}
