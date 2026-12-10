import { describe, expect, it } from "vitest";
import {
  businessDayRange,
  businessDayWindow,
  formatInZone,
  resolvePeriodWindow,
  resolveZonedTime,
} from "./index.ts";

describe("当地时刻解析", () => {
  it("正常时刻唯一对应一个 UTC 时间", () => {
    const result = resolveZonedTime("America/New_York", {
      year: 2026,
      month: 12,
      day: 6,
      hour: 9,
      minute: 0,
    });
    expect(result.kind).toBe("unique");
    expect(result.kind === "unique" && result.utc.toISOString()).toBe("2026-12-06T14:00:00.000Z");
  });

  it("上海没有夏令时，始终唯一", () => {
    const result = resolveZonedTime("Asia/Shanghai", { year: 2026, month: 7, day: 1, hour: 9, minute: 30 });
    expect(result.kind === "unique" && result.utc.toISOString()).toBe("2026-07-01T01:30:00.000Z");
  });

  it("春季拨快时不存在的时刻被识别，须重新选择", () => {
    // 2026-03-08 02:00 跳到 03:00，02:30 不存在
    const result = resolveZonedTime("America/New_York", {
      year: 2026,
      month: 3,
      day: 8,
      hour: 2,
      minute: 30,
    });
    expect(result.kind).toBe("nonexistent");
  });

  it("秋季拨回时重复的时刻给出两个候选，由用户选择", () => {
    // 2026-11-01 01:30 出现两次：EDT(-5? 实为 -4) 与 EST(-5)
    const result = resolveZonedTime("America/New_York", {
      year: 2026,
      month: 11,
      day: 1,
      hour: 1,
      minute: 30,
    });
    expect(result.kind).toBe("ambiguous");
    if (result.kind === "ambiguous") {
      expect(result.earlier.toISOString()).toBe("2026-11-01T05:30:00.000Z");
      expect(result.later.toISOString()).toBe("2026-11-01T06:30:00.000Z");
    }
  });
});

describe("上海自然日窗口", () => {
  it("用半开窗口 [开始, 结束)，跨日边界按上海日期归期", () => {
    // UTC 17:00 = 上海次日 01:00
    const window = businessDayWindow(new Date("2026-12-05T17:00:00Z"));
    expect(window.day).toBe("2026-12-06");
    expect(window.start.toISOString()).toBe("2026-12-05T16:00:00.000Z");
    expect(window.end.toISOString()).toBe("2026-12-06T16:00:00.000Z");
  });

  it("窗口恰好覆盖 24 小时且左闭右开", () => {
    const window = businessDayWindow(new Date("2026-12-06T16:00:00Z"));
    expect(window.day).toBe("2026-12-07");
    expect(window.end.getTime() - window.start.getTime()).toBe(24 * 3_600_000);
  });

  it("在指定时区格式化", () => {
    const instant = new Date("2026-12-06T14:00:00Z");
    expect(formatInZone(instant, "America/New_York", "yyyy-MM-dd HH:mm")).toBe("2026-12-06 09:00");
    expect(formatInZone(instant, "Asia/Shanghai", "yyyy-MM-dd HH:mm")).toBe("2026-12-06 22:00");
  });
});

describe("按日期筛选用的上海自然日范围", () => {
  it("给出该日零点到次日零点的 UTC 半开窗口", () => {
    expect(businessDayRange("2026-12-01")).toEqual({
      start: new Date("2026-11-30T16:00:00.000Z"),
      end: new Date("2026-12-01T16:00:00.000Z"),
    });
  });

  it("格式或取值不合法的日期返回 null", () => {
    expect(businessDayRange("2026-02-30")).toBeNull();
    expect(businessDayRange("2026-1-5")).toBeNull();
    expect(businessDayRange("not-a-date")).toBeNull();
  });
});

describe("多周期统计与环比同比窗口", () => {
  // 2026-12-09 12:00 UTC = 上海时间 2026-12-09 20:00（周三）
  const now = new Date("2026-12-09T12:00:00Z");

  it("默认 custom 最近 7 个自然日（含今日）及等长环比、同比", () => {
    const res = resolvePeriodWindow({}, now);
    expect("error" in res).toBe(false);
    if ("error" in res) return;
    expect(res.periodType).toBe("custom");
    expect(res.startDay).toBe("2026-12-03");
    expect(res.endDay).toBe("2026-12-09");
    expect(res.elapsedDays).toBe(7);
    expect(res.buckets).toHaveLength(7);
    expect(res.prev).toMatchObject({ comparable: true, startDay: "2026-11-26", endDay: "2026-12-02" });
    expect(res.yoy).toMatchObject({ comparable: true, startDay: "2025-12-03", endDay: "2025-12-09" });
  });

  it("未结束的本周与本月按相同已过天数对比，未来日期桶标记 future", () => {
    const week = resolvePeriodWindow({ period: "week" }, now);
    expect("error" in week).toBe(false);
    if (!("error" in week)) {
      expect(week.startDay).toBe("2026-12-07");
      expect(week.endDay).toBe("2026-12-13");
      expect(week.effectiveEndDay).toBe("2026-12-09");
      expect(week.isIncomplete).toBe(true);
      expect(week.elapsedDays).toBe(3);
      expect(week.buckets.filter((b) => b.future)).toHaveLength(4);
      expect(week.prev).toMatchObject({ comparable: true, startDay: "2026-11-30", endDay: "2026-12-02" });
    }

    const month = resolvePeriodWindow({ period: "month" }, now);
    expect("error" in month).toBe(false);
    if (!("error" in month)) {
      expect(month.startDay).toBe("2026-12-01");
      expect(month.endDay).toBe("2026-12-31");
      expect(month.elapsedDays).toBe(9);
      expect(month.prev).toMatchObject({ comparable: true, startDay: "2026-11-01", endDay: "2026-11-09" });
    }
  });

  it("年视图仅展示较上年且按月汇总", () => {
    const year = resolvePeriodWindow({ period: "year" }, now);
    expect("error" in year).toBe(false);
    if (!("error" in year)) {
      expect(year.granularity).toBe("month");
      expect(year.buckets).toHaveLength(12);
      expect(year.yoy).toBeNull();
      expect(year.prev.comparable).toBe(true);
      expect(year.prev.startDay).toBe("2025-01-01");
    }
  });

  it("闰日、短月不可比与纯未来周期均按规则识别", () => {
    const future = resolvePeriodWindow({ period: "day", day: "2026-12-10" }, now);
    expect("error" in future).toBe(true);

    const leap = resolvePeriodWindow({ period: "day", day: "2024-02-29" }, new Date("2024-03-05T12:00:00Z"));
    expect("error" in leap).toBe(false);
    if (!("error" in leap)) {
      expect(leap.yoy?.comparable).toBe(false);
    }

    // V4.11.6：运营总览自定义日期不允许晚于今天的结束日期，非法日历日一并拦截
    const futureEnd = resolvePeriodWindow({ period: "custom", start: "2026-12-03", end: "2026-12-10" }, now);
    expect("error" in futureEnd).toBe(true);

    const badLeap = resolvePeriodWindow({ period: "custom", start: "2026-02-29", end: "2026-03-01" }, now);
    expect("error" in badLeap).toBe(true);

    const recent = resolvePeriodWindow({ period: "recent" }, now);
    expect("error" in recent).toBe(false);
    if (!("error" in recent)) {
      expect(recent.startDay).toBe("2026-12-03");
      expect(recent.endDay).toBe("2026-12-09");
    }
  });
});
