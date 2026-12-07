// 员工为自己的 AI 客户端管理 bot 令牌。明文只在创建时返回一次。
import { getCore, parseInput } from "@geo-platform/core";
import { createBotTokenInput } from "@geo-platform/shared";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor }) => getCore().identity.listBotTokens(actor),
});

export const POST = apiRoute({
  handler: async ({ actor, body }) => {
    const input = parseInput(createBotTokenInput, body);
    return getCore().identity.createOwnBotToken(actor, {
      name: input.name,
      scopes: input.scopes,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    });
  },
});
