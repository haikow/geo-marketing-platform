import path from "node:path";
import { z } from "zod";

/**
 * 从当前工作目录向上查找 .env 并加载。只补缺失的变量，不覆盖已有的环境变量。
 * Next.js 只读取应用目录下的 .env，仓库根目录的一份靠这里让所有包共享。
 */
export function loadEnvFile(cwd: string = process.cwd()): string | null {
  let dir = cwd;
  for (;;) {
    const file = path.join(dir, ".env");
    try {
      process.loadEnvFile(file);
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

loadEnvFile();

function parse<T extends z.ZodType>(name: string, schema: T): z.output<T> {
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`环境变量 ${name} 配置有误：${issues}`);
  }
  return result.data;
}

export const databaseConfigSchema = z.object({
  DATABASE_URL: z.string().startsWith("postgres://", "必须以 postgres:// 开头"),
});
export type DatabaseConfig = z.output<typeof databaseConfigSchema>;

/** 私有网段：应用前面通常是内网的 nginx 或网关，它们转发来的客户端地址可以信任。 */
const DEFAULT_TRUSTED_PROXIES = "127.0.0.1/32,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

export const authConfigSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32, "至少 32 个字符"),
  BETTER_AUTH_URL: z.url().default("http://localhost:3000"),
  /**
   * 额外允许带 Cookie 写入的来源，逗号分隔，需带协议和端口（如 http://192.168.1.10:3000）。
   * 默认只认 BETTER_AUTH_URL；用局域网地址或第二个域名访问页面时才需要配置。
   */
  TRUSTED_ORIGINS: z
    .string()
    .default("")
    .superRefine((value, ctx) => {
      for (const entry of value.split(",")) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        let valid = false;
        try {
          valid = ["http:", "https:"].includes(new URL(trimmed).protocol);
        } catch {
          valid = false;
        }
        if (!valid) ctx.addIssue({ code: "custom", message: `不是合法的来源：${trimmed}` });
      }
    }),
  /**
   * 可信反向代理的地址或网段，逗号分隔。登录限频按客户端 IP 计数，
   * 取决于是否信任代理传来的 X-Forwarded-For；应用直接暴露公网时应设为空。
   */
  TRUSTED_PROXIES: z.string().default(DEFAULT_TRUSTED_PROXIES),
});
export type AuthConfig = z.output<typeof authConfigSchema>;

export const llmConfigSchema = z.object({
  LLM_BASE_URL: z.url().default("http://127.0.0.1:11434/v1"),
  LLM_API_KEY: z.string().default("ollama"),
  LLM_MODEL: z.string().default("qwen3.8:27b-mlx"),
  /**
   * 一次模型调用的最长等待时间。默认的本地 27B 模型在 24GB 的机器上每秒只出一两个词，
   * 一篇成稿要好几分钟。换成更快的模型后可以在“模型接入”里调小。
   */
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  /** 单次输出长度上限（PRD 5.1） */
  LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(1_024),
  /** 每人每日 AI 请求上限（PRD 5.1） */
  AI_DAILY_LIMIT_PER_OWNER: z.coerce.number().int().min(0).default(20),
  /**
   * 推理强度。none 关闭思考：实测本地模型开启思考后单个请求要几分钟以上，交互式生成默认关闭。
   * default 表示请求里不带这个参数，留给接口自己决定。
   */
  LLM_REASONING_EFFORT: z.enum(["none", "low", "medium", "high", "default"]).default("none"),
});
export type LlmConfig = z.output<typeof llmConfigSchema>;

export const appConfigSchema = z.object({
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
});
export type AppConfig = z.output<typeof appConfigSchema>;

export const viralConfigSchema = z.object({
  /**
   * instaHub 的 pc 目录（里面是 out/ 和 media/），爆款库从这里读取导出的帖子与已下载的视频。
   * 管理员也可以在“爆款库”页保存，页面保存的值优先于这里；两处都没有时不能导入。
   */
  INSTAHUB_DIR: z.string().trim().default(""),
});
export type ViralConfig = z.output<typeof viralConfigSchema>;

export const shlinkConfigSchema = z.object({
  /** Shlink 管理接口根地址，例如 http://127.0.0.1:8080。留空表示仅使用本地智能跳转路由，不连 Shlink。 */
  SHLINK_BASE_URL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z.url().nullable().default(null),
  ),
  /** Shlink API Key（X-Api-Key）。页面保存的值优先于这里。 */
  SHLINK_API_KEY: z.string().default(""),
  /** 公开短链访问前缀，例如 https://go.example.com。不填时优先用 SHLINK_BASE_URL，否则用应用自带 /r 路由。 */
  SHLINK_PUBLIC_URL: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    z.url().nullable().default(null),
  ),
  /** Shlink 多域名部署时指定的域名；不填用 Shlink 默认域名。 */
  SHLINK_DOMAIN: z.string().trim().default(""),
  /** Shlink REST API 请求超时（毫秒）。 */
  SHLINK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
});
export type ShlinkConfig = z.output<typeof shlinkConfigSchema>;

export function databaseConfig(): DatabaseConfig {
  return parse("数据库", databaseConfigSchema);
}

export function authConfig(): AuthConfig {
  return parse("登录会话", authConfigSchema);
}

/** 允许带 Cookie 写入的来源：BETTER_AUTH_URL 的来源加上 TRUSTED_ORIGINS 里的额外来源。 */
export function trustedOrigins(config: AuthConfig = authConfig()): string[] {
  const extra = config.TRUSTED_ORIGINS.split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => new URL(entry).origin);
  return [...new Set([new URL(config.BETTER_AUTH_URL).origin, ...extra])];
}

/** 可信代理列表：去掉空白与空项。 */
export function trustedProxies(config: AuthConfig = authConfig()): string[] {
  return config.TRUSTED_PROXIES.split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function llmConfig(): LlmConfig {
  return parse("模型", llmConfigSchema);
}

export function appConfig(): AppConfig {
  return parse("应用", appConfigSchema);
}

export function viralConfig(): ViralConfig {
  return parse("爆款库", viralConfigSchema);
}

export function shlinkConfig(): ShlinkConfig {
  return parse("Shlink 短链服务", shlinkConfigSchema);
}
