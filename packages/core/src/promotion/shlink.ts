// Shlink 自托管短链服务的 REST API v3 客户端与测试替身（FakeShortLinkProvider）。
// 对接 Shlink 的短链创建、动态设备/渠道重定向规则（redirect-rules）和访问日志同步。

import { createHash } from "node:crypto";
import { DomainError } from "@geo-platform/shared";

export interface ShlinkResolvedConfig {
  baseUrl: string | null;
  apiKey: string;
  publicUrl: string | null;
  domain: string;
  timeoutMs: number;
}

export interface ShlinkTestResult {
  ok: boolean;
  baseUrl: string | null;
  version: string | null;
  durationMs: number;
  message: string;
}

export interface EnsureShortLinkInput {
  slug: string;
  longUrl: string;
  title?: string;
  tags?: string[];
  domain?: string;
}

export interface ShortLinkResult {
  shortCode: string;
  shortUrl: string;
  longUrl: string;
  domain: string | null;
}

export interface ShlinkRedirectCondition {
  type: "device" | "query-param" | "any-value-query-param";
  matchValue: string | null;
  matchKey: string | null;
}

export interface ShlinkRedirectRuleInput {
  longUrl: string;
  conditions: ShlinkRedirectCondition[];
}

export interface SyncRedirectRulesInput {
  shortCode: string;
  domain?: string | null;
  rules: ShlinkRedirectRuleInput[];
}

export interface ListShlinkVisitsInput {
  shortCode: string;
  domain?: string | null;
  startDate?: string;
  endDate?: string;
  page?: number;
  itemsPerPage?: number;
}

export interface ShlinkVisitItem {
  externalVisitId: string;
  date: Date;
  referer: string | null;
  userAgent: string;
  potentialBot: boolean;
  visitedUrl: string | null;
  redirectUrl: string | null;
  geoCountry: string | null;
  geoCity: string | null;
}

export interface ShlinkVisitsPage {
  visits: ShlinkVisitItem[];
  currentPage: number;
  pagesCount: number;
  totalItems: number;
}

export interface ShortLinkProvider {
  ping(config: ShlinkResolvedConfig): Promise<ShlinkTestResult>;
  ensureShortLink(config: ShlinkResolvedConfig, input: EnsureShortLinkInput): Promise<ShortLinkResult>;
  syncRedirectRules(config: ShlinkResolvedConfig, input: SyncRedirectRulesInput): Promise<void>;
  listVisits(config: ShlinkResolvedConfig, input: ListShlinkVisitsInput): Promise<ShlinkVisitsPage>;
}

/** 规范化 Shlink 短链访问前缀。未配置时返回 null，由调用方退回应用自带 /r 路由。 */
export function resolvePublicShortLinkBase(config: ShlinkResolvedConfig): string | null {
  const raw = config.publicUrl ?? config.baseUrl;
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, string | number | undefined>): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

async function fetchJson(
  url: string,
  init: RequestInit & { timeoutMs: number },
): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    if (text.length > 0) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { raw: text };
      }
    }
    return { status: response.status, body };
  } catch (error) {
    const message =
      error instanceof Error && error.name === "AbortError"
        ? "连接 Shlink 超时"
        : `无法连接 Shlink 服务：${error instanceof Error ? error.message : String(error)}`;
    throw new DomainError("SHLINK_UNAVAILABLE", message);
  } finally {
    clearTimeout(timer);
  }
}

function assertConfigured(config: ShlinkResolvedConfig): { baseUrl: string; apiKey: string } {
  if (!config.baseUrl) {
    throw new DomainError("SHLINK_UNAVAILABLE", "尚未配置 Shlink 服务地址（SHLINK_BASE_URL）");
  }
  if (!config.apiKey) {
    throw new DomainError("SHLINK_UNAVAILABLE", "尚未配置 Shlink API Key（SHLINK_API_KEY）");
  }
  return { baseUrl: config.baseUrl, apiKey: config.apiKey };
}

function shlinkErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const obj = body as Record<string, unknown>;
    if (typeof obj.detail === "string" && obj.detail) return obj.detail;
    if (typeof obj.title === "string" && obj.title) return obj.title;
    if (typeof obj.message === "string" && obj.message) return obj.message;
  }
  return fallback;
}

/** 真实的 Shlink REST API v3 客户端。 */
export class HttpShlinkProvider implements ShortLinkProvider {
  async ping(config: ShlinkResolvedConfig): Promise<ShlinkTestResult> {
    const started = Date.now();
    if (!config.baseUrl || !config.apiKey) {
      return {
        ok: false,
        baseUrl: config.baseUrl,
        version: null,
        durationMs: Date.now() - started,
        message: "尚未配置 Shlink 服务地址或 API Key",
      };
    }
    try {
      const health = await fetchJson(buildUrl(config.baseUrl, "/rest/health"), {
        method: "GET",
        timeoutMs: config.timeoutMs,
      });
      const version =
        health.body && typeof health.body === "object" && typeof (health.body as { version?: unknown }).version === "string"
          ? (health.body as { version: string }).version
          : null;
      // 再调用需要鉴权的 short-urls 端点，确认 API Key 本身有效。
      const authCheck = await fetchJson(buildUrl(config.baseUrl, "/rest/v3/short-urls", { itemsPerPage: 1 }), {
        method: "GET",
        headers: { "X-Api-Key": config.apiKey, Accept: "application/json" },
        timeoutMs: config.timeoutMs,
      });
      if (authCheck.status === 401 || authCheck.status === 403) {
        return {
          ok: false,
          baseUrl: config.baseUrl,
          version,
          durationMs: Date.now() - started,
          message: "Shlink 服务连通，但 API Key 无效或权限不足",
        };
      }
      if (authCheck.status >= 400) {
        return {
          ok: false,
          baseUrl: config.baseUrl,
          version,
          durationMs: Date.now() - started,
          message: shlinkErrorMessage(authCheck.body, `Shlink 返回 HTTP ${authCheck.status}`),
        };
      }
      return {
        ok: true,
        baseUrl: config.baseUrl,
        version,
        durationMs: Date.now() - started,
        message: version ? `Shlink ${version} 连接正常` : "Shlink 连接正常",
      };
    } catch (error) {
      return {
        ok: false,
        baseUrl: config.baseUrl,
        version: null,
        durationMs: Date.now() - started,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async ensureShortLink(config: ShlinkResolvedConfig, input: EnsureShortLinkInput): Promise<ShortLinkResult> {
    const { baseUrl, apiKey } = assertConfigured(config);
    const domain = (input.domain ?? config.domain).trim() || undefined;
    const payload = {
      longUrl: input.longUrl,
      customSlug: input.slug,
      ...(domain ? { domain } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
      forwardQuery: true,
      findIfExists: true,
    };
    const res = await fetchJson(buildUrl(baseUrl, "/rest/v3/short-urls"), {
      method: "POST",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      timeoutMs: config.timeoutMs,
    });
    if (res.status >= 400 || !res.body || typeof res.body !== "object") {
      throw new DomainError(
        "SHLINK_UNAVAILABLE",
        shlinkErrorMessage(res.body, `Shlink 创建短链失败（HTTP ${res.status}）`),
      );
    }
    const data = res.body as Record<string, unknown>;
    const shortCode = typeof data.shortCode === "string" ? data.shortCode : input.slug;
    const rawShortUrl = typeof data.shortUrl === "string" ? data.shortUrl : "";
    const publicBase = resolvePublicShortLinkBase(config);
    const shortUrl = publicBase ? `${publicBase}/${shortCode}` : rawShortUrl;
    return {
      shortCode,
      shortUrl,
      longUrl: typeof data.longUrl === "string" ? data.longUrl : input.longUrl,
      domain: typeof data.domain === "string" ? data.domain : (domain ?? null),
    };
  }

  async syncRedirectRules(config: ShlinkResolvedConfig, input: SyncRedirectRulesInput): Promise<void> {
    const { baseUrl, apiKey } = assertConfigured(config);
    const domain = input.domain?.trim() || config.domain.trim() || undefined;
    const res = await fetchJson(
      buildUrl(baseUrl, `/rest/v3/short-urls/${encodeURIComponent(input.shortCode)}/redirect-rules`, { domain }),
      {
        method: "POST",
        headers: {
          "X-Api-Key": apiKey,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ redirectRules: input.rules }),
        timeoutMs: config.timeoutMs,
      },
    );
    if (res.status >= 400) {
      throw new DomainError(
        "SHLINK_UNAVAILABLE",
        shlinkErrorMessage(res.body, `Shlink 更新动态重定向规则失败（HTTP ${res.status}）`),
      );
    }
  }

  async listVisits(config: ShlinkResolvedConfig, input: ListShlinkVisitsInput): Promise<ShlinkVisitsPage> {
    const { baseUrl, apiKey } = assertConfigured(config);
    const domain = input.domain?.trim() || config.domain.trim() || undefined;
    const page = input.page ?? 1;
    const itemsPerPage = input.itemsPerPage ?? 100;
    const res = await fetchJson(
      buildUrl(baseUrl, `/rest/v3/short-urls/${encodeURIComponent(input.shortCode)}/visits`, {
        domain,
        startDate: input.startDate,
        endDate: input.endDate,
        page,
        itemsPerPage,
      }),
      {
        method: "GET",
        headers: { "X-Api-Key": apiKey, Accept: "application/json" },
        timeoutMs: config.timeoutMs,
      },
    );
    if (res.status >= 400 || !res.body || typeof res.body !== "object") {
      throw new DomainError(
        "SHLINK_UNAVAILABLE",
        shlinkErrorMessage(res.body, `Shlink 拉取访问统计失败（HTTP ${res.status}）`),
      );
    }
    const visitsEnvelope = (res.body as { visits?: unknown }).visits as
      | {
          data?: Array<Record<string, unknown>>;
          pagination?: { currentPage?: number; pagesCount?: number; totalItems?: number };
        }
      | undefined;
    const rawData = visitsEnvelope?.data ?? [];
    const seenInTimestamp = new Map<string, number>();
    const visits: ShlinkVisitItem[] = rawData.map((row) => {
      const dateStr = typeof row.date === "string" ? row.date : new Date().toISOString();
      const userAgent = typeof row.userAgent === "string" ? row.userAgent : "";
      const referer = typeof row.referer === "string" && row.referer.trim() ? row.referer.trim() : null;
      const visitedUrl = typeof row.visitedUrl === "string" ? row.visitedUrl : null;
      const redirectUrl = typeof row.redirectUrl === "string" ? row.redirectUrl : null;
      const potentialBot = row.potentialBot === true;
      const loc =
        row.visitLocation && typeof row.visitLocation === "object"
          ? (row.visitLocation as Record<string, unknown>)
          : null;
      const signature = `${input.shortCode}|${dateStr}|${visitedUrl ?? ""}|${userAgent}|${referer ?? ""}`;
      const occ = (seenInTimestamp.get(signature) ?? 0) + 1;
      seenInTimestamp.set(signature, occ);
      const explicitId = typeof row.id === "string" || typeof row.id === "number" ? String(row.id) : null;
      const externalVisitId = explicitId
        ? `shlink:${input.shortCode}:${explicitId}`
        : `shlink:${input.shortCode}:${createHash("sha256").update(`${signature}#${occ}`).digest("hex").slice(0, 32)}`;

      return {
        externalVisitId,
        date: new Date(dateStr),
        referer,
        userAgent,
        potentialBot,
        visitedUrl,
        redirectUrl,
        geoCountry: loc && typeof loc.countryCode === "string" ? loc.countryCode : null,
        geoCity: loc && typeof loc.cityName === "string" ? loc.cityName : null,
      };
    });
    return {
      visits,
      currentPage: visitsEnvelope?.pagination?.currentPage ?? page,
      pagesCount: visitsEnvelope?.pagination?.pagesCount ?? 1,
      totalItems: visitsEnvelope?.pagination?.totalItems ?? visits.length,
    };
  }
}

/** 集成测试使用的内存假 Shlink 服务：记录短链、规则并支持注入模拟访问。 */
export class FakeShortLinkProvider implements ShortLinkProvider {
  readonly links = new Map<string, ShortLinkResult>();
  readonly rules = new Map<string, ShlinkRedirectRuleInput[]>();
  readonly visits = new Map<string, ShlinkVisitItem[]>();
  failNext: string | null = null;

  async ping(config: ShlinkResolvedConfig): Promise<ShlinkTestResult> {
    if (this.failNext) {
      const msg = this.failNext;
      this.failNext = null;
      return { ok: false, baseUrl: config.baseUrl, version: null, durationMs: 1, message: msg };
    }
    return {
      ok: true,
      baseUrl: config.baseUrl ?? "http://fake-shlink.local",
      version: "4.x-fake",
      durationMs: 1,
      message: "Shlink 模拟连接正常",
    };
  }

  async ensureShortLink(config: ShlinkResolvedConfig, input: EnsureShortLinkInput): Promise<ShortLinkResult> {
    if (this.failNext) {
      const msg = this.failNext;
      this.failNext = null;
      throw new DomainError("SHLINK_UNAVAILABLE", msg);
    }
    const existing = this.links.get(input.slug);
    if (existing) return existing;
    const base = resolvePublicShortLinkBase(config) ?? "https://go.example.com";
    const result: ShortLinkResult = {
      shortCode: input.slug,
      shortUrl: `${base}/${input.slug}`,
      longUrl: input.longUrl,
      domain: input.domain ?? (config.domain || null),
    };
    this.links.set(input.slug, result);
    return result;
  }

  async syncRedirectRules(_config: ShlinkResolvedConfig, input: SyncRedirectRulesInput): Promise<void> {
    if (this.failNext) {
      const msg = this.failNext;
      this.failNext = null;
      throw new DomainError("SHLINK_UNAVAILABLE", msg);
    }
    this.rules.set(input.shortCode, input.rules);
  }

  async listVisits(_config: ShlinkResolvedConfig, input: ListShlinkVisitsInput): Promise<ShlinkVisitsPage> {
    if (this.failNext) {
      const msg = this.failNext;
      this.failNext = null;
      throw new DomainError("SHLINK_UNAVAILABLE", msg);
    }
    const all = this.visits.get(input.shortCode) ?? [];
    const filtered = all.filter((v) => {
      if (input.startDate && v.date < new Date(input.startDate)) return false;
      if (input.endDate && v.date > new Date(input.endDate)) return false;
      return true;
    });
    const page = input.page ?? 1;
    const itemsPerPage = input.itemsPerPage ?? 100;
    const start = (page - 1) * itemsPerPage;
    const slice = filtered.slice(start, start + itemsPerPage);
    return {
      visits: slice,
      currentPage: page,
      pagesCount: Math.max(1, Math.ceil(filtered.length / itemsPerPage)),
      totalItems: filtered.length,
    };
  }

  addSimulatedVisit(shortCode: string, visit: ShlinkVisitItem): void {
    const current = this.visits.get(shortCode) ?? [];
    current.push(visit);
    this.visits.set(shortCode, current);
  }
}
