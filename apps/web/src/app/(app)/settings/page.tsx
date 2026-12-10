// AI 接入：管理员在这里配置模型（本地 Ollama 或中转的 OpenAI 兼容接口），员工在这里管理自己的 bot 令牌。

import { getCore } from "@geo-platform/core";
import { headers } from "next/headers";
import { LlmSettingsForm } from "@/components/app/llm-settings-form";
import { PromotionAdminCard } from "@/components/app/promotion-admin-card";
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
  const isAdmin = actor.scopes.includes("admin");
  // 模型与 App 推广受控配置只有管理范围能看和改；普通员工只看到令牌管理。
  const [tokens, llm, promotionConfig, platforms] = await Promise.all([
    core.identity.listBotTokens(actor),
    isAdmin ? core.settings.getLlm(actor) : null,
    isAdmin ? core.promotion.getConfig().catch(() => null) : null,
    isAdmin ? core.promotion.listPlatforms(true).catch(() => []) : [],
  ]);

  return (
    <div className="flex max-w-4xl flex-col gap-10">
      <div>
        <h1 className="text-xl font-semibold">AI 接入与受控配置</h1>
        <p className="text-sm text-muted-foreground">
          配置 AI 选题与成稿用的模型、App 推广双店基础参数，以及给 AI 客户端签发令牌。
        </p>
      </div>
      {llm && (
        <LlmSettingsForm
          settings={{ ...llm, updatedAt: llm.updatedAt ? formatDateTime(llm.updatedAt) : null }}
        />
      )}
      {isAdmin ? <PromotionAdminCard config={promotionConfig} platforms={platforms} /> : null}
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
