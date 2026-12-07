// “模型接入”的配置：本地 Ollama 或中转的 OpenAI 兼容接口都可以，由管理员在页面上维护。
// 生效顺序：页面保存的值 > 环境变量 > 代码默认值。API Key 加密入库，任何出口都不返回明文。

import { type LlmConfig, llmConfig } from "@geo-platform/config";
import { appSettingTable, authUser, type Db, type Tx } from "@geo-platform/db";
import { createLlmGateway, LlmError } from "@geo-platform/llm";
import {
  type LlmSettingsInput,
  type LlmTestInput,
  llmSettingsInput,
  llmTestInput,
  type ReasoningEffort,
  reasoningEfforts,
} from "@geo-platform/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { type Actor, requireScope } from "./actor.ts";
import { writeAudit } from "./audit.ts";
import { decryptSecret, encryptSecret } from "./secrets.ts";
import { parseInput } from "./validate.ts";

export const LLM_SETTING_KEY = "llm.config";

/** 入库的形状。apiKey 是 encryptSecret 的输出，不是明文。 */
const recordSchema = z.object({
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  timeoutMs: z.number().optional(),
  reasoningEffort: z.enum(reasoningEfforts).optional(),
});
type LlmRecord = z.output<typeof recordSchema>;

export type SettingSource = "settings" | "env";

export interface LlmSettingsView {
  /** 当前生效的值 */
  baseUrl: string;
  model: string;
  timeoutMs: number;
  reasoningEffort: ReasoningEffort;
  /** 每一项是页面配置的，还是环境变量（含代码默认值）的 */
  sources: {
    baseUrl: SettingSource;
    model: SettingSource;
    timeoutMs: SettingSource;
    reasoningEffort: SettingSource;
  };
  /** saved：页面保存过；env：用环境变量里的；unreadable：保存过但解不开，需要重新填写 */
  apiKeyState: "saved" | "env" | "unreadable";
  /** 已保存密钥的末 4 位，方便确认是哪一把 */
  apiKeyHint: string | null;
  /** 环境变量里的默认值，页面上提示用 */
  defaults: {
    baseUrl: string;
    model: string;
    timeoutMs: number;
    reasoningEffort: ReasoningEffort;
  };
  updatedAt: Date | null;
  updatedByName: string | null;
}

export interface LlmTestResult {
  ok: boolean;
  model: string;
  durationMs: number;
  message: string;
  outputTokens: number | null;
}

async function readRow(tx: Tx): Promise<{
  record: LlmRecord;
  updatedBy: string | null;
  updatedAt: Date | null;
}> {
  const [row] = await tx
    .select({
      value: appSettingTable.value,
      updatedBy: appSettingTable.updatedBy,
      updatedAt: appSettingTable.updatedAt,
    })
    .from(appSettingTable)
    .where(eq(appSettingTable.key, LLM_SETTING_KEY));
  // 值被改坏时按“没有配置”处理，不让一次坏数据拖垮所有生成。
  const parsed = recordSchema.safeParse(row?.value ?? {});
  return {
    record: parsed.success ? parsed.data : {},
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}

/** 已保存的密钥。没保存或解不开时退回环境变量里的。 */
function savedApiKey(record: LlmRecord): { state: "saved" | "env" | "unreadable"; value: string | null } {
  if (!record.apiKey) return { state: "env", value: null };
  const plain = decryptSecret(record.apiKey);
  return plain === null ? { state: "unreadable", value: null } : { state: "saved", value: plain };
}

/** 当前生效的模型配置。事务内外都可以读，调用方按需放进事务。 */
export async function resolveLlmConfig(tx: Tx): Promise<LlmConfig> {
  const env = llmConfig();
  const { record } = await readRow(tx);
  const apiKey = savedApiKey(record);
  return {
    ...env,
    ...(record.baseUrl ? { LLM_BASE_URL: record.baseUrl } : {}),
    ...(record.model ? { LLM_MODEL: record.model } : {}),
    ...(apiKey.value !== null ? { LLM_API_KEY: apiKey.value } : {}),
    ...(record.timeoutMs !== undefined ? { LLM_TIMEOUT_MS: record.timeoutMs } : {}),
    ...(record.reasoningEffort ? { LLM_REASONING_EFFORT: record.reasoningEffort } : {}),
  };
}

export async function getLlmSettings(tx: Tx): Promise<LlmSettingsView> {
  const env = llmConfig();
  const { record, updatedBy, updatedAt } = await readRow(tx);
  const apiKey = savedApiKey(record);
  const [updater] = updatedBy
    ? await tx.select({ name: authUser.name }).from(authUser).where(eq(authUser.id, updatedBy))
    : [];
  return {
    baseUrl: record.baseUrl || env.LLM_BASE_URL,
    model: record.model || env.LLM_MODEL,
    timeoutMs: record.timeoutMs ?? env.LLM_TIMEOUT_MS,
    reasoningEffort: record.reasoningEffort ?? env.LLM_REASONING_EFFORT,
    sources: {
      baseUrl: record.baseUrl ? "settings" : "env",
      model: record.model ? "settings" : "env",
      timeoutMs: record.timeoutMs !== undefined ? "settings" : "env",
      reasoningEffort: record.reasoningEffort ? "settings" : "env",
    },
    apiKeyState: apiKey.state,
    apiKeyHint: apiKey.value ? apiKey.value.slice(-4) : null,
    defaults: {
      baseUrl: env.LLM_BASE_URL,
      model: env.LLM_MODEL,
      timeoutMs: env.LLM_TIMEOUT_MS,
      reasoningEffort: env.LLM_REASONING_EFFORT,
    },
    updatedAt,
    updatedByName: updater?.name ?? null,
  };
}

/** 保存“模型接入”的配置。只传要改的项；API Key 省略表示不变，传空字符串表示清除。 */
export async function updateLlmSettings(db: Db, actor: Actor, raw: unknown): Promise<LlmSettingsView> {
  requireScope(actor, "admin");
  const input: LlmSettingsInput = parseInput(llmSettingsInput, raw);
  const now = new Date();
  return db.transaction(async (tx) => {
    const { record: current } = await readRow(tx);
    const next: LlmRecord = { ...current };
    if (input.baseUrl !== undefined) next.baseUrl = input.baseUrl;
    if (input.model !== undefined) next.model = input.model;
    if (input.timeoutMs !== undefined) next.timeoutMs = input.timeoutMs;
    if (input.reasoningEffort !== undefined) next.reasoningEffort = input.reasoningEffort;
    if (input.apiKey === "") delete next.apiKey;
    else if (input.apiKey !== undefined) next.apiKey = encryptSecret(input.apiKey);

    const row = { value: next, updatedBy: actor.userId, updatedAt: now };
    await tx
      .insert(appSettingTable)
      .values({ key: LLM_SETTING_KEY, ...row })
      .onConflictDoUpdate({ target: appSettingTable.key, set: row });
    // 审计只记改了哪些项。密钥连密文也不记：审计会长期留存，没必要把密文留在里面。
    await writeAudit(tx, {
      actor,
      objectType: "app_setting",
      objectId: LLM_SETTING_KEY,
      action: "setting.set",
      metadata: {
        baseUrl: next.baseUrl ?? null,
        model: next.model ?? null,
        timeoutMs: next.timeoutMs ?? null,
        reasoningEffort: next.reasoningEffort ?? null,
        apiKey: input.apiKey === undefined ? "unchanged" : input.apiKey === "" ? "cleared" : "replaced",
      },
    });
    return getLlmSettings(tx);
  });
}

/** 连通性检查：只向接口要模型列表，不生成内容。 */
export async function pingLlm(db: Db): Promise<{ ok: boolean; detail?: string; model: string }> {
  const config = await db.transaction((tx) => resolveLlmConfig(tx));
  const ping = await createLlmGateway(config).ping();
  return { ...ping, model: config.LLM_MODEL };
}

const testSchema = z.object({ ok: z.boolean(), reply: z.string() });

/** 报错信息里可能带着密钥本身（有些接口会回显），返回给页面或日志之前先抹掉。 */
function redact(text: string, secret: string): string {
  return secret.length >= 12 ? text.split(secret).join("••••") : text;
}

/**
 * 用页面上填的值（还没保存也可以）真的调用一次模型：既验证连得上，也验证它能按要求的 JSON
 * 格式返回——生成选题和成稿都依赖这一点。
 */
export async function testLlmSettings(db: Db, actor: Actor, raw: unknown): Promise<LlmTestResult> {
  requireScope(actor, "admin");
  const input: LlmTestInput = parseInput(llmTestInput, raw);
  const saved = await db.transaction((tx) => resolveLlmConfig(tx));
  // 密钥框留空表示沿用已保存的；勾了“清除”表示改用环境变量里的。
  const apiKey = input.apiKey === undefined ? saved.LLM_API_KEY : input.apiKey || llmConfig().LLM_API_KEY;
  const config: LlmConfig = {
    ...saved,
    ...(input.baseUrl !== undefined ? { LLM_BASE_URL: input.baseUrl } : {}),
    ...(input.model !== undefined ? { LLM_MODEL: input.model } : {}),
    ...(input.timeoutMs !== undefined ? { LLM_TIMEOUT_MS: input.timeoutMs } : {}),
    ...(input.reasoningEffort !== undefined ? { LLM_REASONING_EFFORT: input.reasoningEffort } : {}),
    LLM_API_KEY: apiKey,
  };
  const startedAt = Date.now();
  try {
    const result = await createLlmGateway(config).generateStructured({
      instructions: "You are a connectivity check. Answer in JSON only.",
      prompt: "Set ok to true and put the single word pong in reply.",
      schema: testSchema,
      // 够任何模型答一句话；不够说明模型把输出预算花在了别处（例如思考）。
      maxOutputTokens: 256,
      temperature: 0,
    });
    return {
      ok: true,
      model: config.LLM_MODEL,
      durationMs: result.durationMs,
      outputTokens: result.usage.outputTokens ?? null,
      message: "连接成功，模型按要求的格式返回了结果。",
    };
  } catch (error) {
    const seconds = Math.round(config.LLM_TIMEOUT_MS / 1000);
    let message: string;
    if (error instanceof LlmError) {
      message = {
        LLM_TIMEOUT: `模型在 ${seconds} 秒内没有返回。本地大模型第一次加载要一两分钟，可以调大超时时间再试。`,
        LLM_UNAVAILABLE: `接口没有响应或拒绝了请求：${redact(error.message, apiKey).slice(0, 300)}`,
        LLM_BAD_OUTPUT: "接口通了，但模型没有按要求的 JSON 格式返回结果，这个模型不能用于当前流程。",
      }[error.code];
    } else {
      message = `测试失败：${error instanceof Error ? redact(error.message, apiKey).slice(0, 300) : "未知错误"}`;
    }
    // 接口因为不认识 reasoning_effort 而拒绝时，告诉管理员有个“不指定”可选。
    if (config.LLM_REASONING_EFFORT !== "default" && /reasoning_effort|reasoning effort/i.test(message)) {
      message += " 可以把推理强度改成“不指定”再试一次。";
    }
    return {
      ok: false,
      model: config.LLM_MODEL,
      durationMs: Date.now() - startedAt,
      outputTokens: null,
      message,
    };
  }
}
