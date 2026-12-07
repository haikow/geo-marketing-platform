// MCP 入口（Streamable HTTP，无状态：每个请求独立处理，不保存会话）。
// 鉴权支持 bot 令牌（Authorization: Bearer geobot_…），也支持浏览器登录会话。
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticate, sameOriginGuard } from "@/lib/server/http";
import { createMcpServer } from "@/lib/server/mcp";

async function handle(request: Request): Promise<Response> {
  const auth = await authenticate(request, "mcp");
  if ("response" in auth) return auth.response;

  const guard = sameOriginGuard(request);
  if (guard) return guard;

  const server: McpServer = createMcpServer(auth.actor);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export const POST = handle;
// 无状态下不提供 SSE 通道与会话删除，传输层会对这两个方法回应 405。
export const GET = handle;
export const DELETE = handle;
