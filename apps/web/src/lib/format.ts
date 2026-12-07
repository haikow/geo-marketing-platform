// 时间展示。业务按上海时间看，发布时间同时给出账号所在地（纽约）的时间。
import { ACCOUNT_TIME_ZONE } from "@geo-platform/shared";

const BUSINESS_TIME_ZONE = "Asia/Shanghai";

function format(value: Date, timeZone: string, withTime: boolean): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
  }).format(value);
}

export function formatDateTime(
  value: Date | string | null | undefined,
  timeZone = BUSINESS_TIME_ZONE,
): string {
  if (!value) return "—";
  return format(typeof value === "string" ? new Date(value) : value, timeZone, true);
}

/** 列表“时间（上海）”一栏，带秒、月日不补零（例：2026/12/1 23:00:00），与交互原型一致。 */
export function formatStamp(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** 发布账号所在地的时刻（例：2030/06/01 09:00），用于展示计划时间。 */
export function formatAccountTime(value: Date | string | null | undefined): string {
  return formatDateTime(value, ACCOUNT_TIME_ZONE);
}

export function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "—";
  return format(typeof value === "string" ? new Date(value) : value, BUSINESS_TIME_ZONE, false);
}
