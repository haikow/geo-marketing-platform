// “定时”发布的当地时间输入（例：2026/12/18 10:00）按发布账号所在时区解析。
// 夏令时切换时这个时刻可能不存在或出现两次：前者要换时间，后者必须由员工明确选较早还是较晚（PRD 4.6）。

import { ACCOUNT_TIME_ZONE, parseWallTime, resolveZonedTime, type WallTime } from "@geo-platform/shared";

const LOCAL_TIME_PATTERN = /^(\d{4})\/(\d{1,2})\/(\d{1,2})[T ](\d{1,2}):(\d{2})$/;

export interface TimeResolution {
  kind: "empty" | "incomplete" | "invalid" | "past" | "ambiguous" | "unique";
  /** 解析成功时接口要用的日期与时间（YYYY-MM-DD、HH:mm） */
  localDate: string | null;
  localTime: string | null;
  /** 唯一时刻，或出现两次时的两个候选 */
  utc: Date | null;
  earlier: Date | null;
  later: Date | null;
}

const pad = (value: string) => value.padStart(2, "0");

/** 没解析出时刻时的统一返回。 */
function unresolved(kind: TimeResolution["kind"]): TimeResolution {
  return { kind, localDate: null, localTime: null, utc: null, earlier: null, later: null };
}

/**
 * 把输入框里的文字解析成当地时间。还没填完不报错（incomplete），
 * 填完了但不是真实存在的日期或已经过去才提示（invalid / past）。
 */
export function resolveLocalTime(text: string, now: Date = new Date()): TimeResolution {
  const value = text.trim();
  if (!value) return unresolved("empty");
  const match = LOCAL_TIME_PATTERN.exec(value);
  if (!match) return unresolved("incomplete");
  const [, year, month, day, hour, minute] = match;
  const localDate = `${year}-${pad(month ?? "")}-${pad(day ?? "")}`;
  const localTime = `${pad(hour ?? "")}:${minute ?? ""}`;
  return resolveWallTime(localDate, localTime, now);
}

/**
 * 按发布账号所在时区解析一个当地的日期与时间（接口用的 YYYY-MM-DD 与 HH:mm）。
 * 日期不是真实存在的（含夏令时切换造成的“不存在的时刻”）返回 invalid；
 * 已经过去的返回 past；出现两次的返回 ambiguous，由员工明确选较早还是较晚。
 */
export function resolveWallTime(
  localDate: string,
  localTime: string,
  now: Date = new Date(),
): TimeResolution {
  const wall: WallTime | null = parseWallTime(localDate, localTime);
  if (!wall) return unresolved("invalid");

  const resolved = resolveZonedTime(ACCOUNT_TIME_ZONE, wall);
  if (resolved.kind === "nonexistent") return unresolved("invalid");
  // 出现两次的时刻只要较晚的那次还没到就还能选；两次都过了才算过去。
  const end = resolved.kind === "unique" ? resolved.utc : resolved.later;
  if (end.getTime() <= now.getTime()) return { ...unresolved("past"), localDate, localTime };
  if (resolved.kind === "ambiguous") {
    return {
      kind: "ambiguous",
      localDate,
      localTime,
      utc: null,
      earlier: resolved.earlier,
      later: resolved.later,
    };
  }
  return { kind: "unique", localDate, localTime, utc: resolved.utc, earlier: null, later: null };
}

/** 日期时间选择框（datetime-local，例：2026-12-05T09:00）的值拆成接口用的日期与时间。 */
export function splitDateTimeLocal(value: string): { localDate: string; localTime: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  return { localDate: `${year}-${month}-${day}`, localTime: `${hour}:${minute}` };
}

/** 某一时刻在指定时区的日期时间选择框取值，用作表单的默认值。 */
export function toDateTimeLocal(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** UTC 时刻的时分（例：15:00），用在“America/New_York · 15:00 UTC”这样的提示里。 */
export function formatUtcTime(instant: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

/** 某一时刻在该时区的偏移写法（例：GMT-4），让员工看清两次出现的时间各对应哪个偏移。 */
export function formatZoneOffset(instant: Date, timeZone = ACCOUNT_TIME_ZONE): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(instant)
    .find((item) => item.type === "timeZoneName");
  return part?.value ?? timeZone;
}
