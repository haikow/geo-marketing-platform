// Shlink 自托管短链服务的配置读取、保存与测试连接：
// 生效顺序：页面/命令行保存的值 > 环境变量 > 代码默认值。
// API Key 加密入库，任何接口、日志、审计都不出现明文和密文，页面只显示末 4 位。

import { shlinkConfig } from "@geo-platform/config";
import { appSettingTable, authUser, type Db, type Tx } from "@geo-platform/db";
import { shlinkSettingsInput, shlinkTestInput } from "@geo-platform/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { type Actor, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { decryptSecret, encryptSecret } from "../secrets.ts";
import { parseInput } from "../validate.ts";
import type { ShlinkResolvedConfig, ShlinkTestResult, ShortLinkProvider } from "./shlink.ts";

export const SHLINK_SETTING_KEY = "shlink.config";

const recordSchema = z.object({
  baseUrl: z.string().nullable().optional(),
  apiKey: z.string().optional(),
  publicUrl: z.string().nullable().optional(),
  domain: z.string().optional(),
  timeoutMs: z.number().optional(),
});
type ShlinkRecord = z.output<typeof recordSchema>;

export type ShlinkSettingSource = "settings" | "env";

export interface ShlinkSettingsView {
  baseUrl: string | null;
  publicUrl: string | null;
  domain: string;
  timeoutMs: number;
  sources: {
    baseUrl: ShlinkSettingSource;
    publicUrl: ShlinkSettingSource;
    domain: ShlinkSettingSource;
    timeoutMs: ShlinkSettingSource;
  };
  apiKeyState: "saved" | "env" | "unreadable";
  apiKeyHint: string | null;
  defaults: {
    baseUrl: string | null;
    publicUrl: string | null;
    domain: string;
    timeoutMs: number;
  };
  updatedAt: Date | null;
  updatedByName: string | null;
}

async function readRow(tx: Tx): Promise<{
  record: ShlinkRecord;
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
    .where(eq(appSettingTable.key, SHLINK_SETTING_KEY));
  const parsed = recordSchema.safeParse(row?.value ?? {});
  return {
    record: parsed.success ? parsed.data : {},
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}

function savedApiKey(record: ShlinkRecord): { state: "saved" | "env" | "unreadable"; value: string | null } {
  if (!record.apiKey) return { state: "env", value: null };
  const plain = decryptSecret(record.apiKey);
  return plain === null ? { state: "unreadable", value: null } : { state: "saved", value: plain };
}

/** 当前生效的 Shlink 配置（页面/受控后台保存的值优先于环境变量）。 */
export async function resolveShlinkConfig(tx: Tx): Promise<ShlinkResolvedConfig> {
  const env = shlinkConfig();
  const { record } = await readRow(tx);
  const apiKey = savedApiKey(record);
  return {
    baseUrl: record.baseUrl !== undefined && record.baseUrl !== null ? record.baseUrl : env.SHLINK_BASE_URL,
    apiKey: apiKey.value !== null ? apiKey.value : env.SHLINK_API_KEY,
    publicUrl:
      record.publicUrl !== undefined && record.publicUrl !== null
        ? record.publicUrl
        : env.SHLINK_PUBLIC_URL,
    domain: record.domain !== undefined ? record.domain : env.SHLINK_DOMAIN,
    timeoutMs: record.timeoutMs !== undefined ? record.timeoutMs : env.SHLINK_TIMEOUT_MS,
  };
}

export async function getShlinkSettings(tx: Tx): Promise<ShlinkSettingsView> {
  const env = shlinkConfig();
  const { record, updatedBy, updatedAt } = await readRow(tx);
  const apiKey = savedApiKey(record);
  const [updater] = updatedBy
    ? await tx.select({ name: authUser.name }).from(authUser).where(eq(authUser.id, updatedBy))
    : [];
  return {
    baseUrl: record.baseUrl !== undefined && record.baseUrl !== null ? record.baseUrl : env.SHLINK_BASE_URL,
    publicUrl:
      record.publicUrl !== undefined && record.publicUrl !== null
        ? record.publicUrl
        : env.SHLINK_PUBLIC_URL,
    domain: record.domain !== undefined ? record.domain : env.SHLINK_DOMAIN,
    timeoutMs: record.timeoutMs !== undefined ? record.timeoutMs : env.SHLINK_TIMEOUT_MS,
    sources: {
      baseUrl: record.baseUrl ? "settings" : "env",
      publicUrl: record.publicUrl ? "settings" : "env",
      domain: record.domain !== undefined ? "settings" : "env",
      timeoutMs: record.timeoutMs !== undefined ? "settings" : "env",
    },
    apiKeyState: apiKey.state,
    apiKeyHint: apiKey.value ? apiKey.value.slice(-4) : null,
    defaults: {
      baseUrl: env.SHLINK_BASE_URL,
      publicUrl: env.SHLINK_PUBLIC_URL,
      domain: env.SHLINK_DOMAIN,
      timeoutMs: env.SHLINK_TIMEOUT_MS,
    },
    updatedAt,
    updatedByName: updater?.name ?? null,
  };
}

export async function updateShlinkSettings(
  db: Db,
  actor: Actor,
  raw: unknown,
): Promise<ShlinkSettingsView> {
  requireScope(actor, "admin");
  const input = parseInput(shlinkSettingsInput, raw);
  return db.transaction(async (tx) => {
    const { record } = await readRow(tx);
    const next: ShlinkRecord = { ...record };
    if (input.baseUrl !== undefined) {
      if (input.baseUrl === "") delete next.baseUrl;
      else next.baseUrl = input.baseUrl;
    }
    if (input.publicUrl !== undefined) {
      if (input.publicUrl === "") delete next.publicUrl;
      else next.publicUrl = input.publicUrl;
    }
    if (input.domain !== undefined) {
      if (input.domain === "") delete next.domain;
      else next.domain = input.domain;
    }
    if (input.timeoutMs !== undefined) next.timeoutMs = input.timeoutMs;
    if (input.apiKey !== undefined) {
      if (input.apiKey === "") delete next.apiKey;
      else next.apiKey = encryptSecret(input.apiKey);
    }

    await tx
      .insert(appSettingTable)
      .values({ key: SHLINK_SETTING_KEY, value: next, updatedBy: actor.userId })
      .onConflictDoUpdate({
        target: appSettingTable.key,
        set: { value: next, updatedBy: actor.userId },
      });

    await writeAudit(tx, {
      actor,
      objectType: "setting",
      objectId: SHLINK_SETTING_KEY,
      action: "shlink.settings.update",
      metadata: {
        baseUrlChanged: input.baseUrl !== undefined,
        publicUrlChanged: input.publicUrl !== undefined,
        domainChanged: input.domain !== undefined,
        timeoutMsChanged: input.timeoutMs !== undefined,
        apiKeyAction:
          input.apiKey === undefined ? "unchanged" : input.apiKey === "" ? "cleared" : "updated",
      },
    });
    return getShlinkSettings(tx);
  });
}

export async function testShlinkSettings(
  db: Db,
  provider: ShortLinkProvider,
  actor: Actor,
  raw: unknown,
): Promise<ShlinkTestResult> {
  requireScope(actor, "admin");
  const input = parseInput(shlinkTestInput, raw);
  const effective = await db.transaction((tx) => resolveShlinkConfig(tx));
  const candidate: ShlinkResolvedConfig = {
    baseUrl: input.baseUrl === "" ? null : (input.baseUrl ?? effective.baseUrl),
    apiKey: input.apiKey === "" ? "" : (input.apiKey ?? effective.apiKey),
    publicUrl: input.publicUrl === "" ? null : (input.publicUrl ?? effective.publicUrl),
    domain: input.domain ?? effective.domain,
    timeoutMs: input.timeoutMs ?? effective.timeoutMs,
  };
  return provider.ping(candidate);
}

export async function pingShlink(db: Db, provider: ShortLinkProvider): Promise<ShlinkTestResult> {
  const effective = await db.transaction((tx) => resolveShlinkConfig(tx));
  return provider.ping(effective);
}
