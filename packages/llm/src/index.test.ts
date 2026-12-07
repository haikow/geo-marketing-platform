import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { llmConfig } from "@geo-platform/config";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createLlmGateway, extractJsonCandidate, FakeLlmGateway, LlmError } from "./index.ts";

const schema = z.object({ title: z.string() });

describe("extractJsonCandidate", () => {
  it("原样返回干净的 JSON", () => {
    expect(extractJsonCandidate('{"title":"a"}')).toBe('{"title":"a"}');
  });

  it("去掉思考段、代码围栏和前导说明", () => {
    const text = '<think>internal reasoning {"x":1}</think>\n好的，结果如下：\n```json\n{"title":"a"}\n```';
    expect(extractJsonCandidate(text)).toBe('{"title":"a"}');
  });
});

describe("FakeLlmGateway", () => {
  it("返回预设结果并统计调用次数", async () => {
    const gateway = new FakeLlmGateway(() => ({ title: "Hello" }));
    const result = await gateway.generateStructured({ instructions: "", prompt: "p", schema });
    expect(result.output).toEqual({ title: "Hello" });
    expect(gateway.calls).toBe(1);
  });

  it("预设失败只生效一次", async () => {
    const gateway = new FakeLlmGateway(() => ({ title: "Hello" }));
    gateway.failNext = "LLM_TIMEOUT";
    await expect(
      gateway.generateStructured({ instructions: "", prompt: "p", schema }),
    ).rejects.toBeInstanceOf(LlmError);
    expect(gateway.failNext).toBeNull();
    await expect(
      gateway.generateStructured({ instructions: "", prompt: "p", schema }),
    ).resolves.toMatchObject({ output: { title: "Hello" } });
  });

  it("不符合结构时抛出错误", async () => {
    const gateway = new FakeLlmGateway(() => ({ other: 1 }));
    await expect(gateway.generateStructured({ instructions: "", prompt: "p", schema })).rejects.toThrow();
  });
});

interface FakeApi {
  baseURL: string;
  /** 收到的请求体，按先后排列 */
  requests: Record<string, unknown>[];
  close: () => Promise<void>;
}

/** 起一个假的 OpenAI 兼容接口：记下收到的请求体，怎么回应由调用方决定。 */
async function startFakeApi(respond: (res: ServerResponse) => void): Promise<FakeApi> {
  const requests: Record<string, unknown>[] = [];
  const server = createServer((request, res) => {
    let raw = "";
    request.on("data", (chunk: string) => {
      raw += chunk;
    });
    request.on("end", () => {
      requests.push(JSON.parse(raw) as Record<string, unknown>);
      respond(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** 一段按 OpenAI 兼容协议流式返回的聊天回复。 */
function sseChunk(choice: Record<string, unknown>, usage?: Record<string, unknown>): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-fake",
    object: "chat.completion.chunk",
    created: 1,
    model: "fake",
    choices: [{ index: 0, ...choice }],
    ...(usage ? { usage } : {}),
  })}\n\n`;
}

const STARTED = sseChunk({ delta: { role: "assistant", content: '{"title":"Hello"}' }, finish_reason: null });

describe("createLlmGateway 对真实 HTTP 接口的行为", () => {
  let api: FakeApi | null = null;
  afterEach(async () => {
    await api?.close();
    api = null;
  });

  it("用流式请求调用：响应头立刻到达，长时间的生成不会被 HTTP 客户端的响应头超时掐断", async () => {
    api = await startFakeApi((res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(STARTED);
      res.write(
        sseChunk(
          { delta: {}, finish_reason: "stop" },
          { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        ),
      );
      res.end("data: [DONE]\n\n");
    });
    const gateway = createLlmGateway({
      ...llmConfig(),
      LLM_BASE_URL: api.baseURL,
      LLM_MODEL: "fake",
      LLM_REASONING_EFFORT: "default",
    });

    const result = await gateway.generateStructured({ instructions: "", prompt: "p", schema });

    expect(api.requests[0]?.stream).toBe(true);
    expect(result.output).toEqual({ title: "Hello" });
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
    expect(result.providerRequestId).toBe("chatcmpl-fake");
  });

  it("输出中途断开：即使已收到的文字能解析，也按调用失败报告，不拿半截结果充数", async () => {
    api = await startFakeApi((res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(STARTED);
      res.destroy();
    });
    const gateway = createLlmGateway({
      ...llmConfig(),
      LLM_BASE_URL: api.baseURL,
      LLM_MODEL: "fake",
      LLM_REASONING_EFFORT: "default",
    });

    await expect(gateway.generateStructured({ instructions: "", prompt: "p", schema })).rejects.toMatchObject(
      { code: "LLM_UNAVAILABLE" },
    );
  });

  it("等不到模型回应：按超时报告", async () => {
    api = await startFakeApi(() => {});
    const gateway = createLlmGateway({
      ...llmConfig(),
      LLM_BASE_URL: api.baseURL,
      LLM_MODEL: "fake",
      LLM_REASONING_EFFORT: "default",
      LLM_TIMEOUT_MS: 500,
    });

    await expect(gateway.generateStructured({ instructions: "", prompt: "p", schema })).rejects.toMatchObject(
      { code: "LLM_TIMEOUT" },
    );
  });
});
