// 领域错误：所有入口（页面、HTTP API、MCP、后台任务）共用同一套错误码，
// 入口层只负责把错误码映射成各自的呈现（HTTP 状态码、MCP isError 等）。
export const ERROR_CODES = [
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VALIDATION",
  "CONFLICT",
  "INVALID_TRANSITION",
  "QUOTA_EXCEEDED",
  "RATE_LIMITED",
  "LLM_UNAVAILABLE",
  "LLM_BAD_OUTPUT",
  "SHLINK_UNAVAILABLE",
  "API_NOT_ADMITTED",
  "ACCOUNT_NOT_ELIGIBLE",
  "LICENSE_INVALID",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const HTTP_STATUS_BY_CODE: Record<ErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  QUOTA_EXCEEDED: 429,
  RATE_LIMITED: 429,
  LLM_UNAVAILABLE: 502,
  LLM_BAD_OUTPUT: 502,
  SHLINK_UNAVAILABLE: 502,
  API_NOT_ADMITTED: 409,
  ACCOUNT_NOT_ELIGIBLE: 403,
  LICENSE_INVALID: 409,
  INTERNAL: 500,
};

// 标记放在全局符号注册表里：即使打包工具把 shared 复制成了两份（两份里的类互不相认），
// isDomainError 仍然认得出。入口层判断错误一律用它，不要用 instanceof。
export const DOMAIN_ERROR_BRAND = Symbol.for("geo-platform/DomainError");

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly [DOMAIN_ERROR_BRAND] = true;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return typeof error === "object" && error !== null && DOMAIN_ERROR_BRAND in error;
}
