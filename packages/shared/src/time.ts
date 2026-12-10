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

// ───── P0 多周期统计与同比环比窗口（PRD 3.2.7、4.5.4）─────

export const overviewPeriodTypes = ["recent", "day", "week", "month", "year", "custom"] as const;
export type OverviewPeriodType = (typeof overviewPeriodTypes)[number];

export interface ComparisonRange {
  /** 可比时给出起止上海自然日（均包含）；不可比时为 null */
  startDay: string | null;
  endDay: string | null;
  start: Date | null;
  end: Date | null;
  comparable: boolean;
  reason: string | null;
}

export interface PeriodBucket {
  /** 日桶为 YYYY-MM-DD，月桶为 YYYY-MM */
  key: string;
  label: string;
  startDay: string;
  endDay: string;
  start: Date;
  end: Date;
  /** 仅包含完整已发生的时间桶；未来时间桶标记 future=true 且不补零 */
  future: boolean;
}

export interface ResolvedPeriodWindow {
  periodType: OverviewPeriodType;
  /** 用户请求或自然周期的完整起止日期（含） */
  startDay: string;
  endDay: string;
  /** 实际已发生（截至今日）的起止日期（含） */
  effectiveStartDay: string;
  effectiveEndDay: string;
  /** 实际已发生区间的 UTC 半开边界 [start, end) */
  start: Date;
  end: Date;
  /** 当前自然周期尚未结束（endDay > today） */
  isIncomplete: boolean;
  /** 实际已包含的天数（用于未结束周期同进度对比） */
  elapsedDays: number;
  totalDays: number;
  granularity: "day" | "month";
  buckets: PeriodBucket[];
  prev: ComparisonRange;
  yoy: ComparisonRange | null;
}

function parseYmdParts(ymd: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function isValidYmd(ymd: string): boolean {
  return parseYmdParts(ymd) !== null;
}

/** 上海自然日区间 [startDay 00:00, endDay+1 00:00) 的 UTC 半开边界；用于任务页等支持未来日期的区间筛选。 */
export function businessDateSpan(startDay: string, endDay: string): { start: Date; end: Date } | null {
  if (!isValidYmd(startDay) || !isValidYmd(endDay) || endDay < startDay) return null;
  const s = businessDayRange(startDay);
  const e = businessDayRange(endDay);
  if (!s || !e) return null;
  return { start: s.start, end: e.end };
}

function mustParseYmd(ymd: string): { year: number; month: number; day: number } {
  const parsed = parseYmdParts(ymd);
  if (!parsed) throw new Error(`非法日期: ${ymd}`);
  return parsed;
}

function mustDayRange(ymd: string): { start: Date; end: Date } {
  const range = businessDayRange(ymd);
  if (!range) throw new Error(`非法自然日窗口: ${ymd}`);
  return range;
}

function formatYmdParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function minYmd(a: string, b: string): string {
  return a.localeCompare(b) <= 0 ? a : b;
}

function maxYmd(a: string, b: string): string {
  return a.localeCompare(b) >= 0 ? a : b;
}

export function addDaysYmd(ymd: string, delta: number): string {
  const p = parseYmdParts(ymd);
  if (!p) throw new Error(`非法日期: ${ymd}`);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + delta));
  return formatYmdParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function diffDaysInclusive(startYmd: string, endYmd: string): number {
  const a = parseYmdParts(startYmd);
  const b = parseYmdParts(endYmd);
  if (!a || !b) return 0;
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.floor((msB - msA) / DAY) + 1;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function isoWeekday(ymd: string): number {
  const p = parseYmdParts(ymd);
  if (!p) throw new Error(`非法日期: ${ymd}`);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return day === 0 ? 7 : day; // 1=Mon .. 7=Sun
}

/** ISO 周号（1..53）与所在 ISO 周年（PRD 4.5.4 同比同 ISO 周）。 */
function isoWeekInfo(ymd: string): { isoYear: number; isoWeek: number; weekday: number } {
  const p = parseYmdParts(ymd);
  if (!p) throw new Error(`非法日期: ${ymd}`);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day));
  const weekday = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  // Move to Thursday in current ISO week
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const dayOfYear = Math.floor((d.getTime() - yearStart.getTime()) / DAY) + 1;
  const isoWeek = Math.ceil(dayOfYear / 7);
  return { isoYear, isoWeek, weekday };
}

function isoWeekMonday(isoYear: number, isoWeek: number): string | null {
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Weekday = jan4.getUTCDay() === 0 ? 7 : jan4.getUTCDay();
  const week1Monday = new Date(jan4.getTime() - (jan4Weekday - 1) * DAY);
  const targetMonday = new Date(week1Monday.getTime() + (isoWeek - 1) * 7 * DAY);
  const ymd = formatYmdParts(
    targetMonday.getUTCFullYear(),
    targetMonday.getUTCMonth() + 1,
    targetMonday.getUTCDate(),
  );
  const check = isoWeekInfo(ymd);
  return check.isoYear === isoYear && check.isoWeek === isoWeek ? ymd : null;
}

function buildComparison(startDay: string, endDay: string): ComparisonRange {
  const startRange = businessDayRange(startDay);
  const endRange = businessDayRange(endDay);
  if (!startRange || !endRange) {
    return {
      startDay: null,
      endDay: null,
      start: null,
      end: null,
      comparable: false,
      reason: "对比窗口无效",
    };
  }
  return {
    startDay,
    endDay,
    start: startRange.start,
    end: endRange.end,
    comparable: true,
    reason: null,
  };
}

function incomparable(reason: string): ComparisonRange {
  return { startDay: null, endDay: null, start: null, end: null, comparable: false, reason };
}

/**
 * 解析 P0 运营总览的统计周期与对比区间（上海自然日，PRD 3.2.7 & 4.5.4）。
 * 默认最近 7 个自然日（含今日）。禁止纯未来周期。
 */
export function resolvePeriodWindow(
  options: {
    period?: OverviewPeriodType;
    day?: string;
    start?: string;
    end?: string;
  },
  now: Date = new Date(),
): ResolvedPeriodWindow | { error: string } {
  const todayDay = businessDayWindow(now).day;
  const periodType: OverviewPeriodType = options.period ?? (options.day ? "day" : "custom");
  const anchorDay = options.day ?? options.end ?? options.start ?? todayDay;
  if (!parseYmdParts(anchorDay)) return { error: "日期格式应为 YYYY-MM-DD" };

  let startDay: string;
  let endDay: string;

  if (periodType === "day") {
    startDay = anchorDay;
    endDay = anchorDay;
  } else if (periodType === "week") {
    const wd = isoWeekday(anchorDay);
    startDay = addDaysYmd(anchorDay, -(wd - 1));
    endDay = addDaysYmd(startDay, 6);
  } else if (periodType === "month") {
    const p = mustParseYmd(anchorDay);
    startDay = formatYmdParts(p.year, p.month, 1);
    endDay = formatYmdParts(p.year, p.month, daysInMonth(p.year, p.month));
  } else if (periodType === "year") {
    const p = mustParseYmd(anchorDay);
    startDay = formatYmdParts(p.year, 1, 1);
    endDay = formatYmdParts(p.year, 12, 31);
  } else if (periodType === "recent") {
    endDay = todayDay;
    startDay = addDaysYmd(todayDay, -6);
  } else {
    // custom: 默认最近 7 个自然日（含今日）；V4.11.6 运营总览自定义日期不允许晚于今天的结束日期
    endDay = options.end ?? todayDay;
    startDay = options.start ?? addDaysYmd(endDay, -6);
    if (!parseYmdParts(startDay) || !parseYmdParts(endDay)) {
      return { error: "请选择完整、有效的开始日期和结束日期" };
    }
    if (endDay < startDay) {
      return { error: "结束日期不能早于开始日期" };
    }
    if (endDay > todayDay) {
      return { error: "运营总览的结束日期不能晚于今天" };
    }
    if (diffDaysInclusive(startDay, endDay) > 366 * 5) {
      return { error: "自定义区间最多查询 5 年范围" };
    }
  }

  if (startDay > todayDay) {
    return { error: "不能选择纯未来周期" };
  }

  const isIncomplete = endDay > todayDay;
  const effectiveStartDay = startDay;
  const effectiveEndDay = isIncomplete ? todayDay : endDay;
  const totalDays = diffDaysInclusive(startDay, endDay);
  const elapsedDays = diffDaysInclusive(effectiveStartDay, effectiveEndDay);

  const startRange = mustDayRange(effectiveStartDay);
  const endRange = mustDayRange(effectiveEndDay);

  // 趋势粒度：单日、周、月及不超过 62 天的自定义区间按日；年及超过 62 天的区间按月
  const granularity: "day" | "month" =
    periodType === "year" || ((periodType === "custom" || periodType === "recent") && totalDays > 62)
      ? "month"
      : "day";

  const buckets: PeriodBucket[] = [];
  if (granularity === "day") {
    for (let cursor = startDay; cursor <= endDay; cursor = addDaysYmd(cursor, 1)) {
      const r = mustDayRange(cursor);
      buckets.push({
        key: cursor,
        label: cursor.slice(5),
        startDay: cursor,
        endDay: cursor,
        start: r.start,
        end: r.end,
        future: cursor > todayDay,
      });
    }
  } else {
    const sp = mustParseYmd(startDay);
    const ep = mustParseYmd(endDay);
    let y = sp.year;
    let m = sp.month;
    while (y < ep.year || (y === ep.year && m <= ep.month)) {
      const mStart = formatYmdParts(y, m, 1);
      const mEnd = formatYmdParts(y, m, daysInMonth(y, m));
      const bStart = maxYmd(mStart, startDay);
      const bEnd = minYmd(mEnd, endDay);
      const future = bStart > todayDay;
      const cappedEnd = minYmd(bEnd, todayDay);
      const rStart = mustDayRange(bStart);
      const rEnd = mustDayRange(future ? bStart : cappedEnd);
      buckets.push({
        key: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`,
        label: `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`,
        startDay: bStart,
        endDay: bEnd,
        start: rStart.start,
        end: rEnd.end,
        future,
      });
      m++;
      if (m > 12) {
        m = 1;
        y++;
      }
    }
  }

  // 环比（prev）与同比（yoy）计算（PRD 4.5.4：未结束周期按同进度比较，无对应日期/闰日/第53周明确不可比）
  let prev: ComparisonRange;
  let yoy: ComparisonRange | null;

  if (periodType === "day") {
    const prevDay = addDaysYmd(effectiveStartDay, -1);
    prev = buildComparison(prevDay, prevDay);
    const p = mustParseYmd(effectiveStartDay);
    const yoyCandidate = formatYmdParts(p.year - 1, p.month, p.day);
    yoy = parseYmdParts(yoyCandidate)
      ? buildComparison(yoyCandidate, yoyCandidate)
      : incomparable("去年无对应闰日");
  } else if (periodType === "week") {
    const prevStart = addDaysYmd(startDay, -7);
    const prevEnd = isIncomplete ? addDaysYmd(prevStart, elapsedDays - 1) : addDaysYmd(prevStart, 6);
    prev = buildComparison(prevStart, prevEnd);
    const info = isoWeekInfo(startDay);
    const yoyStart = isoWeekMonday(info.isoYear - 1, info.isoWeek);
    if (!yoyStart) {
      yoy = incomparable("去年无对应的第 53 ISO 周");
    } else {
      const yoyEnd = isIncomplete ? addDaysYmd(yoyStart, elapsedDays - 1) : addDaysYmd(yoyStart, 6);
      yoy = buildComparison(yoyStart, yoyEnd);
    }
  } else if (periodType === "month") {
    const sp = mustParseYmd(startDay);
    const prevYear = sp.month === 1 ? sp.year - 1 : sp.year;
    const prevMonth = sp.month === 1 ? 12 : sp.month - 1;
    const prevMonthDays = daysInMonth(prevYear, prevMonth);
    const prevStart = formatYmdParts(prevYear, prevMonth, 1);
    if (isIncomplete && elapsedDays > prevMonthDays) {
      prev = incomparable("上月天数少于本月已过天数，同进度不可比");
    } else {
      const prevEnd = formatYmdParts(prevYear, prevMonth, isIncomplete ? elapsedDays : prevMonthDays);
      prev = buildComparison(prevStart, prevEnd);
    }
    const yoyYear = sp.year - 1;
    const yoyMonthDays = daysInMonth(yoyYear, sp.month);
    const yoyStart = formatYmdParts(yoyYear, sp.month, 1);
    if (isIncomplete && elapsedDays > yoyMonthDays) {
      yoy = incomparable("去年同月天数少于本月已过天数，同进度不可比");
    } else {
      const yoyEnd = formatYmdParts(yoyYear, sp.month, isIncomplete ? elapsedDays : yoyMonthDays);
      yoy = buildComparison(yoyStart, yoyEnd);
    }
  } else if (periodType === "year") {
    const sp = mustParseYmd(startDay);
    const prevYear = sp.year - 1;
    const prevStart = formatYmdParts(prevYear, 1, 1);
    const prevYearDays = daysInMonth(prevYear, 2) === 29 ? 366 : 365;
    if (isIncomplete && elapsedDays > prevYearDays) {
      prev = incomparable("上年天数少于本年已过天数，同进度不可比");
    } else {
      const prevEnd = isIncomplete
        ? addDaysYmd(prevStart, elapsedDays - 1)
        : formatYmdParts(prevYear, 12, 31);
      prev = buildComparison(prevStart, prevEnd);
    }
    // 年视图仅展示较上年，不重复同比
    yoy = null;
  } else {
    // recent / custom: 相邻等长历史区间；同比要求起止日期在去年均有有效日历日
    const prevEnd = addDaysYmd(effectiveStartDay, -1);
    const prevStart = addDaysYmd(prevEnd, -(elapsedDays - 1));
    prev = buildComparison(prevStart, prevEnd);
    const sp = mustParseYmd(effectiveStartDay);
    const ep = mustParseYmd(effectiveEndDay);
    const yoyStart = formatYmdParts(sp.year - 1, sp.month, sp.day);
    const yoyEnd = formatYmdParts(ep.year - 1, ep.month, ep.day);
    yoy =
      parseYmdParts(yoyStart) && parseYmdParts(yoyEnd)
        ? buildComparison(yoyStart, yoyEnd)
        : incomparable("去年同期含闰日边界，无法对齐");
  }

  return {
    periodType,
    startDay,
    endDay,
    effectiveStartDay,
    effectiveEndDay,
    start: startRange.start,
    end: endRange.end,
    isIncomplete,
    elapsedDays,
    totalDays,
    granularity,
    buckets,
    prev,
    yoy,
  };
}
