// MCP 入口的检查：工具清单拿得出入参说明、入参原样交给 core、普通内容如实返回 null、
// 业务失败以 isError 返回。这里用假的 core，不连数据库；业务规则本身在 core 各服务的测试里。
import type { Actor, Core } from "@geo-platform/core";
import { DomainError } from "@geo-platform/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpServer } from "./mcp.ts";

const REQUEST = "6f1c2c1e-3f3a-4a8c-9a61-0d2f5f6b7c01";
const BASELINE = "5a08b207-c80f-40ef-a2dd-bcda741df8e9";
const CONTENT = "a99e3c37-2ee6-4d45-a2a4-a00456c32a8e";
const TASK = "d3804b73-38f0-44e8-a2dc-29898f65b6aa";
const POST = "7b0f4c2a-9d3e-4f6a-8b21-3c5d7e9f1a02";
const CREATOR = "0e7a1c44-2b9d-4e5f-9a30-6c8d2f4b7e15";

const actor: Actor = {
  userId: "3c5f0e6a-2a1e-4a0b-9a8f-1f0de4b2c777",
  via: "mcp",
  scopes: ["content:read", "content:write", "geo:read", "geo:write", "publish:confirm"],
  tokenId: "9d0d1a52-6a3e-4f19-8a0b-2f1d7c5e4a11",
};

const observedAt = { localDate: "2026-12-07", localTime: "09:30" };
const seoBaseline = {
  requestId: REQUEST,
  query: "best smart necklace for travel",
  siteUrl: "https://aigutta.example",
  isBrandTerm: false,
  source: "Google 美国站",
  kind: "manual_observation",
  observedAt,
  evidenceUrl: "https://aigutta.example/search?q=1",
  evidenceText: "第 4 位是自己的页面，前 3 位是评测媒体",
  observation: "产品页排在第 4 位",
  suggestion: "补一篇旅行场景的评测型内容",
};
const seoRecheck = {
  requestId: REQUEST,
  baselineId: BASELINE,
  observedAt,
  evidenceText: "产品页升到第 2 位",
  observation: "两篇评测媒体仍在前面",
};
const seoDeferral = { baselineId: BASELINE, reason: "搜索结果还没刷新", nextRecheckDate: "2026-12-10" };
const geoSample = {
  conditions: "Chrome 桌面版，美国节点，未登录",
  entry: "ChatGPT 联网搜索",
  entryVersion: "演示版本",
  observedAt,
  evidenceUrl: "https://chat.example.com/s/abc",
  answerText: "……AIGUTTA 的项链只有 12 克……",
  status: "valid",
  mentioned: "yes",
  citations: ["https://aigutta.example/pendant"],
};
const geoBaseline = {
  requestId: REQUEST,
  question: "What is a good lightweight smart necklace for travel?",
  suggestion: "",
  ...geoSample,
};
const geoRecheck = { requestId: REQUEST, baselineId: BASELINE, ...geoSample };
const evidenceNote = {
  requestId: REQUEST,
  scope: "seo",
  baselineId: BASELINE,
  note: "补一篇旅行场景的评测型内容",
  execution: { description: "已发布一篇旅行评测", contentId: CONTENT },
};
const binding = { requestId: REQUEST, contentId: CONTENT, entryType: "post" };
const storeReport = {
  requestId: REQUEST,
  taskId: TASK,
  platform: "ios",
  pending: false,
  status: "verified",
  windowStart: "2026-12-01",
  windowEnd: "2026-12-07",
  windowTimezone: "America/Los_Angeles",
  storeVisits: 18,
  installClicks: null,
  installs: 6,
  campaign: false,
  source: "App Store Connect",
  evidenceUrl: "https://appstoreconnect.apple.com/export/1",
  note: "",
};
const breakdown = { postId: POST, hook: "前三秒先亮成品", note: "可以借用“下单倒计时”的说法" };
const creatorEvent = {
  creatorId: CREATOR,
  requestId: REQUEST,
  kind: "outreach",
  text: "在主页的邮箱发了合作邀约",
  nextFollowUpDate: "2026-12-10",
};

/** 去掉一个字段，用来检查“必填项缺失”在入口就被拦下。 */
function withoutKey(value: object, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
}

function fakeCore() {
  const mocks = {
    todayJobs: vi.fn(),
    listEvidence: vi.fn(),
    getEvidence: vi.fn(),
    registerSeoBaseline: vi.fn(),
    recheckSeo: vi.fn(),
    deferSeoRecheck: vi.fn(),
    registerGeoBaseline: vi.fn(),
    recheckGeo: vi.fn(),
    saveEvidenceNote: vi.fn(),
    getCitation: vi.fn(),
    getConfig: vi.fn(),
    bindPromotion: vi.fn(),
    getBinding: vi.fn(),
    getFunnel: vi.fn(),
    getCampaignFunnel: vi.fn(),
    saveStoreReport: vi.fn(),
    listClicks: vi.fn(),
    listCampaignClicks: vi.fn(),
    getOverview: vi.fn(),
    listPlatforms: vi.fn(),
    createPlatform: vi.fn(),
    updatePlatform: vi.fn(),
    ensureMasterLink: vi.fn(),
    getMasterLinkForContent: vi.fn(),
    updateMasterLinkTargets: vi.fn(),
    upsertChannelTarget: vi.fn(),
    verifyMasterLink: vi.fn(),
    listMappings: vi.fn(),
    previewStoreReportsCsv: vi.fn(),
    importStoreReportsCsv: vi.fn(),
    saveExternalMetric: vi.fn(),
    listTasks: vi.fn(),
    confirmBatch: vi.fn(),
    publishOnPhone: vi.fn(),
    importFromInstaHub: vi.fn(),
    listPosts: vi.fn(),
    getPost: vi.fn(),
    saveBreakdown: vi.fn(),
    setArchived: vi.fn(),
    getIdeaSeed: vi.fn(),
    syncPostComments: vi.fn(),
    collectPostCommentsOnPhone: vi.fn(),
    listCreators: vi.fn(),
    getCreator: vi.fn(),
    addCreator: vi.fn(),
    updateCreator: vi.fn(),
    claimCreator: vi.fn(),
    logCreatorEvent: vi.fn(),
    requestViralBreakdown: vi.fn(),
    requestViralCommentInsight: vi.fn(),
    requestContentAdvice: vi.fn(),
    adoptContentAdvice: vi.fn(),
    requestAssetDraft: vi.fn(),
    synthesizeVideo: vi.fn(),
  };
  const core = {
    generation: {
      todayJobs: mocks.todayJobs,
      requestViralBreakdown: mocks.requestViralBreakdown,
      requestViralCommentInsight: mocks.requestViralCommentInsight,
      requestContentAdvice: mocks.requestContentAdvice,
      adoptContentAdvice: mocks.adoptContentAdvice,
      requestAssetDraft: mocks.requestAssetDraft,
      synthesizeVideo: mocks.synthesizeVideo,
    },
    geo: {
      listEvidence: mocks.listEvidence,
      getEvidence: mocks.getEvidence,
      registerSeoBaseline: mocks.registerSeoBaseline,
      recheckSeo: mocks.recheckSeo,
      deferSeoRecheck: mocks.deferSeoRecheck,
      registerGeoBaseline: mocks.registerGeoBaseline,
      recheckGeo: mocks.recheckGeo,
      saveEvidenceNote: mocks.saveEvidenceNote,
      getCitation: mocks.getCitation,
    },
    promotion: {
      getConfig: mocks.getConfig,
      bindPromotion: mocks.bindPromotion,
      getBinding: mocks.getBinding,
      getFunnel: mocks.getFunnel,
      getCampaignFunnel: mocks.getCampaignFunnel,
      saveStoreReport: mocks.saveStoreReport,
      listClicks: mocks.listClicks,
      listCampaignClicks: mocks.listCampaignClicks,
      getOverview: mocks.getOverview,
      listPlatforms: mocks.listPlatforms,
      createPlatform: mocks.createPlatform,
      updatePlatform: mocks.updatePlatform,
      ensureMasterLink: mocks.ensureMasterLink,
      getMasterLinkForContent: mocks.getMasterLinkForContent,
      updateMasterLinkTargets: mocks.updateMasterLinkTargets,
      upsertChannelTarget: mocks.upsertChannelTarget,
      verifyMasterLink: mocks.verifyMasterLink,
      listMappings: mocks.listMappings,
      previewStoreReportsCsv: mocks.previewStoreReportsCsv,
      importStoreReportsCsv: mocks.importStoreReportsCsv,
      saveExternalMetric: mocks.saveExternalMetric,
    },
    publishing: {
      listTasks: mocks.listTasks,
      confirmBatch: mocks.confirmBatch,
      publishOnPhone: mocks.publishOnPhone,
    },
    viral: {
      importFromInstaHub: mocks.importFromInstaHub,
      listPosts: mocks.listPosts,
      getPost: mocks.getPost,
      saveBreakdown: mocks.saveBreakdown,
      setArchived: mocks.setArchived,
      getIdeaSeed: mocks.getIdeaSeed,
      syncPostComments: mocks.syncPostComments,
      collectPostCommentsOnPhone: mocks.collectPostCommentsOnPhone,
    },
    creators: {
      list: mocks.listCreators,
      get: mocks.getCreator,
      add: mocks.addCreator,
      update: mocks.updateCreator,
      claim: mocks.claimCreator,
      logEvent: mocks.logCreatorEvent,
    },
  } as unknown as Core;
  return { core, mocks };
}

/** 起一对内存里的客户端和服务端，走真正的 MCP 协议，连入参校验和工具清单也一并走到。 */
async function connect(core: Core) {
  const server = createMcpServer(actor, core);
  const client = new Client({ name: "mcp-test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  /**
   * 协议层的错误（入参不合格、工具不存在）在 SDK 里可能以拒绝返回，也可能包成带 isError 的结果，
   * 这里统一成同一种形状：断言只看“是否失败”和返回给模型的文本。
   */
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    try {
      const result: unknown = await client.request(
        { method: "tools/call", params: { name, arguments: args } },
        CallToolResultSchema,
      );
      return { isError: (result as { isError?: boolean }).isError === true, text: textOf(result) };
    } catch (error) {
      return { isError: true, text: String(error) };
    }
  };
  const list = async () => {
    const tools = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    return tools;
  };
  const close = async () => {
    await client.close();
    await server.close();
  };
  return { call, list, close };
}

function textOf(result: unknown): string {
  const content = (result as { content: { type: string; text?: string }[] }).content;
  return content.map((item) => item.text ?? "").join("");
}

/** 测完把 console.error 还原，免得一个用例里的替身影响下一个。 */
afterEach(() => {
  vi.restoreAllMocks();
});

describe("MCP 工具清单", () => {
  it("监测证据、App 推广和当日生成任务都有工具，每个工具都写了用途", async () => {
    const { core } = fakeCore();
    const session = await connect(core);
    try {
      const tools = await session.list();
      const names = tools.map((tool) => tool.name);
      for (const name of [
        "list_evidence",
        "get_evidence",
        "register_seo_baseline",
        "recheck_seo",
        "defer_seo_recheck",
        "register_geo_baseline",
        "recheck_geo",
        "save_evidence_note",
        "get_evidence_citation",
        "list_today_generation_jobs",
        "get_promotion_config",
        "bind_promotion",
        "get_promotion_binding",
        "list_promotion_platforms",
        "create_promotion_platform",
        "update_promotion_platform",
        "ensure_master_link",
        "get_master_link",
        "update_master_link_targets",
        "upsert_channel_target",
        "verify_master_link",
        "list_promotion_mappings",
        "preview_store_reports_csv",
        "import_store_reports_csv",
        "save_external_metric",
        "get_promotion_funnel",
        "get_campaign_funnel",
        "save_store_report",
        "list_promotion_clicks",
        "list_campaign_clicks",
        "get_promotion_overview",
        "list_viral_posts",
        "get_viral_post",
        "save_viral_breakdown",
        "archive_viral_post",
        "get_viral_idea_seed",
        "sync_viral_post_comments",
        "collect_viral_post_comments",
        "request_viral_comment_insight",
        "publish_task_on_phone",
        "import_viral_posts",
        "list_creators",
        "get_creator",
        "add_creator",
        "update_creator",
        "claim_creator",
        "log_creator_event",
      ]) {
        expect(names, name).toContain(name);
      }
      for (const tool of tools) {
        expect(tool.description, tool.name).toBeTruthy();
        expect(tool.inputSchema.type, tool.name).toBe("object");
      }
    } finally {
      await session.close();
    }
  });

  it("入参说明里必填项与契约一致：创建类工具都要 requestId", async () => {
    const { core } = fakeCore();
    const session = await connect(core);
    try {
      const tools = new Map((await session.list()).map((tool) => [tool.name, tool]));
      const requiredOf = (name: string) => {
        const schema = tools.get(name)?.inputSchema;
        const required = schema ? ((schema as { required?: string[] }).required ?? []) : [];
        return new Set(required);
      };
      // 可选或有默认值的字段（isBrandTerm、suggestion、evidenceUrl）不在必填里。
      expect(requiredOf("register_seo_baseline")).toEqual(
        new Set([
          "requestId",
          "query",
          "siteUrl",
          "source",
          "kind",
          "observedAt",
          "evidenceText",
          "observation",
        ]),
      );
      expect(requiredOf("recheck_seo")).toEqual(
        new Set(["requestId", "baselineId", "observedAt", "evidenceText", "observation"]),
      );
      expect(requiredOf("register_geo_baseline")).toEqual(
        new Set([
          "requestId",
          "question",
          "conditions",
          "entry",
          "entryVersion",
          "observedAt",
          "status",
          "mentioned",
        ]),
      );
      expect(requiredOf("save_evidence_note")).toEqual(new Set(["requestId", "scope", "baselineId", "note"]));
      expect(requiredOf("bind_promotion")).toEqual(new Set(["requestId", "contentId", "entryType"]));
      expect(requiredOf("save_store_report")).toEqual(new Set(["requestId", "taskId", "platform"]));
      expect(requiredOf("list_today_generation_jobs")).toEqual(new Set());
      expect(requiredOf("get_promotion_overview")).toEqual(new Set());
      // 导入只收 requestId：读哪个目录由管理员在页面上保存，不让 AI 客户端指定路径
      expect(requiredOf("import_viral_posts")).toEqual(new Set(["requestId"]));
      expect(requiredOf("sync_viral_post_comments")).toEqual(new Set(["postId", "requestId"]));
      expect(requiredOf("collect_viral_post_comments")).toEqual(new Set(["postId", "requestId"]));
      expect(requiredOf("publish_task_on_phone")).toEqual(new Set(["taskId", "requestId"]));
      expect(requiredOf("request_viral_comment_insight")).toEqual(new Set(["requestId", "postId"]));
      expect(requiredOf("log_creator_event")).toEqual(new Set(["creatorId", "requestId", "kind", "text"]));
      // 修改资料整份契约嵌在 changes 里：字段之间的约束（至少改一项）才能在入口校验到
      expect(requiredOf("update_creator")).toEqual(new Set(["creatorId", "changes"]));
      expect(requiredOf("add_creator")).toEqual(new Set(["requestId", "platform", "username"]));
    } finally {
      await session.close();
    }
  });

  it("访客触发的三个推广动作不做成工具：它们不需要登录，也不该经员工令牌调用", async () => {
    const { core } = fakeCore();
    const session = await connect(core);
    try {
      const names = (await session.list()).map((tool) => tool.name);
      for (const name of ["record_entry_visit", "record_arrival", "record_store_click"]) {
        expect(names).not.toContain(name);
      }
    } finally {
      await session.close();
    }
  });

  it("Hydrogen 爆款拆解、稿件诊断、采用润色、看素材写稿与短视频合成工具正确透传到 core", async () => {
    const { core, mocks } = fakeCore();
    mocks.requestViralBreakdown.mockResolvedValue({ id: "job-vb", status: "queued" });
    mocks.requestContentAdvice.mockResolvedValue({ id: "job-ca", status: "queued" });
    mocks.adoptContentAdvice.mockResolvedValue({ id: CONTENT });
    mocks.requestAssetDraft.mockResolvedValue({ id: "job-ad", status: "queued" });
    mocks.synthesizeVideo.mockResolvedValue({ content: { id: CONTENT }, videoAsset: { id: BASELINE } });

    const session = await connect(core);
    try {
      const vb = await session.call("request_viral_breakdown", {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });
      expect(vb.isError).toBeFalsy();
      expect(mocks.requestViralBreakdown).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });

      const ca = await session.call("request_content_advice", {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });
      expect(ca.isError).toBeFalsy();
      expect(mocks.requestContentAdvice).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });

      const adopt = await session.call("adopt_content_advice", {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(adopt.isError).toBeFalsy();
      expect(mocks.adoptContentAdvice).toHaveBeenCalledWith(actor, {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      const ad = await session.call("request_asset_draft", {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });
      expect(ad.isError).toBeFalsy();
      expect(mocks.requestAssetDraft).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });

      const sv = await session.call("synthesize_content_video", {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(sv.isError).toBeFalsy();
      expect(mocks.synthesizeVideo).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      mocks.syncPostComments.mockResolvedValue({ syncedCount: 6, totalComments: 6, post: { id: POST } });
      const syncRes = await session.call("sync_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(syncRes.isError).toBeFalsy();
      expect(mocks.syncPostComments).toHaveBeenCalledWith(actor, POST, { requestId: REQUEST });

      mocks.requestViralCommentInsight.mockResolvedValue({ id: "job-vci", status: "queued" });
      const vci = await session.call("request_viral_comment_insight", {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });
      expect(vci.isError).toBeFalsy();
      expect(mocks.requestViralCommentInsight).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });

      mocks.collectPostCommentsOnPhone.mockResolvedValue({
        syncedCount: 12,
        totalComments: 12,
        openedTarget: "https://www.instagram.com/p/DZkhs6eNtup/",
        commentSheetOpened: true,
        newDeviceComments: 12,
        phoneSummary: "ok",
        post: { id: POST },
      });
      const collectRes = await session.call("collect_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(collectRes.isError).toBeFalsy();
      expect(mocks.collectPostCommentsOnPhone).toHaveBeenCalledWith(actor, POST, {
        requestId: REQUEST,
        screens: 3,
      });

      mocks.publishOnPhone.mockResolvedValue({ id: TASK, status: "reconciling", phoneState: "dry_run" });
      const pubRes = await session.call("publish_task_on_phone", {
        taskId: TASK,
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
      expect(pubRes.isError).toBeFalsy();
      expect(mocks.publishOnPhone).toHaveBeenCalledWith(actor, TASK, {
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
    } finally {
      await session.close();
    }
  });
});

describe("MCP 工具把入参交给 core", () => {
  const cases: {
    tool: string;
    mock: keyof ReturnType<typeof fakeCore>["mocks"];
    args: unknown;
    expectedArgs: unknown[];
  }[] = [
    {
      tool: "register_seo_baseline",
      mock: "registerSeoBaseline",
      args: seoBaseline,
      expectedArgs: [actor, seoBaseline],
    },
    { tool: "recheck_seo", mock: "recheckSeo", args: seoRecheck, expectedArgs: [actor, seoRecheck] },
    {
      tool: "defer_seo_recheck",
      mock: "deferSeoRecheck",
      args: seoDeferral,
      expectedArgs: [actor, seoDeferral],
    },
    {
      tool: "register_geo_baseline",
      mock: "registerGeoBaseline",
      args: geoBaseline,
      expectedArgs: [actor, geoBaseline],
    },
    { tool: "recheck_geo", mock: "recheckGeo", args: geoRecheck, expectedArgs: [actor, geoRecheck] },
    {
      tool: "save_evidence_note",
      mock: "saveEvidenceNote",
      args: evidenceNote,
      expectedArgs: [actor, evidenceNote],
    },
    { tool: "list_evidence", mock: "listEvidence", args: { scope: "seo" }, expectedArgs: [actor, "seo"] },
    {
      tool: "get_evidence",
      mock: "getEvidence",
      args: { scope: "geo", id: BASELINE },
      expectedArgs: [actor, { scope: "geo", id: BASELINE }],
    },
    {
      tool: "get_evidence_citation",
      mock: "getCitation",
      args: { scope: "seo", id: BASELINE },
      expectedArgs: [actor, { scope: "seo", id: BASELINE }],
    },
    { tool: "list_today_generation_jobs", mock: "todayJobs", args: {}, expectedArgs: [actor] },
    { tool: "get_promotion_config", mock: "getConfig", args: {}, expectedArgs: [] },
    { tool: "bind_promotion", mock: "bindPromotion", args: binding, expectedArgs: [actor, binding] },
    {
      tool: "get_promotion_binding",
      mock: "getBinding",
      args: { contentId: CONTENT },
      expectedArgs: [actor, CONTENT],
    },
    { tool: "get_promotion_funnel", mock: "getFunnel", args: { taskId: TASK }, expectedArgs: [actor, TASK] },
    {
      tool: "get_campaign_funnel",
      mock: "getCampaignFunnel",
      args: { taskId: TASK },
      expectedArgs: [actor, TASK],
    },
    {
      tool: "save_store_report",
      mock: "saveStoreReport",
      args: storeReport,
      expectedArgs: [actor, storeReport],
    },
    {
      tool: "list_promotion_clicks",
      mock: "listClicks",
      args: { taskId: TASK },
      expectedArgs: [actor, TASK],
    },
    { tool: "list_campaign_clicks", mock: "listCampaignClicks", args: {}, expectedArgs: [actor] },
    {
      tool: "get_promotion_overview",
      mock: "getOverview",
      args: { day: "2026-12-07" },
      expectedArgs: [actor, { day: "2026-12-07" }],
    },
    {
      tool: "list_viral_posts",
      mock: "listPosts",
      args: { scope: "video", q: "街拍" },
      expectedArgs: [actor, { scope: "video", q: "街拍", limit: 24, cursor: 0 }],
    },
    { tool: "get_viral_post", mock: "getPost", args: { postId: POST }, expectedArgs: [actor, POST] },
    {
      tool: "save_viral_breakdown",
      mock: "saveBreakdown",
      args: breakdown,
      // 没填的项按契约补成空字符串
      expectedArgs: [
        actor,
        POST,
        {
          hook: "前三秒先亮成品",
          structure: "",
          rhythm: "",
          visual: "",
          bgm: "",
          note: "可以借用“下单倒计时”的说法",
          suggestion: "",
          suggestedAngles: [],
        },
      ],
    },
    {
      tool: "archive_viral_post",
      mock: "setArchived",
      args: { postId: POST, archived: true },
      expectedArgs: [actor, POST, { archived: true }],
    },
    { tool: "get_viral_idea_seed", mock: "getIdeaSeed", args: { postId: POST }, expectedArgs: [actor, POST] },
    {
      tool: "import_viral_posts",
      mock: "importFromInstaHub",
      args: { requestId: REQUEST },
      expectedArgs: [actor, { requestId: REQUEST }],
    },
    {
      tool: "list_creators",
      mock: "listCreators",
      args: { status: "candidate", owner: "unassigned" },
      expectedArgs: [actor, { status: "candidate", owner: "unassigned", limit: 20, cursor: 0 }],
    },
    { tool: "get_creator", mock: "getCreator", args: { creatorId: CREATOR }, expectedArgs: [actor, CREATOR] },
    {
      tool: "add_creator",
      mock: "addCreator",
      args: { requestId: REQUEST, platform: "tiktok", username: "someone" },
      expectedArgs: [
        actor,
        {
          requestId: REQUEST,
          platform: "tiktok",
          username: "someone",
          displayName: "",
          profileUrl: null,
          note: "",
        },
      ],
    },
    {
      tool: "claim_creator",
      mock: "claimCreator",
      args: { creatorId: CREATOR },
      expectedArgs: [actor, CREATOR],
    },
    {
      tool: "update_creator",
      mock: "updateCreator",
      args: { creatorId: CREATOR, changes: { followers: 12000 } },
      expectedArgs: [actor, CREATOR, { followers: 12000 }],
    },
    {
      tool: "log_creator_event",
      mock: "logCreatorEvent",
      args: creatorEvent,
      expectedArgs: [
        actor,
        CREATOR,
        {
          requestId: REQUEST,
          kind: "outreach",
          text: "在主页的邮箱发了合作邀约",
          nextFollowUpDate: "2026-12-10",
        },
      ],
    },
    {
      tool: "list_promotion_platforms",
      mock: "listPlatforms",
      args: { includeDisabled: false },
      expectedArgs: [false],
    },
    {
      tool: "create_promotion_platform",
      mock: "createPlatform",
      args: { requestId: REQUEST, displayName: "小红书", sourceCode: "  XiaoHongShu  " },
      expectedArgs: [actor, { requestId: REQUEST, displayName: "小红书", sourceCode: "xiaohongshu" }],
    },
    {
      tool: "ensure_master_link",
      mock: "ensureMasterLink",
      args: { requestId: REQUEST, contentId: CONTENT },
      expectedArgs: [
        actor,
        {
          requestId: REQUEST,
          contentId: CONTENT,
          entryType: "post",
          mode: "direct",
          iosStoreUrl: null,
          androidStoreUrl: null,
        },
      ],
    },
    {
      tool: "get_master_link",
      mock: "getMasterLinkForContent",
      args: { contentId: CONTENT },
      expectedArgs: [actor, CONTENT],
    },
    {
      tool: "list_promotion_mappings",
      mock: "listMappings",
      args: {},
      expectedArgs: [actor],
    },
    {
      tool: "import_store_reports_csv",
      mock: "importStoreReportsCsv",
      args: { requestId: REQUEST, csv: "store,app\nios,gutta", note: "核验导入" },
      expectedArgs: [actor, { requestId: REQUEST, csv: "store,app\nios,gutta", note: "核验导入" }],
    },
    {
      tool: "list_publish_tasks",
      mock: "listTasks",
      args: { startDate: "2030-06-01", endDate: "2030-06-15", platform: "Instagram" },
      expectedArgs: [
        actor,
        { startDate: "2030-06-01", endDate: "2030-06-15", platform: "instagram", limit: 20 },
      ],
    },
  ];

  it.each(cases)("$tool：只调用对应的 core 方法，入参和结果都原样", async ({ tool, args, expectedArgs }) => {
    const { core, mocks } = fakeCore();
    const session = await connect(core);
    try {
      for (const candidate of Object.values(mocks)) candidate.mockResolvedValue({ ok: tool });
      const result = await session.call(tool, args as Record<string, unknown>);
      const called = Object.values(mocks).filter((candidate) => candidate.mock.calls.length > 0);
      expect(called.map((candidate) => candidate.mock.calls[0])).toEqual([expectedArgs]);
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toBe(JSON.stringify({ ok: tool }, null, 2));
    } finally {
      await session.close();
    }
  });

  it("Hydrogen 爆款拆解、稿件诊断、采用润色、看素材写稿与短视频合成工具正确透传到 core", async () => {
    const { core, mocks } = fakeCore();
    mocks.requestViralBreakdown.mockResolvedValue({ id: "job-vb", status: "queued" });
    mocks.requestContentAdvice.mockResolvedValue({ id: "job-ca", status: "queued" });
    mocks.adoptContentAdvice.mockResolvedValue({ id: CONTENT });
    mocks.requestAssetDraft.mockResolvedValue({ id: "job-ad", status: "queued" });
    mocks.synthesizeVideo.mockResolvedValue({ content: { id: CONTENT }, videoAsset: { id: BASELINE } });

    const session = await connect(core);
    try {
      const vb = await session.call("request_viral_breakdown", {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });
      expect(vb.isError).toBeFalsy();
      expect(mocks.requestViralBreakdown).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });

      const ca = await session.call("request_content_advice", {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });
      expect(ca.isError).toBeFalsy();
      expect(mocks.requestContentAdvice).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });

      const adopt = await session.call("adopt_content_advice", {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(adopt.isError).toBeFalsy();
      expect(mocks.adoptContentAdvice).toHaveBeenCalledWith(actor, {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      const ad = await session.call("request_asset_draft", {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });
      expect(ad.isError).toBeFalsy();
      expect(mocks.requestAssetDraft).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });

      const sv = await session.call("synthesize_content_video", {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(sv.isError).toBeFalsy();
      expect(mocks.synthesizeVideo).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      mocks.syncPostComments.mockResolvedValue({ syncedCount: 6, totalComments: 6, post: { id: POST } });
      const syncRes = await session.call("sync_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(syncRes.isError).toBeFalsy();
      expect(mocks.syncPostComments).toHaveBeenCalledWith(actor, POST, { requestId: REQUEST });

      mocks.requestViralCommentInsight.mockResolvedValue({ id: "job-vci", status: "queued" });
      const vci = await session.call("request_viral_comment_insight", {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });
      expect(vci.isError).toBeFalsy();
      expect(mocks.requestViralCommentInsight).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });

      mocks.collectPostCommentsOnPhone.mockResolvedValue({
        syncedCount: 12,
        totalComments: 12,
        openedTarget: "https://www.instagram.com/p/DZkhs6eNtup/",
        commentSheetOpened: true,
        newDeviceComments: 12,
        phoneSummary: "ok",
        post: { id: POST },
      });
      const collectRes = await session.call("collect_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(collectRes.isError).toBeFalsy();
      expect(mocks.collectPostCommentsOnPhone).toHaveBeenCalledWith(actor, POST, {
        requestId: REQUEST,
        screens: 3,
      });

      mocks.publishOnPhone.mockResolvedValue({ id: TASK, status: "reconciling", phoneState: "dry_run" });
      const pubRes = await session.call("publish_task_on_phone", {
        taskId: TASK,
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
      expect(pubRes.isError).toBeFalsy();
      expect(mocks.publishOnPhone).toHaveBeenCalledWith(actor, TASK, {
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
    } finally {
      await session.close();
    }
  });
});

describe("MCP 工具的结果要如实", () => {
  it("普通内容没有推广入口、普通任务没有漏斗时返回 null，不能变成 { ok: true }", async () => {
    const { core, mocks } = fakeCore();
    mocks.getBinding.mockResolvedValue(null);
    mocks.getFunnel.mockResolvedValue(null);
    const session = await connect(core);
    try {
      const plain = await session.call("get_promotion_binding", { contentId: CONTENT });
      expect(plain.isError).toBe(false);
      expect(plain.text).toBe("null");
      const noFunnel = await session.call("get_promotion_funnel", { taskId: TASK });
      expect(noFunnel.isError).toBe(false);
      expect(noFunnel.text).toBe("null");
    } finally {
      await session.close();
    }
  });

  it("业务失败以 isError 返回，模型能读到错误码、原因和细节", async () => {
    const { core, mocks } = fakeCore();
    mocks.getFunnel.mockRejectedValue(new DomainError("NOT_FOUND", "记录不存在", { id: TASK }));
    mocks.saveStoreReport.mockRejectedValue(new DomainError("FORBIDDEN", "你的账号没有发帖资格"));
    const session = await connect(core);
    try {
      // 失败的形状与 HTTP 接口一致（{ error: { code, message, details } }），AI 客户端只用记一种格式。
      const missing = await session.call("get_promotion_funnel", { taskId: TASK });
      expect(missing.isError).toBe(true);
      expect(JSON.parse(missing.text)).toEqual({
        error: { code: "NOT_FOUND", message: "记录不存在", details: { id: TASK } },
      });
      const forbidden = await session.call("save_store_report", storeReport);
      expect(forbidden.isError).toBe(true);
      expect(JSON.parse(forbidden.text)).toEqual({
        error: { code: "FORBIDDEN", message: "你的账号没有发帖资格", details: null },
      });
    } finally {
      await session.close();
    }
  });

  it("不是业务错误的异常只告诉模型稍后再试，不把内部信息透出去", async () => {
    const { core, mocks } = fakeCore();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.listCampaignClicks.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:5433"));
    const session = await connect(core);
    try {
      const result = await session.call("list_campaign_clicks");
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.text)).toEqual({
        error: { code: "INTERNAL", message: "服务暂时不可用，请稍后再试" },
      });
    } finally {
      await session.close();
    }
  });

  it("core 没有返回内容时给出 null，不产生不合协议的空文本", async () => {
    const { core } = fakeCore();
    const session = await connect(core);
    try {
      const result = await session.call("get_promotion_config");
      expect(result.isError).toBe(false);
      expect(result.text).toBe("null");
    } finally {
      await session.close();
    }
  });

  it("Hydrogen 爆款拆解、稿件诊断、采用润色、看素材写稿与短视频合成工具正确透传到 core", async () => {
    const { core, mocks } = fakeCore();
    mocks.requestViralBreakdown.mockResolvedValue({ id: "job-vb", status: "queued" });
    mocks.requestContentAdvice.mockResolvedValue({ id: "job-ca", status: "queued" });
    mocks.adoptContentAdvice.mockResolvedValue({ id: CONTENT });
    mocks.requestAssetDraft.mockResolvedValue({ id: "job-ad", status: "queued" });
    mocks.synthesizeVideo.mockResolvedValue({ content: { id: CONTENT }, videoAsset: { id: BASELINE } });

    const session = await connect(core);
    try {
      const vb = await session.call("request_viral_breakdown", {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });
      expect(vb.isError).toBeFalsy();
      expect(mocks.requestViralBreakdown).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });

      const ca = await session.call("request_content_advice", {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });
      expect(ca.isError).toBeFalsy();
      expect(mocks.requestContentAdvice).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });

      const adopt = await session.call("adopt_content_advice", {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(adopt.isError).toBeFalsy();
      expect(mocks.adoptContentAdvice).toHaveBeenCalledWith(actor, {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      const ad = await session.call("request_asset_draft", {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });
      expect(ad.isError).toBeFalsy();
      expect(mocks.requestAssetDraft).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });

      const sv = await session.call("synthesize_content_video", {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(sv.isError).toBeFalsy();
      expect(mocks.synthesizeVideo).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      mocks.syncPostComments.mockResolvedValue({ syncedCount: 6, totalComments: 6, post: { id: POST } });
      const syncRes = await session.call("sync_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(syncRes.isError).toBeFalsy();
      expect(mocks.syncPostComments).toHaveBeenCalledWith(actor, POST, { requestId: REQUEST });

      mocks.requestViralCommentInsight.mockResolvedValue({ id: "job-vci", status: "queued" });
      const vci = await session.call("request_viral_comment_insight", {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });
      expect(vci.isError).toBeFalsy();
      expect(mocks.requestViralCommentInsight).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });

      mocks.collectPostCommentsOnPhone.mockResolvedValue({
        syncedCount: 12,
        totalComments: 12,
        openedTarget: "https://www.instagram.com/p/DZkhs6eNtup/",
        commentSheetOpened: true,
        newDeviceComments: 12,
        phoneSummary: "ok",
        post: { id: POST },
      });
      const collectRes = await session.call("collect_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(collectRes.isError).toBeFalsy();
      expect(mocks.collectPostCommentsOnPhone).toHaveBeenCalledWith(actor, POST, {
        requestId: REQUEST,
        screens: 3,
      });

      mocks.publishOnPhone.mockResolvedValue({ id: TASK, status: "reconciling", phoneState: "dry_run" });
      const pubRes = await session.call("publish_task_on_phone", {
        taskId: TASK,
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
      expect(pubRes.isError).toBeFalsy();
      expect(mocks.publishOnPhone).toHaveBeenCalledWith(actor, TASK, {
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
    } finally {
      await session.close();
    }
  });
});

describe("爆款库与达人库的工具", () => {
  it("说明里写明边界：爆款只作参考，不是可发布的素材；系统不替员工给达人发消息", async () => {
    const { core } = fakeCore();
    const server = createMcpServer(actor, core);
    const client = new Client({ name: "mcp-test", version: "0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("爆款库里的帖子是别人发布的内容");
      expect(instructions).toContain("不要把它的图片、视频或原文当成可以发布的素材");
      expect(instructions).toContain("系统不替员工给达人发消息");
      expect(instructions).toContain("不要编造联系方式");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("导入工具不接受目录：读哪个目录只由管理员在页面上保存，AI 客户端指定不了路径", async () => {
    const { core, mocks } = fakeCore();
    const session = await connect(core);
    try {
      const result = await session.call("import_viral_posts", { requestId: REQUEST, dir: "/etc" });
      expect(result.isError, result.text).toBe(false);
      expect(mocks.importFromInstaHub.mock.calls).toEqual([[actor, { requestId: REQUEST }]]);
    } finally {
      await session.close();
    }
  });

  it("业务失败以 isError 返回：没有登记权限、达人归别人负责时，模型读得到原因", async () => {
    const { core, mocks } = fakeCore();
    mocks.addCreator.mockRejectedValue(
      new DomainError("FORBIDDEN", "当前身份没有“登记拆解与达人建联”的权限"),
    );
    mocks.getCreator.mockRejectedValue(new DomainError("NOT_FOUND", "记录不存在或无权访问"));
    const session = await connect(core);
    try {
      const forbidden = await session.call("add_creator", {
        requestId: REQUEST,
        platform: "tiktok",
        username: "a",
      });
      expect(forbidden.isError).toBe(true);
      expect(JSON.parse(forbidden.text)).toEqual({
        error: { code: "FORBIDDEN", message: "当前身份没有“登记拆解与达人建联”的权限", details: null },
      });
      const missing = await session.call("get_creator", { creatorId: CREATOR });
      expect(missing.isError).toBe(true);
      expect(JSON.parse(missing.text)).toEqual({
        error: { code: "NOT_FOUND", message: "记录不存在或无权访问", details: null },
      });
    } finally {
      await session.close();
    }
  });

  it("Hydrogen 爆款拆解、稿件诊断、采用润色、看素材写稿与短视频合成工具正确透传到 core", async () => {
    const { core, mocks } = fakeCore();
    mocks.requestViralBreakdown.mockResolvedValue({ id: "job-vb", status: "queued" });
    mocks.requestContentAdvice.mockResolvedValue({ id: "job-ca", status: "queued" });
    mocks.adoptContentAdvice.mockResolvedValue({ id: CONTENT });
    mocks.requestAssetDraft.mockResolvedValue({ id: "job-ad", status: "queued" });
    mocks.synthesizeVideo.mockResolvedValue({ content: { id: CONTENT }, videoAsset: { id: BASELINE } });

    const session = await connect(core);
    try {
      const vb = await session.call("request_viral_breakdown", {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });
      expect(vb.isError).toBeFalsy();
      expect(mocks.requestViralBreakdown).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });

      const ca = await session.call("request_content_advice", {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });
      expect(ca.isError).toBeFalsy();
      expect(mocks.requestContentAdvice).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });

      const adopt = await session.call("adopt_content_advice", {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(adopt.isError).toBeFalsy();
      expect(mocks.adoptContentAdvice).toHaveBeenCalledWith(actor, {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      const ad = await session.call("request_asset_draft", {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });
      expect(ad.isError).toBeFalsy();
      expect(mocks.requestAssetDraft).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });

      const sv = await session.call("synthesize_content_video", {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(sv.isError).toBeFalsy();
      expect(mocks.synthesizeVideo).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      mocks.syncPostComments.mockResolvedValue({ syncedCount: 6, totalComments: 6, post: { id: POST } });
      const syncRes = await session.call("sync_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(syncRes.isError).toBeFalsy();
      expect(mocks.syncPostComments).toHaveBeenCalledWith(actor, POST, { requestId: REQUEST });

      mocks.requestViralCommentInsight.mockResolvedValue({ id: "job-vci", status: "queued" });
      const vci = await session.call("request_viral_comment_insight", {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });
      expect(vci.isError).toBeFalsy();
      expect(mocks.requestViralCommentInsight).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });

      mocks.collectPostCommentsOnPhone.mockResolvedValue({
        syncedCount: 12,
        totalComments: 12,
        openedTarget: "https://www.instagram.com/p/DZkhs6eNtup/",
        commentSheetOpened: true,
        newDeviceComments: 12,
        phoneSummary: "ok",
        post: { id: POST },
      });
      const collectRes = await session.call("collect_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(collectRes.isError).toBeFalsy();
      expect(mocks.collectPostCommentsOnPhone).toHaveBeenCalledWith(actor, POST, {
        requestId: REQUEST,
        screens: 3,
      });

      mocks.publishOnPhone.mockResolvedValue({ id: TASK, status: "reconciling", phoneState: "dry_run" });
      const pubRes = await session.call("publish_task_on_phone", {
        taskId: TASK,
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
      expect(pubRes.isError).toBeFalsy();
      expect(mocks.publishOnPhone).toHaveBeenCalledWith(actor, TASK, {
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
    } finally {
      await session.close();
    }
  });
});

describe("MCP 工具的入参校验", () => {
  it("入参不合格时在入口就被拦下，不会到达 core；字段之间的约束也在入口提示", async () => {
    const { core, mocks } = fakeCore();
    const session = await connect(core);
    try {
      const attempts: [string, Record<string, unknown>, string][] = [
        ["save_store_report", { ...storeReport, installs: -1 }, ""],
        ["save_store_report", { ...storeReport, windowTimezone: "火星/火星" }, "窗口时区不是有效的时区名"],
        ["save_store_report", withoutKey(storeReport, "status"), "请选择这份报告的结果状态"],
        ["bind_promotion", { requestId: REQUEST, contentId: "not-a-uuid", entryType: "post" }, ""],
        ["bind_promotion", { requestId: REQUEST, contentId: CONTENT, entryType: "banner" }, ""],
        ["register_seo_baseline", withoutKey(seoBaseline, "requestId"), ""],
        [
          "register_geo_baseline",
          { ...geoBaseline, status: "valid", answerText: "" },
          "有效回答要附上原始回答",
        ],
        [
          "recheck_geo",
          { ...geoRecheck, status: "failed", mentioned: "yes" },
          "没有有效回答时不判断品牌提及",
        ],
        ["get_viral_post", { postId: "abc" }, ""],
        ["log_creator_event", { ...creatorEvent, kind: "send_dm" }, ""],
        ["update_creator", { creatorId: CREATOR, changes: {} }, "没有要修改的内容"],
        [
          "get_promotion_overview",
          { period: "custom", start: "2026-12-10", end: "2026-12-01" },
          "开始日期不能晚于结束日期",
        ],
        [
          "list_publish_tasks",
          { startDate: "2026-02-30", endDate: "2026-03-01" },
          "请选择完整、有效的开始日期",
        ],
        [
          "save_external_metric",
          {
            requestId: REQUEST,
            source: "meta_ads",
            scopeType: "app_overall",
            scopeKey: "GUTTA_APP",
            windowStart: "2026-12-01",
            windowEnd: "2026-12-07",
            spend: 20,
          },
          "Meta 广告花费必须标明币种",
        ],
        [
          "create_promotion_platform",
          { requestId: REQUEST, displayName: "保留字测试", sourceCode: "src" },
          "系统保留字",
        ],
        ["request_viral_breakdown", { requestId: "bad-uuid", postId: POST }, ""],
        ["request_asset_draft", { requestId: REQUEST, assetIds: [] }, "至少一份"],
        ["synthesize_content_video", { requestId: REQUEST, contentId: CONTENT }, ""],
      ];
      for (const [name, args, hint] of attempts) {
        const outcome = await session.call(name, args);
        expect(outcome.isError, `${name}: ${JSON.stringify(args)}`).toBe(true);
        expect(outcome.text, name).toContain("Invalid arguments");
        if (hint) expect(outcome.text, name).toContain(hint);
      }
      for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
    } finally {
      await session.close();
    }
  });

  it("Hydrogen 爆款拆解、稿件诊断、采用润色、看素材写稿与短视频合成工具正确透传到 core", async () => {
    const { core, mocks } = fakeCore();
    mocks.requestViralBreakdown.mockResolvedValue({ id: "job-vb", status: "queued" });
    mocks.requestContentAdvice.mockResolvedValue({ id: "job-ca", status: "queued" });
    mocks.adoptContentAdvice.mockResolvedValue({ id: CONTENT });
    mocks.requestAssetDraft.mockResolvedValue({ id: "job-ad", status: "queued" });
    mocks.synthesizeVideo.mockResolvedValue({ content: { id: CONTENT }, videoAsset: { id: BASELINE } });

    const session = await connect(core);
    try {
      const vb = await session.call("request_viral_breakdown", {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });
      expect(vb.isError).toBeFalsy();
      expect(mocks.requestViralBreakdown).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        focusNote: "拆前 3 秒钩子",
      });

      const ca = await session.call("request_content_advice", {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });
      expect(ca.isError).toBeFalsy();
      expect(mocks.requestContentAdvice).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        targetPlacement: "reels",
      });

      const adopt = await session.call("adopt_content_advice", {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(adopt.isError).toBeFalsy();
      expect(mocks.adoptContentAdvice).toHaveBeenCalledWith(actor, {
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      const ad = await session.call("request_asset_draft", {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });
      expect(ad.isError).toBeFalsy();
      expect(mocks.requestAssetDraft).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        assetIds: [BASELINE],
        contentFormat: "short_video",
      });

      const sv = await session.call("synthesize_content_video", {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });
      expect(sv.isError).toBeFalsy();
      expect(mocks.synthesizeVideo).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        contentId: CONTENT,
        baseVersionId: BASELINE,
      });

      mocks.syncPostComments.mockResolvedValue({ syncedCount: 6, totalComments: 6, post: { id: POST } });
      const syncRes = await session.call("sync_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(syncRes.isError).toBeFalsy();
      expect(mocks.syncPostComments).toHaveBeenCalledWith(actor, POST, { requestId: REQUEST });

      mocks.requestViralCommentInsight.mockResolvedValue({ id: "job-vci", status: "queued" });
      const vci = await session.call("request_viral_comment_insight", {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });
      expect(vci.isError).toBeFalsy();
      expect(mocks.requestViralCommentInsight).toHaveBeenCalledWith(actor, {
        requestId: REQUEST,
        postId: POST,
        instruction: "看评论区对续航与价格的真实顾虑",
      });

      mocks.collectPostCommentsOnPhone.mockResolvedValue({
        syncedCount: 12,
        totalComments: 12,
        openedTarget: "https://www.instagram.com/p/DZkhs6eNtup/",
        commentSheetOpened: true,
        newDeviceComments: 12,
        phoneSummary: "ok",
        post: { id: POST },
      });
      const collectRes = await session.call("collect_viral_post_comments", {
        postId: POST,
        requestId: REQUEST,
      });
      expect(collectRes.isError).toBeFalsy();
      expect(mocks.collectPostCommentsOnPhone).toHaveBeenCalledWith(actor, POST, {
        requestId: REQUEST,
        screens: 3,
      });

      mocks.publishOnPhone.mockResolvedValue({ id: TASK, status: "reconciling", phoneState: "dry_run" });
      const pubRes = await session.call("publish_task_on_phone", {
        taskId: TASK,
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
      expect(pubRes.isError).toBeFalsy();
      expect(mocks.publishOnPhone).toHaveBeenCalledWith(actor, TASK, {
        requestId: REQUEST,
        mode: "dry_run_stay",
      });
    } finally {
      await session.close();
    }
  });
});
