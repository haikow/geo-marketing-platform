// LLM 网关：业务代码只依赖 LlmGateway 接口，不直接依赖某个模型供应商。
// 默认内置直连本机 Hydrogen（hydrogen://local，调用 agy CLI，支持直接看视频与图片做多模态拆解和创作）；
// 同时完整支持任何 OpenAI 兼容 HTTP(S) 接口（本地 Ollama 或云端中转网关）。
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type LlmConfig, llmConfig } from "@geo-platform/config";
import { Output, streamText } from "ai";
import { type ZodType, z } from "zod";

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

/** 传给模型网关的多模态媒体附件（视频或图片）。 */
export interface LlmMediaInput {
  kind: "image" | "video";
  mimeType: string;
  data: Uint8Array;
  fileName?: string;
}

export interface StructuredInput<T> {
  instructions: string;
  prompt: string;
  schema: ZodType<T>;
  maxOutputTokens?: number;
  temperature?: number;
  /** 可选多模态附件：爆款视频、帖子图片或授权素材文件 */
  media?: LlmMediaInput[];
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

export interface HydrogenCliResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type HydrogenCliRunner = (input: {
  bin: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}) => Promise<HydrogenCliResult>;

export interface LlmGatewayOptions {
  /** 测试时注入假的子进程执行器，避免单测依赖真实模型网络 */
  hydrogenRunner?: HydrogenCliRunner;
  /** 测试时覆盖 agy 可执行文件路径 */
  agyBin?: string;
}

export const HYDROGEN_LOCAL_PROTOCOL = "hydrogen://local";

export function isHydrogenBaseUrl(baseUrl: string): boolean {
  return baseUrl.trim().toLowerCase() === HYDROGEN_LOCAL_PROTOCOL;
}

/**
 * 从模型输出里尽量取回一段 JSON：去掉思考段和代码围栏。
 * 只在严格解析失败后使用，解析结果仍要过 schema 校验。
 */
export function extractJsonCandidate(text: string): string {
  const withoutThinking = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced?.[1] ?? withoutThinking).trim();
  const start = body.search(/[{[]/);
  if (start < 0) return body;
  const sliced = body.slice(start);
  // 去掉 JSON 对象或数组末尾可能附带的解释性文字
  const openChar = sliced[0];
  const closeChar = openChar === "[" ? "]" : "}";
  const lastClose = sliced.lastIndexOf(closeChar);
  return lastClose >= 0 ? sliced.slice(0, lastClose + 1) : sliced;
}

function lenientParse<T>(schema: ZodType<T>, text: string): { data?: T; issues?: string } {
  const candidate = extractJsonCandidate(text);
  if (!candidate) return { issues: "empty output" };
  try {
    const parsed = JSON.parse(candidate) as unknown;
    const result = schema.safeParse(parsed);
    if (result.success) return { data: result.data };
    const summary = result.error.issues
      .slice(0, 5)
      .map((item) => `${item.path.join(".") || "root"}: ${item.message}`)
      .join("; ");
    return { issues: summary };
  } catch (error) {
    return { issues: error instanceof Error ? error.message : "invalid JSON" };
  }
}

function extForMime(mimeType: string, kind: "image" | "video"): string {
  const normalized = mimeType.toLowerCase();
  if (normalized.includes("png")) return "png";
  if (normalized.includes("webp")) return "webp";
  if (normalized.includes("jpeg") || normalized.includes("jpg")) return "jpg";
  if (normalized.includes("webm")) return "webm";
  if (normalized.includes("quicktime") || normalized.includes("mov")) return "mov";
  return kind === "video" ? "mp4" : "jpg";
}

function resolveHydrogenModel(requested: string): string {
  const trimmed = requested.trim();
  if (trimmed.startsWith("gemini-") || trimmed.startsWith("claude-")) return trimmed;
  return "gemini-4-hydrogen-medium";
}

async function resolveAgyBinary(explicit?: string): Promise<string> {
  const candidates = [
    explicit,
    process.env.AGY_BIN,
    path.join(os.homedir(), ".local/bin/agy"),
    "/Users/a1234/.local/bin/agy",
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ].filter((item): item is string => Boolean(item?.trim()));
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // 继续尝试下一个候选路径
    }
  }
  return candidates[0] ?? "agy";
}

function cleanChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const [key, value] of Object.entries(process.env)) {
    if (key !== "NODE_ENV" && !key.startsWith("ANTIGRAVITY_")) {
      env[key] = value;
    }
  }
  return env;
}

const defaultHydrogenRunner: HydrogenCliRunner = ({ bin, args, cwd, env, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const child = spawn(/* turbopackIgnore: true */ bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, stdout, stderr, timedOut });
    });
  });

/**
 * 若本机装有 ffmpeg，为视频抽最多 4 张代表关键帧放在临时目录内：
 * - Hydrogen 既能直接 read_file 看原视频，也能秒看关键帧；
 * - OpenAI 兼容接口不收原始 MP4 时，也能把关键帧作为多模态图片送入模型。
 */
async function tryExtractVideoKeyframes(
  videoPath: string,
  outDir: string,
  prefix: string,
): Promise<string[]> {
  const ffmpegCandidates = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"];
  let ffmpegBin: string | null = null;
  for (const candidate of ffmpegCandidates) {
    if (candidate === "ffmpeg") {
      ffmpegBin = candidate;
      break;
    }
    try {
      await access(candidate, fsConstants.X_OK);
      ffmpegBin = candidate;
      break;
    } catch {
      // 继续找
    }
  }
  if (!ffmpegBin) return [];
  const pattern = path.join(outDir, `${prefix}-frame-%d.jpg`);
  await new Promise<void>((resolve) => {
    const proc = spawn(
      /* turbopackIgnore: true */ ffmpegBin,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        videoPath,
        "-vf",
        "fps=1/2,scale='min(720,iw)':-2",
        "-frames:v",
        "4",
        "-q:v",
        "4",
        pattern,
      ],
      { stdio: "ignore" },
    );
    const killTimer = setTimeout(() => proc.kill("SIGKILL"), 8_000);
    proc.on("error", () => {
      clearTimeout(killTimer);
      resolve();
    });
    proc.on("close", () => {
      clearTimeout(killTimer);
      resolve();
    });
  });

  const files = (await readdir(outDir).catch(() => []))
    .filter((name) => name.startsWith(`${prefix}-frame-`) && name.endsWith(".jpg"))
    .sort()
    .map((name) => path.join(outDir, name));
  return files;
}

interface AgyEnvelope {
  status?: string;
  response?: string;
  error?: string;
  conversation_id?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

function parseAgyEnvelope(stdout: string): AgyEnvelope | null {
  const trimmed = stdout.trim();
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    const candidate = line.trim();
    if (candidate.startsWith("{") && candidate.endsWith("}")) {
      try {
        return JSON.parse(candidate) as AgyEnvelope;
      } catch {
        // 继续往前找 JSON 行
      }
    }
  }
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed) as AgyEnvelope;
    } catch {
      return null;
    }
  }
  return null;
}

function createHydrogenGateway(config: LlmConfig, options: LlmGatewayOptions = {}): LlmGateway {
  const runner = options.hydrogenRunner ?? defaultHydrogenRunner;
  const effectiveModel = resolveHydrogenModel(config.LLM_MODEL);

  return {
    model: effectiveModel,

    async ping() {
      const bin = await resolveAgyBinary(options.agyBin);
      try {
        await access(bin, fsConstants.X_OK);
        return { ok: true };
      } catch {
        return {
          ok: false,
          detail: `未找到可执行的 Hydrogen CLI（${bin}），请确认已安装 agy 或在“AI 接入”改用自定义接口`,
        };
      }
    },

    async generateStructured<T>(input: StructuredInput<T>): Promise<LlmResult<T>> {
      const startedAt = Date.now();
      const bin = await resolveAgyBinary(options.agyBin);
      const scratchDir = await mkdtemp(path.join(os.tmpdir(), "geo-hydrogen-"));
      try {
        const mediaLines: string[] = [];
        const mediaItems = input.media ?? [];
        for (let idx = 0; idx < mediaItems.length; idx += 1) {
          const item = mediaItems[idx];
          if (!item) continue;
          const ext = extForMime(item.mimeType, item.kind);
          const filePath = path.join(scratchDir, `media-${idx + 1}.${ext}`);
          await writeFile(filePath, item.data);
          mediaLines.push(`- ${filePath} (${item.kind}, ${item.mimeType})`);
          if (item.kind === "video") {
            const frames = await tryExtractVideoKeyframes(filePath, scratchDir, `media-${idx + 1}`);
            for (const frame of frames) {
              mediaLines.push(`- ${frame} (extracted video keyframe image/jpeg)`);
            }
          }
        }

        const jsonSchema = z.toJSONSchema(input.schema);
        const hasMedia = mediaLines.length > 0;
        const executionRule = hasMedia
          ? [
              "CRITICAL EXECUTION MODE:",
              `- Attached media files are placed in ${scratchDir}:`,
              ...mediaLines,
              "- You MUST call `read_file` ONLY on the listed media files above to inspect the video/images.",
              "- NEVER call `run_command`, `write_file`, `edit_file`, `search_web`, or access any path outside those media files.",
              "- After inspecting the media, return ONLY a single valid JSON object matching the JSON Schema below (no markdown fences, no commentary).",
            ].join("\n")
          : [
              "CRITICAL EXECUTION MODE:",
              "- You are acting strictly as a stateless structured-JSON completion engine.",
              "- NEVER invoke or call any tools (do not read files, search, or run commands).",
              "- Return ONLY a single valid JSON object matching the JSON Schema below (no markdown code fences, no explanations before or after).",
            ].join("\n");

        const fullPrompt = [
          executionRule,
          `REQUIRED JSON SCHEMA:\n${JSON.stringify(jsonSchema)}`,
          `<SYSTEM_INSTRUCTIONS>\n${input.instructions}\n</SYSTEM_INSTRUCTIONS>`,
          `<USER_PROMPT>\n${input.prompt}\n</USER_PROMPT>`,
        ].join("\n\n");

        const buildArgs = (promptText: string, resumeId?: string): string[] => {
          const args = ["--model", effectiveModel, "--disable-slash-commands", "--output-format", "json"];
          if (config.LLM_REASONING_EFFORT !== "default") {
            args.push("--effort", config.LLM_REASONING_EFFORT);
          }
          if (hasMedia) {
            args.push("--add-dir", scratchDir);
          }
          if (resumeId) {
            args.push("-r", resumeId);
          }
          args.push("-p", promptText);
          return args;
        };

        const env = cleanChildEnv();
        let res: HydrogenCliResult;
        try {
          res = await runner({
            bin,
            args: buildArgs(fullPrompt),
            cwd: scratchDir,
            env,
            timeoutMs: config.LLM_TIMEOUT_MS,
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new LlmError("LLM_UNAVAILABLE", `Hydrogen 通道启动失败：${detail}`);
        }

        if (res.timedOut) {
          throw new LlmError("LLM_TIMEOUT", "Hydrogen 模型响应超时", res.stdout || undefined);
        }

        const envelope = parseAgyEnvelope(res.stdout);
        if (res.exitCode !== 0 || !envelope || envelope.status !== "SUCCESS") {
          const reason = (envelope?.error || res.stderr || res.stdout || `exit=${res.exitCode}`).slice(
            0,
            240,
          );
          throw new LlmError("LLM_UNAVAILABLE", `Hydrogen 调用失败：${reason}`, res.stdout || undefined);
        }

        let rawText = String(envelope.response ?? "");
        let inputTokens = envelope.usage?.input_tokens;
        let outputTokens = envelope.usage?.output_tokens;
        let parsed = lenientParse(input.schema, rawText);

        // 若首次输出漏字段或格式不合 Schema，且时间充裕，在同一会话内做一次有界自动修复
        const remainingMs = config.LLM_TIMEOUT_MS - (Date.now() - startedAt);
        if (parsed.data === undefined && envelope.conversation_id && remainingMs > 15_000) {
          const repairPrompt = [
            "CRITICAL: Return ONLY one corrected valid JSON object (no markdown fences, no commentary).",
            `Your previous output failed JSON Schema validation: ${parsed.issues ?? "invalid structure"}.`,
            `Ensure every required field satisfies:\n${JSON.stringify(jsonSchema)}`,
          ].join("\n\n");
          const repaired = await runner({
            bin,
            args: buildArgs(repairPrompt, envelope.conversation_id),
            cwd: scratchDir,
            env,
            timeoutMs: remainingMs,
          }).catch(() => null);
          if (repaired && !repaired.timedOut && repaired.exitCode === 0) {
            const repairEnv = parseAgyEnvelope(repaired.stdout);
            if (repairEnv?.status === "SUCCESS" && repairEnv.response) {
              rawText = String(repairEnv.response);
              if (typeof repairEnv.usage?.input_tokens === "number") {
                inputTokens = (inputTokens ?? 0) + repairEnv.usage.input_tokens;
              }
              if (typeof repairEnv.usage?.output_tokens === "number") {
                outputTokens = (outputTokens ?? 0) + repairEnv.usage.output_tokens;
              }
              parsed = lenientParse(input.schema, rawText);
            }
          }
        }

        if (parsed.data === undefined) {
          throw new LlmError("LLM_BAD_OUTPUT", "模型输出无法解析为约定结构，请重试", rawText);
        }

        return {
          output: parsed.data,
          usage: { inputTokens, outputTokens },
          durationMs: Date.now() - startedAt,
          model: effectiveModel,
          providerRequestId: envelope.conversation_id,
          rawText,
        };
      } finally {
        await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

/** 将多模态媒体转为可送入 OpenAI 兼容视觉接口的图片帧（原图 + 视频抽出的关键帧）。 */
async function collectVisualImages(
  media: LlmMediaInput[],
): Promise<Array<{ data: Uint8Array; mimeType: string }>> {
  const images: Array<{ data: Uint8Array; mimeType: string }> = [];
  let tempDir: string | null = null;
  try {
    for (let idx = 0; idx < media.length; idx += 1) {
      const item = media[idx];
      if (!item) continue;
      if (item.kind === "image") {
        images.push({ data: item.data, mimeType: item.mimeType });
      } else if (item.kind === "video") {
        tempDir ??= await mkdtemp(path.join(os.tmpdir(), "geo-llm-frames-"));
        const videoPath = path.join(tempDir, `video-${idx + 1}.${extForMime(item.mimeType, "video")}`);
        await writeFile(videoPath, item.data);
        const frames = await tryExtractVideoKeyframes(videoPath, tempDir, `video-${idx + 1}`);
        for (const frame of frames) {
          const bytes = await readFile(frame).catch(() => null);
          if (bytes) images.push({ data: new Uint8Array(bytes), mimeType: "image/jpeg" });
        }
      }
    }
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
  return images.slice(0, 6);
}

export function createLlmGateway(
  config: LlmConfig = llmConfig(),
  options: LlmGatewayOptions = {},
): LlmGateway {
  if (isHydrogenBaseUrl(config.LLM_BASE_URL)) {
    return createHydrogenGateway(config, options);
  }

  const provider = createOpenAICompatible({
    name: "openai-compatible",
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

      const visualImages =
        input.media && input.media.length > 0 ? await collectVisualImages(input.media) : [];

      // 用流式请求：本地模型非流式时要等整篇生成完才给响应头，
      // 而 HTTP 客户端收不到响应头有固定上限（5 分钟），超过就断开，和“AI 接入”里配的超时无关。
      // 流式请求的响应头立刻到达，等多久只由上面的信号决定。
      const stream = streamText({
        model: provider.chatModel(config.LLM_MODEL),
        instructions: input.instructions,
        ...(visualImages.length > 0
          ? {
              messages: [
                {
                  role: "user" as const,
                  content: [
                    { type: "text" as const, text: input.prompt },
                    ...visualImages.map((img) => ({
                      type: "image" as const,
                      image: img.data,
                      mediaType: img.mimeType,
                    })),
                  ],
                },
              ],
            }
          : { prompt: input.prompt }),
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
      const output = strict ?? lenientParse(input.schema, text).data;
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

/** 测试与离线开发用的假网关：按类型返回预设结果，并记录收到的提示与多模态附件。 */
export class FakeLlmGateway implements LlmGateway {
  model = "fake-model";
  calls = 0;
  prompts: string[] = [];
  mediaCalls: LlmMediaInput[][] = [];
  failNext: LlmErrorCode | null = null;

  constructor(private readonly respond: (prompt: string, input?: StructuredInput<unknown>) => unknown) {}

  async ping() {
    return { ok: true };
  }

  async generateStructured<T>(input: StructuredInput<T>): Promise<LlmResult<T>> {
    this.calls += 1;
    this.prompts.push(input.prompt);
    this.mediaCalls.push(input.media ?? []);
    if (this.failNext) {
      const code = this.failNext;
      this.failNext = null;
      throw new LlmError(code, "模拟失败");
    }
    const output = input.schema.parse(this.respond(input.prompt, input as StructuredInput<unknown>));
    return {
      output,
      usage: { inputTokens: 100, outputTokens: 50 },
      durationMs: 1,
      model: this.model,
      providerRequestId: "fake-hydrogen-request",
      rawText: JSON.stringify(output),
    };
  }
}
