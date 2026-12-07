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
  };
  const core = {
    generation: { todayJobs: mocks.todayJobs },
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
        "get_promotion_funnel",
        "get_campaign_funnel",
        "save_store_report",
        "list_promotion_clicks",
        "list_campaign_clicks",
        "get_promotion_overview",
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
});
