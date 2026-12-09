// 智能推广链接的设备识别、机器人过滤、来源识别与安全目标白名单校验（PRD 3.5.5.1 & 3.5.5.2）。

import { DEFAULT_ALLOWED_STORE_HOSTS, DomainError } from "@geo-platform/shared";

export type DeviceOs = "ios" | "android" | "other" | "unknown";

const BOT_PATTERNS: readonly RegExp[] = [
  /facebookexternalhit/i,
  /facebot/i,
  /twitterbot/i,
  /linkedinbot/i,
  /slackbot/i,
  /discordbot/i,
  /whatsapp/i,
  /telegrambot/i,
  /googlebot/i,
  /bingbot/i,
  /applebot/i,
  /yandexbot/i,
  /baiduspider/i,
  /bytespider/i,
  /headlesschrome/i,
  /curl\//i,
  /python-requests/i,
  /wget\//i,
  /bot\b/i,
  /crawler/i,
  /spider/i,
];

/** 判断是否为社媒预览机器人或已知爬虫（PRD 3.5.5.2：过滤计数但不阻断合法预览与跳转）。 */
export function detectBotReason(userAgent: string | null | undefined, potentialBot = false): string | null {
  if (potentialBot) return "Shlink 识别为潜在机器人或预览请求";
  const ua = userAgent?.trim() ?? "";
  if (!ua) return null;
  for (const pattern of BOT_PATTERNS) {
    if (pattern.test(ua)) return "已识别的预览机器人或爬虫";
  }
  return null;
}

/** 识别点击时的设备 OS：iOS、Android、其他桌面设备或未知。OS 与实际目标商店分开记录。 */
export function detectOsFromUserAgent(userAgent: string | null | undefined): DeviceOs {
  const ua = userAgent?.trim() ?? "";
  if (!ua) return "unknown";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod|\biOS\b/i.test(ua)) return "ios";
  if (/Windows|Macintosh|Mac OS X|Linux|X11|CrOS/i.test(ua)) return "other";
  return "unknown";
}

/** 提取 Referer 域名作辅助观察，不替代有效 src 渠道标记（PRD 3.5.5.1 #4）。 */
export function extractRefererHost(referer: string | null | undefined): string | null {
  const raw = referer?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.hostname ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** 校验双店目标链接：必须为 HTTPS 且域名在受控白名单内，防止任意开放重定向（PRD 3.5.5.1 #7）。 */
export function assertSafeStoreUrl(url: string, allowedHosts: readonly string[], label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DomainError("VALIDATION", `${label}不是有效的网址`);
  }
  if (parsed.protocol !== "https:") {
    throw new DomainError("VALIDATION", `${label}必须使用 HTTPS 协议`);
  }
  const host = parsed.hostname.toLowerCase();
  const whitelist = new Set(
    (allowedHosts.length > 0 ? allowedHosts : DEFAULT_ALLOWED_STORE_HOSTS).map((h) => h.toLowerCase()),
  );
  if (!whitelist.has(host)) {
    throw new DomainError("VALIDATION", `${label}域名 ${host} 不在受控允许的商店域名白名单内`);
  }
  return parsed.toString();
}

/** 判断目标商店 URL 是否可安全跳转。运行期遇到非法目标时绝不跳转，改回受控兜底页。 */
export function isSafeStoreUrl(url: string | null | undefined, allowedHosts: readonly string[]): url is string {
  if (!url) return false;
  try {
    assertSafeStoreUrl(url, allowedHosts, "商店目标地址");
    return true;
  } catch {
    return false;
  }
}

export interface DerivedPlatformLink {
  platformId: string;
  displayName: string;
  sourceCode: string;
  derivedUrl: string;
  hasChannelTarget: boolean;
  channelTargetVerified: boolean;
}

/** 为全部已启用平台派生带 ?src=<sourceCode> 的专属地址（PRD 3.5.5.1 #3）。 */
export function buildDerivedPlatformLinks(
  masterUrl: string,
  platforms: readonly { id: string; displayName: string; sourceCode: string }[],
  channelTargets: readonly { sourceCode: string; verified: boolean }[],
  publishInstanceCode?: string,
): DerivedPlatformLink[] {
  const targetBySource = new Map(channelTargets.map((t) => [t.sourceCode, t]));
  return platforms.map((p) => {
    const url = new URL(masterUrl);
    url.searchParams.set("src", p.sourceCode);
    if (publishInstanceCode) url.searchParams.set("pub", publishInstanceCode);
    const target = targetBySource.get(p.sourceCode);
    return {
      platformId: p.id,
      displayName: p.displayName,
      sourceCode: p.sourceCode,
      derivedUrl: url.toString(),
      hasChannelTarget: Boolean(target),
      channelTargetVerified: target?.verified ?? false,
    };
  });
}
