// LLM 网关：业务代码只依赖 LlmGateway 接口，不直接依赖某个模型供应商。
// 当前实现走 Vercel AI SDK 的 OpenAI 兼容接口：本地 Ollama 和各类中转服务都是这个协议。
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type LlmConfig, llmConfig } from "@geo-platform/config";
import { Output, streamText } from "ai";
import type { ZodType } from "zod";

export type LlmErrorCode = "LLM_UNAVAILABLE" | "LLM_BAD_OUTPUT" | "LLM_TIMEOUT";

/** 模型调用失败。原始输出随错误保留，便于排查。 */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly rawText: string | undefined;

  constructor(code: LlmErrorCode, message: string, rawText?: string) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.rawText = rawText;
  }
}

export interface StructuredInput<T> {
  instructions: string;
  prompt: string;
  schema: ZodType<T>;
  maxOutputTokens?: number;
  temperature?: number;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface LlmResult<T> {
  output: T;
  usage: LlmUsage;
  durationMs: number;
  model: string;
  providerRequestId: string | undefined;
  rawText: string;
}

export interface LlmGateway {
  readonly model: string;
  ping(): Promise<{ ok: boolean; detail?: string }>;
  generateStructured<T>(input: StructuredInput<T>): Promise<LlmResult<T>>;
}

/**
 * 从模型输出里尽量取回一段 JSON：去掉思考段和代码围栏。
 * 只在 SDK 严格解析失败后使用，解析结果仍要过 schema 校验。
 */
export function extractJsonCandidate(text: string): string {
  const withoutThinking = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? withoutThinking).trim();
  const start = body.search(/[{[]/);
  return start >= 0 ? body.slice(start) : body;
}

function lenientParse<T>(schema: ZodType<T>, text: string): T | undefined {
  const candidate = extractJsonCandidate(text);
  if (!candidate) return undefined;
  try {
    const result = schema.safeParse(JSON.parse(candidate) as unknown);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export function createLlmGateway(config: LlmConfig = llmConfig()): LlmGateway {
  const provider = createOpenAICompatible({
    name: "ollama",
    baseURL: config.LLM_BASE_URL,
    apiKey: config.LLM_API_KEY,
    // 用 response_format=json_schema 约束结构；不开启时 SDK 在兼容端点上不会生成内容。
    supportsStructuredOutputs: true,
  });

  return {
    model: config.LLM_MODEL,

    async ping() {
      try {
        const response = await fetch(`${config.LLM_BASE_URL}/models`, {
          // 中转服务的模型列表也要鉴权；Ollama 不认这个头，带着没有影响。
          headers: { authorization: `Bearer ${config.LLM_API_KEY}` },
          signal: AbortSignal.timeout(5_000),
        });
        return response.ok ? { ok: true } : { ok: false, detail: `HTTP ${response.status}` };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message : String(error) };
      }
    },

    async generateStructured<T>(input: StructuredInput<T>) {
      const startedAt = Date.now();
      // 不做静默重试：每次调用都是一次独立尝试，消耗要如实记账。
      // 超时用这一个信号控制；信号触发后收到的任何错误都按超时报告。
      const signal = AbortSignal.timeout(config.LLM_TIMEOUT_MS);
      // 流式调用里接口出错不会抛出来，而是交给 onError。记在这里，收完流再判断。
      const captured: { error: unknown } = { error: undefined };
      let text = "";
      // 用流式请求：本地模型非流式时要等整篇生成完才给响应头，
      // 而 HTTP 客户端收不到响应头有固定上限（5 分钟），超过就断开，和“AI 接入”里配的超时无关。
      // 流式请求的响应头立刻到达，等多久只由上面的信号决定。
      const stream = streamText({
        model: provider.chatModel(config.LLM_MODEL),
        instructions: input.instructions,
        prompt: input.prompt,
        output: Output.object({ schema: input.schema }),
        maxOutputTokens: input.maxOutputTokens ?? config.LLM_MAX_OUTPUT_TOKENS,
        temperature: input.temperature ?? 0.7,
        maxRetries: 0,
        abortSignal: signal,
        providerOptions: {
          // 思考型模型默认会把预算耗在推理上，交互式生成显式关闭或降低。
          // 选“不指定”时不发这个参数：有的接口不认识它，会直接拒绝请求。
          openaiCompatible: {
            reasoningEffort:
              config.LLM_REASONING_EFFORT === "default" ? undefined : config.LLM_REASONING_EFFORT,
          },
        },
        onError: ({ error }) => {
          captured.error ??= error;
        },
      });
      try {
        text = await stream.text;
      } catch (error) {
        captured.error ??= error;
      }
      if (captured.error !== undefined) {
        // 连接断开或超时：已经收到的文字不当作结果，哪怕它恰好能解析。
        const timedOut = signal.aborted;
        const detail = captured.error instanceof Error ? captured.error.message : String(captured.error);
        throw new LlmError(
          timedOut ? "LLM_TIMEOUT" : "LLM_UNAVAILABLE",
          timedOut ? "模型响应超时" : `模型调用失败：${detail}`,
          text || undefined,
        );
      }

      // SDK 严格解析失败时仍可能拿到了可用文本，先尝试宽松解析。
      const strict = await Promise.resolve(stream.output).catch(() => undefined);
      const output = strict ?? lenientParse(input.schema, text);
      if (output === undefined) {
        throw new LlmError("LLM_BAD_OUTPUT", "模型输出无法解析为约定结构，请重试", text);
      }
      const usage = await stream.usage;
      return {
        output,
        usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
        durationMs: Date.now() - startedAt,
        model: config.LLM_MODEL,
        providerRequestId: (await stream.response).id,
        rawText: text,
      };
    },
  };
}

/** 测试与离线开发用的假网关：按类型返回预设结果。 */
export class FakeLlmGateway implements LlmGateway {
  model = "fake-model";
  calls = 0;
  prompts: string[] = [];
  failNext: LlmErrorCode | null = null;

  constructor(private readonly respond: (prompt: string) => unknown) {}

  async ping() {
    return { ok: true };
  }

  async generateStructured<T>(input: StructuredInput<T>): Promise<LlmResult<T>> {
    this.calls += 1;
    this.prompts.push(input.prompt);
    if (this.failNext) {
      const code = this.failNext;
      this.failNext = null;
      throw new LlmError(code, "模拟失败");
    }
    const output = input.schema.parse(this.respond(input.prompt));
    return {
      output,
      usage: { inputTokens: 100, outputTokens: 50 },
      durationMs: 1,
      model: this.model,
      providerRequestId: "fake-request",
      rawText: JSON.stringify(output),
    };
  }
}
