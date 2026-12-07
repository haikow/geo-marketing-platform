// 浏览器端调用后端接口的公共部分：带 Cookie、解析统一错误格式。
// 页面读取数据走服务端组件直接调 core；写操作走这里，经过同一套鉴权与同源校验。

/** 接口返回的是 JSON：core 视图里的 Date 到这里是 ISO 字符串。给 api<T> 标类型时套一层。 */
export type Jsonified<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? Jsonified<U>[]
    : T extends object
      ? { [K in keyof T]: Jsonified<T[K]> }
      : T;

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** 会话失效时回到登录页，登录后回到当前页面。 */
function redirectToLogin(): void {
  const next = window.location.pathname + window.location.search;
  window.location.assign(`/login?next=${encodeURIComponent(next)}`);
}

/** 接口的响应体：正常时是业务数据，出错时是 { error: { code, message, details } }。 */
type ApiPayload = { error?: { code?: string; message?: string; details?: unknown } } | null;

/** 接口报错时按统一格式转成 ApiError；响应不是 JSON 时用一句通用提示。 */
function toApiError(status: number, payload: ApiPayload): ApiError {
  return new ApiError(
    payload?.error?.code ?? "INTERNAL",
    payload?.error?.message ?? "服务暂时不可用，请稍后再试",
    status,
    payload?.error?.details,
  );
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...init,
      headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    });
  } catch {
    throw new ApiError("NETWORK", "网络连接失败，请检查网络后重试", 0);
  }
  const payload = (await response.json().catch(() => null)) as ApiPayload;
  if (response.status === 401) redirectToLogin();
  if (!response.ok) throw toApiError(response.status, payload);
  return payload as T;
}

/**
 * 带上传进度的写请求，用在上传图片这种请求体很大的场合。
 * onProgress 收到 0 到 1 的比例，是已经发出去的字节占比；服务端收到后还要校验一会儿，
 * 这段时间比例停在最后报的数上。
 */
export function apiWithProgress<T>(
  path: string,
  body: unknown,
  onProgress: (fraction: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", path);
    request.responseType = "json";
    request.setRequestHeader("content-type", "application/json");
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onerror = () => reject(new ApiError("NETWORK", "网络连接失败，请检查网络后重试", 0));
    request.onload = () => {
      const payload = request.response as ApiPayload;
      if (request.status === 401) redirectToLogin();
      if (request.status < 200 || request.status >= 300) {
        reject(toApiError(request.status, payload));
        return;
      }
      resolve(payload as T);
    };
    request.send(JSON.stringify(body));
  });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "发生未知错误，请稍后再试";
}

/** 供一次性展示表单里辅助说明使用的小工具。 */
export function errorDetails(error: unknown): Record<string, unknown> | undefined {
  return error instanceof ApiError && typeof error.details === "object" && error.details !== null
    ? (error.details as Record<string, unknown>)
    : undefined;
}
