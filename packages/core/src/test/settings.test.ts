// “模型接入”：页面保存的配置 > 环境变量 > 默认值；密钥加密入库；只有管理范围能读和改。
// 用一个假的 OpenAI 兼容服务验证整条链路：保存的接口地址与密钥，确实是应用实际发请求时用的。

import { randomUUID } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import { llmConfig } from "@geo-platform/config";
import { appSettingTable, auditLogTable, getDb } from "@geo-platform/db";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Actor, type Core, createCore } from "../index.ts";
import { LLM_SETTING_KEY } from "../llm-settings.ts";
import { decryptSecret } from "../secrets.ts";
import {
  actorOf,
  createEmployee,
  createTestCore,
  errorOf,
  seedCatalogForTest,
  TOPIC_OUTPUT,
} from "./helpers.ts";

let core: Core;
let alice: Awaited<ReturnType<typeof createEmployee>>;
let boss: Awaited<ReturnType<typeof createEmployee>>;
const openServers: Server[] = [];

beforeEach(async () => {
  await seedCatalogForTest();
  core = createTestCore().core;
  alice = await createEmployee(core, { username: "alice" });
  boss = await createEmployee(core, { username: "boss", role: "admin" });
});

afterEach(async () => {
  await Promise.all(
    openServers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

interface StubCall {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

interface Stub {
  baseUrl: string;
  calls: StubCall[];
  /** 连通性检查打到 /models 的请求 */
  modelCalls: StubCall[];
}

/** 假的 OpenAI 兼容接口：记下收到的请求，按提示内容返回一段合法的结构化结果。 */
function startStub(): Promise<Stub> {
  const stub: Stub = { baseUrl: "", calls: [], modelCalls: [] };
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const url = request.url ?? "";
      if (request.method === "GET" && url.endsWith("/models")) {
        stub.modelCalls.push({
          path: url,
          authorization: request.headers.authorization,
          body: {},
        });
        reply(response, 200, { object: "list", data: [{ id: "stub-model" }] });
        return;
      }
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      stub.calls.push({ path: url, authorization: request.headers.authorization, body });
      const authorization = request.headers.authorization ?? "";
      if (body.model === "echo-error") {
        // 有些中转会把密钥回显在报错里，应用不能把它原样转出去。
        reply(response, 401, { error: { message: `rejected: ${authorization}` } });
        return;
      }
      if (body.model === "picky-relay" && "reasoning_effort" in body) {
        // 有的接口对不支持推理的模型直接拒绝这个参数。
        reply(response, 400, {
          error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model." },
        });
        return;
      }
      const messages = JSON.stringify(body.messages ?? []);
      const output = messages.includes("pong") ? { ok: true, reply: "pong" } : TOPIC_OUTPUT;
      const content = JSON.stringify(output);
      const usage = { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 };
      const common = { id: "chatcmpl-stub", created: 1, model: body.model };
      if (body.stream === true) {
        // 流式请求按真实接口的协议回 SSE：响应头立刻到达，内容分两段给，用量放在最后一段。
        response.statusCode = 200;
        response.setHeader("content-type", "text/event-stream");
        const chunk = (part: Record<string, unknown>, withUsage = false) =>
          `data: ${JSON.stringify({
            ...common,
            object: "chat.completion.chunk",
            choices: [{ index: 0, ...part }],
            ...(withUsage ? { usage } : {}),
          })}\n\n`;
        response.end(
          chunk({ delta: { role: "assistant", content }, finish_reason: null }) +
            chunk({ delta: {}, finish_reason: "stop" }, true) +
            "data: [DONE]\n\n",
        );
        return;
      }
      reply(response, 200, {
        ...common,
        object: "chat.completion",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage,
      });
    });
  });
  openServers.push(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("测试服务没有监听成功");
      stub.baseUrl = `http://127.0.0.1:${address.port}/v1`;
      resolve(stub);
    });
  });
}

function reply(response: ServerResponse, status: number, payload: unknown): void {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(payload));
}

/** 不注入假模型的核心：它会在调用时去读“模型接入”的配置。 */
function configuredCore(): Core {
  return createCore({ queue: null });
}

/** bot 令牌默认拿到的范围：没有管理范围。 */
function botActor(): Actor {
  return {
    userId: alice.id,
    via: "api",
    scopes: ["content:read", "content:write", "generation:request"],
    tokenId: randomUUID(),
  };
}

describe("模型接入", () => {
  it("没保存过时，生效的就是环境变量（含代码默认值）；读取和修改都要求管理范围", async () => {
    expect(await core.settings.currentLlm()).toEqual({
      model: llmConfig().LLM_MODEL,
      timeoutMs: llmConfig().LLM_TIMEOUT_MS,
    });

    const view = await core.settings.getLlm(actorOf(boss));
    expect(view.sources).toEqual({ baseUrl: "env", model: "env", timeoutMs: "env", reasoningEffort: "env" });
    expect(view.apiKeyState).toBe("env");
    expect(view).not.toHaveProperty("apiKey");

    expect(await errorOf(core.settings.getLlm(actorOf(alice)))).toMatchObject({ code: "FORBIDDEN" });
    expect(await errorOf(core.settings.updateLlm({ model: "x" }, actorOf(alice)))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await errorOf(core.settings.updateLlm({ model: "x" }, botActor()))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await errorOf(core.settings.testLlm({ model: "x" }, botActor()))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("保存后以页面为准；密钥加密入库，任何出口都不返回明文", async () => {
    const secret = "sk-relay-secret-1234";
    const view = await core.settings.updateLlm(
      {
        baseUrl: "https://relay.example.com/v1",
        model: "relay-model",
        apiKey: secret,
        timeoutMs: 123_000,
        reasoningEffort: "low",
      },
      actorOf(boss),
    );
    expect(view).toMatchObject({
      baseUrl: "https://relay.example.com/v1",
      model: "relay-model",
      timeoutMs: 123_000,
      reasoningEffort: "low",
      apiKeyState: "saved",
      apiKeyHint: "1234",
      updatedByName: "boss",
    });
    expect(view.sources).toEqual({
      baseUrl: "settings",
      model: "settings",
      timeoutMs: "settings",
      reasoningEffort: "settings",
    });
    expect(JSON.stringify(view)).not.toContain(secret);
    expect(await core.settings.currentLlm()).toMatchObject({ model: "relay-model", timeoutMs: 123_000 });

    // 库里是密文，能解回明文。
    const [row] = await getDb()
      .select({ value: appSettingTable.value })
      .from(appSettingTable)
      .where(eq(appSettingTable.key, LLM_SETTING_KEY));
    const stored = row?.value as { apiKey?: string };
    expect(stored.apiKey).toBeTruthy();
    expect(stored.apiKey).not.toBe(secret);
    expect(decryptSecret(stored.apiKey ?? "")).toBe(secret);

    // 审计只记“密钥被替换了”，明文和密文都不留。
    const audits = await getDb()
      .select({ metadata: auditLogTable.metadata })
      .from(auditLogTable)
      .where(eq(auditLogTable.objectId, LLM_SETTING_KEY));
    const text = JSON.stringify(audits);
    expect(text).toContain("replaced");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(stored.apiKey ?? "");
  });

  it("生成任务真的用页面配置的接口、模型和密钥去调用", async () => {
    const stub = await startStub();
    await core.settings.updateLlm(
      { baseUrl: stub.baseUrl, model: "relay-model", apiKey: "sk-relay-secret-1234" },
      actorOf(boss),
    );
    const app = configuredCore();
    const actor = actorOf(alice);

    const job = await app.generation.requestTopics(actor, { requestId: randomUUID() });
    expect(job.model).toBe("relay-model");
    await app.generation.runJob(job.id);

    expect(await app.generation.getJob(actor, job.id)).toMatchObject({
      status: "succeeded",
      model: "relay-model",
    });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.path).toBe("/v1/chat/completions");
    expect(stub.calls[0]?.authorization).toBe("Bearer sk-relay-secret-1234");
    expect(stub.calls[0]?.body.model).toBe("relay-model");
    // 要求接口按 JSON Schema 返回，这是选题与成稿都依赖的能力。
    expect(JSON.stringify(stub.calls[0]?.body.response_format)).toContain("json_schema");
    // 用流式请求：本地模型生成慢，非流式要等整篇生成完才给响应头，会被 HTTP 客户端的响应头超时掐断。
    expect(stub.calls[0]?.body.stream).toBe(true);
  });

  it("推理强度选“不指定”时请求里不带 reasoning_effort（有的接口不认识这个参数）；其余原样发给接口", async () => {
    const stub = await startStub();
    const app = configuredCore();
    const actor = actorOf(alice);
    const cases = [
      ["default", undefined],
      ["none", "none"],
      ["low", "low"],
    ] as const;
    for (const [effort, sent] of cases) {
      await core.settings.updateLlm(
        { baseUrl: stub.baseUrl, model: `m-${effort}`, reasoningEffort: effort },
        actorOf(boss),
      );
      const job = await app.generation.requestTopics(actor, { requestId: randomUUID() });
      await app.generation.runJob(job.id);
      expect("reasoning_effort" in (stub.calls.at(-1)?.body ?? {})).toBe(sent !== undefined);
      expect(stub.calls.at(-1)?.body.reasoning_effort).toBe(sent);
    }
  });

  it("省略 apiKey 保持不变；密文解不开时回退到环境变量里的密钥并提示重新填写；传空字符串清除", async () => {
    const stub = await startStub();
    await core.settings.updateLlm({ model: "m1", apiKey: "sk-first-key-abcd" }, actorOf(boss));
    await core.settings.updateLlm({ model: "m2", baseUrl: stub.baseUrl }, actorOf(boss));
    expect(await core.settings.getLlm(actorOf(boss))).toMatchObject({
      model: "m2",
      apiKeyState: "saved",
      apiKeyHint: "abcd",
    });

    // 签名密钥换过之后，之前保存的密钥就解不开了。
    await getDb()
      .update(appSettingTable)
      .set({ value: { model: "m2", baseUrl: stub.baseUrl, apiKey: "v1.bad.bad.bad" } })
      .where(eq(appSettingTable.key, LLM_SETTING_KEY));
    expect(await core.settings.getLlm(actorOf(boss))).toMatchObject({ apiKeyState: "unreadable" });

    const app = configuredCore();
    const job = await app.generation.requestTopics(actorOf(alice), { requestId: randomUUID() });
    await app.generation.runJob(job.id);
    expect(stub.calls.at(-1)?.authorization).toBe(`Bearer ${llmConfig().LLM_API_KEY}`);

    const cleared = await core.settings.updateLlm({ apiKey: "" }, actorOf(boss));
    expect(cleared.apiKeyState).toBe("env");
    expect(cleared.apiKeyHint).toBeNull();
  });

  it("不合法的输入被拒绝；至少要改一项", async () => {
    const admin = actorOf(boss);
    expect(
      await errorOf(core.settings.updateLlm({ baseUrl: "ftp://relay.example.com/v1" }, admin)),
    ).toMatchObject({
      code: "VALIDATION",
    });
    expect(await errorOf(core.settings.updateLlm({ timeoutMs: 1_000 }, admin))).toMatchObject({
      code: "VALIDATION",
    });
    expect(await errorOf(core.settings.updateLlm({ model: "" }, admin))).toMatchObject({
      code: "VALIDATION",
    });
    expect(await errorOf(core.settings.updateLlm({}, admin))).toMatchObject({ code: "VALIDATION" });
    // 只有空格的密钥不能被当成“清除”。
    expect(await errorOf(core.settings.updateLlm({ apiKey: "   " }, admin))).toMatchObject({
      code: "VALIDATION",
    });
  });

  it("测试连接可以什么都不填：测的就是当前生效的配置", async () => {
    const stub = await startStub();
    await core.settings.updateLlm(
      { baseUrl: stub.baseUrl, model: "relay-model", apiKey: "sk-saved-key-5151" },
      actorOf(boss),
    );
    expect(await core.settings.testLlm({}, actorOf(boss))).toMatchObject({ ok: true, model: "relay-model" });
    expect(stub.calls.at(-1)?.authorization).toBe("Bearer sk-saved-key-5151");
  });

  it("测试连接：用页面上还没保存的值真的调用一次，不改动已保存的配置", async () => {
    const stub = await startStub();
    const result = await core.settings.testLlm(
      { baseUrl: stub.baseUrl, apiKey: "sk-probe-key-9999", model: "probe-model" },
      actorOf(boss),
    );
    expect(result).toMatchObject({ ok: true, model: "probe-model", outputTokens: 40 });
    expect(stub.calls[0]?.authorization).toBe("Bearer sk-probe-key-9999");
    // 测试不等于保存。
    expect(await core.settings.currentLlm()).toMatchObject({ model: llmConfig().LLM_MODEL });
  });

  it("接口不认识 reasoning_effort：提示可以改成“不指定”，改完就能通过", async () => {
    const stub = await startStub();
    const admin = actorOf(boss);
    const rejected = await core.settings.testLlm(
      { baseUrl: stub.baseUrl, model: "picky-relay", reasoningEffort: "none" },
      admin,
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain("不指定");

    const passed = await core.settings.testLlm(
      { baseUrl: stub.baseUrl, model: "picky-relay", reasoningEffort: "default" },
      admin,
    );
    expect(passed).toMatchObject({ ok: true, model: "picky-relay" });
    expect("reasoning_effort" in (stub.calls.at(-1)?.body ?? {})).toBe(false);
  });

  it("测试连接失败：说清原因，不把密钥回显出来，也不抛异常", async () => {
    const admin = actorOf(boss);
    const refused = await core.settings.testLlm({ baseUrl: "http://127.0.0.1:1/v1", model: "x" }, admin);
    expect(refused.ok).toBe(false);
    expect(refused.message).not.toBe("");

    const stub = await startStub();
    const echoed = await core.settings.testLlm(
      { baseUrl: stub.baseUrl, apiKey: "sk-echoed-key-8888", model: "echo-error" },
      admin,
    );
    expect(echoed.ok).toBe(false);
    expect(echoed.message).not.toContain("sk-echoed-key-8888");
  });

  it("连通性检查用的是当前生效的配置，并带上密钥（中转服务的模型列表也要鉴权）", async () => {
    const stub = await startStub();
    await core.settings.updateLlm(
      { baseUrl: stub.baseUrl, model: "relay-model", apiKey: "sk-ping-key-4321" },
      actorOf(boss),
    );
    expect(await core.settings.pingLlm()).toEqual({ ok: true, model: "relay-model" });
    expect(stub.modelCalls).toHaveLength(1);
    expect(stub.modelCalls[0]?.path).toBe("/v1/models");
    expect(stub.modelCalls[0]?.authorization).toBe("Bearer sk-ping-key-4321");
  });
});
