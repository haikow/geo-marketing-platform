import { TZDate, tzOffset } from "@date-fns/tz";
import { format } from "date-fns";

/** 报表与配额按上海时间的自然日统计，使用半开窗口 [开始, 结束)。 */
export const BUSINESS_TIME_ZONE = "Asia/Shanghai";
/** 首发账号所在市场的当地时间。 */
export const ACCOUNT_TIME_ZONE = "America/New_York";

export type ZonedResolution =
  | { kind: "unique"; utc: Date }
  | { kind: "ambiguous"; earlier: Date; later: Date }
  | { kind: "nonexistent" };

export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** 该时区在某一时刻的 UTC 偏移（毫秒，东八区为正）。 */
function offsetMs(timeZone: string, instant: number): number {
  return tzOffset(timeZone, new Date(instant)) * 60_000;
}

/**
 * 把不带时区的当地时刻解析成 UTC。夏令时切换时该时刻可能不存在或出现两次，
 * 这两种情况必须让用户重新选择，不能由系统静默决定。
 */
export function resolveZonedTime(timeZone: string, wall: WallTime): ZonedResolution {
  const wallKeys = ["year", "month", "day", "hour", "minute"] as const;
  const wallValues = wallKeys.map((key) => wall[key]);
  const naiveUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  if (wallValues.some((value) => !Number.isInteger(value)) || Number.isNaN(naiveUtc)) {
    return { kind: "nonexistent" };
  }

  // 取前后一天内的候选偏移，足以覆盖任何长度小于 24 小时的偏移变化。
  const candidates = new Set([offsetMs(timeZone, naiveUtc - DAY), offsetMs(timeZone, naiveUtc + DAY)]);

  // 当地时刻 = UTC + 偏移，因此 UTC = 当地时刻 - 偏移；再回验该时刻的当地墙钟确实等于输入。
  const instants = [...candidates]
    .map((offset) => naiveUtc - offset)
    .filter((instant) => {
      const local = new TZDate(instant, timeZone);
      return (
        local.getFullYear() === wall.year &&
        local.getMonth() === wall.month - 1 &&
        local.getDate() === wall.day &&
        local.getHours() === wall.hour &&
        local.getMinutes() === wall.minute
      );
    })
    .sort((a, b) => a - b);

  const first = instants[0];
  if (first === undefined) return { kind: "nonexistent" };
  const second = instants[1];
  if (second === undefined) return { kind: "unique", utc: new Date(first) };
  return { kind: "ambiguous", earlier: new Date(first), later: new Date(second) };
}

/** 把 “YYYY-MM-DD” 和 “HH:mm” 解析成不带时区的当地时刻；格式或取值不合法时返回 null。 */
export function parseWallTime(localDate: string, localTime: string): WallTime | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  const time = /^(\d{2}):(\d{2})$/.exec(localTime);
  if (!date || !time) return null;
  const wall: WallTime = {
    year: Number(date[1]),
    month: Number(date[2]),
    day: Number(date[3]),
    hour: Number(time[1]),
    minute: Number(time[2]),
  };
  const { year, month, day, hour, minute } = wall;
  if (
    year < 1000 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    !Number.isInteger(year + month + day + hour + minute)
  ) {
    return null;
  }
  return wall;
}

export interface BusinessDayWindow {
  /** 该时区的日期 YYYY-MM-DD */
  day: string;
  start: Date;
  end: Date;
}

/** 某一时刻所属的自然日（按指定时区），以及它对应的 UTC 半开窗口。 */
export function businessDayWindow(now: Date, timeZone = BUSINESS_TIME_ZONE): BusinessDayWindow {
  const local = new TZDate(now.getTime(), timeZone);
  const day = format(local, "yyyy-MM-dd");
  const start = new TZDate(local.getFullYear(), local.getMonth(), local.getDate(), timeZone).getTime();
  // 次日零点：墙钟前进 24 小时，再按两天零点之间的偏移差修正。
  const end = start + DAY + offsetMs(timeZone, start) - offsetMs(timeZone, start + DAY);
  return { day, start: new Date(start), end: new Date(end) };
}

/**
 * “YYYY-MM-DD” 对应的自然日，换成 UTC 半开窗口 [当天零点, 次日零点)。
 * 列表按日期筛选用；日期格式或取值不合法时返回 null，不抛异常。
 */
export function businessDayRange(
  localDate: string,
  timeZone = BUSINESS_TIME_ZONE,
): { start: Date; end: Date } | null {
  const wall = parseWallTime(localDate, "00:00");
  if (!wall) return null;
  const start = resolveZonedTime(timeZone, wall);
  if (start.kind !== "unique") return null;
  // 零点整属于当天，它的窗口终点就是次日零点。
  return { start: start.utc, end: businessDayWindow(start.utc, timeZone).end };
}

/** 在指定时区格式化展示。 */
export function formatInZone(date: Date, timeZone: string, pattern: string): string {
  return format(new TZDate(date.getTime(), timeZone), pattern);
}

export const MS_PER_HOUR = HOUR;
