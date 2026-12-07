// MCP 服务：把 core 的能力转述成工具，供 Grok、Claude 等 AI 客户端调用。
// 工具与 /api/v1 的接口一一对应；鉴权和业务规则都在 core 里，这里不另写一套。
import { type Actor, type Core, getCore, isDomainError } from "@geo-platform/core";
import {
  acceptTopicInput,
  adoptIdeaCandidateInput,
  bindPromotionInput,
  confirmPublishInput,
  correctReceiptInput,
  deferSeoRecheckInput,
  evidenceLocatorInput,
  listContentsQuery,
  listTasksQuery,
  operateTaskInput,
  promotionOverviewQuery,
  recheckGeoInput,
  recheckSeoInput,
  registerGeoBaselineInput,
  registerSeoBaselineInput,
  requestIdeaCandidateInput,
  requestIdeaDraftInput,
  requestTopicGenerationInput,
  rescheduleTaskInput,
  SCOPE_LABELS,
  saveDraftInput,
  saveEvidenceNoteInput,
  saveStoreReportInput,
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
        const [catalog, account] = await Promise.all([
          core.catalog.getEffectiveCatalog(),
          core.catalog.getChannelAccount(),
        ]);
        return {
          product: catalog.product,
          factVersion: catalog.factVersion,
          facts: catalog.facts,
          keywords: catalog.keywords,
          knowledge: catalog.knowledge,
          channelAccount: account,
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
        "运营总览：某个上海自然日（day 为 YYYY-MM-DD，不填是今天）当前活动的过程指标和活动级官方结果。需要“确认发布计划”范围。",
      inputSchema: promotionOverviewQuery.shape,
    },
    async (input) => tool(() => core.promotion.getOverview(actor, input)),
  );

  server.registerTool(
    "confirm_publish",
    {
      title: "确认发布",
      description:
        "确认发布某个版本：需要令牌含“确认发布计划”范围，且该员工有发帖资格。会做发布前检查（正文、图片与授权、账号资格、时间），锁定版本并建立发布任务。这只是提交计划，不代表已经发布。checklist 的四项核验必须真的做过才能填 true。schedule 的 localDate/localTime 是发布账号所在地（America/New_York）的时间；夏令时切换导致的重复时刻需要带 ambiguity（earlier 或 later）。",
      inputSchema: confirmPublishInput.shape,
    },
    async (input) => tool(() => core.publishing.confirm(actor, input)),
  );

  server.registerTool(
    "list_publish_tasks",
    {
      title: "发布任务列表",
      description:
        "列出本人的发布任务。tab 可选：pending（待发布）、processing（办理中）、succeeded（已发布）、abnormal（异常）。",
      inputSchema: listTasksQuery.shape,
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

  return server;
}
