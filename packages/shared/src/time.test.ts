import { describe, expect, it } from "vitest";
import { businessDayRange, businessDayWindow, formatInZone, resolveZonedTime } from "./index.ts";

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
