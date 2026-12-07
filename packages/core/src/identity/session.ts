// 从请求头解析操作者：浏览器会话、Bearer 会话令牌，或 bot 令牌。
import { type ActorVia, getDb } from "@geo-platform/db";
import { type Actor, sessionActor } from "../actor.ts";
import { getAuth } from "./auth.ts";
import { authenticateBotToken, BOT_TOKEN_PREFIX } from "./tokens.ts";

function bearerToken(headers: Headers): string | null {
  const header = headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

/**
 * 入口层统一用它取操作者：拿不到就返回 null（由入口层回应 401）。
 * 权限判断不在这里做，各业务函数按需调用 requireScope。
 */
export async function resolveActor(headers: Headers, via: ActorVia = "web"): Promise<Actor | null> {
  const token = bearerToken(headers);
  if (token?.startsWith(BOT_TOKEN_PREFIX)) {
    return authenticateBotToken(getDb(), token, via === "mcp" ? "mcp" : "api");
  }

  const session = await getAuth().api.getSession({ headers });
  if (!session || session.user.banned) return null;
  return sessionActor(session.user, via);
}
