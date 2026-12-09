// AI 接入：管理员在这里配置模型（本地 Ollama 或中转的 OpenAI 兼容接口）和 Shlink 短链服务，员工在这里管理自己的 bot 令牌。

import { getCore } from "@geo-platform/core";
import { headers } from "next/headers";
import { LlmSettingsForm } from "@/components/app/llm-settings-form";
import { ShlinkSettingsForm } from "@/components/app/shlink-settings-form";
import { TokenManager } from "@/components/app/token-manager";
import { formatDate, formatDateTime } from "@/lib/format";
import { requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "AI 接入" };

export default async function SettingsPage() {
  const actor = await requirePageActor("/settings");
  const core = getCore();
  const headerStore = await headers();
  const host = headerStore.get("x-forwarded-host") ?? headerStore.get("host") ?? "localhost";
  const protocol = headerStore.get("x-forwarded-proto") ?? "http";
  // 模型配置和 Shlink 配置只有管理范围能看和改；普通员工只看到令牌管理。
  const [tokens, llm, shlink] = await Promise.all([
    core.identity.listBotTokens(actor),
    actor.scopes.includes("admin") ? core.settings.getLlm(actor) : null,
    actor.scopes.includes("admin") ? core.settings.getShlink(actor) : null,
  ]);

  return (
    <div className="flex max-w-4xl flex-col gap-10">
      <div>
        <h1 className="text-xl font-semibold">AI 接入</h1>
        <p className="text-sm text-muted-foreground">
          配置 AI 选题与成稿用的模型，以及给 AI 客户端签发令牌。
        </p>
      </div>
      {llm && (
        <LlmSettingsForm
          settings={{ ...llm, updatedAt: llm.updatedAt ? formatDateTime(llm.updatedAt) : null }}
        />
      )}
      {shlink && (
        <ShlinkSettingsForm
          settings={{ ...shlink, updatedAt: shlink.updatedAt ? formatDateTime(shlink.updatedAt) : null }}
        />
      )}
      <TokenManager
        tokens={tokens.map((token) => ({
          id: token.id,
          name: token.name,
          prefix: token.prefix,
          scopes: token.scopes,
          createdAt: formatDate(token.createdAt),
          lastUsedAt: token.lastUsedAt ? formatDateTime(token.lastUsedAt) : null,
          expiresAt: token.expiresAt ? formatDate(token.expiresAt) : null,
          expired: token.expiresAt !== null && token.expiresAt.getTime() <= Date.now(),
          revokedAt: token.revokedAt ? formatDate(token.revokedAt) : null,
        }))}
        // 能授予的范围不超过本人拥有的；默认不给"确认发布"。
        grantableScopes={actor.scopes}
        origin={`${protocol}://${host}`}
      />
    </div>
  );
}
