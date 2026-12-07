import { describe, expect, it } from "vitest";
import {
  compareMentionPeriods,
  countHomeTasks,
  publishSuccessRate,
  summarizeMentions,
  toPercent,
} from "./index.ts";

describe("AI 提及率", () => {
  it("PRD 3.6.5 的例子：4 有效、1 未触发、1 失败、2 提及 → 提及率 50%，触发率 80%", () => {
    const summary = summarizeMentions({ valid: 4, notTriggered: 1, failed: 1, notExecuted: 0, mentions: 2 });
    expect(summary).toMatchObject({ plannedSlots: 6, mentionRate: 0.5, triggerRate: 0.8 });
    expect(toPercent(summary.mentionRate)).toBe(50);
    expect(toPercent(summary.triggerRate)).toBe(80);
    expect(toPercent(summary.sampleValidityRate)).toBe(66.7);
  });

  it("零分母返回 null，由展示层显示“无有效样本 / —”，不按 0 处理", () => {
    const summary = summarizeMentions({ valid: 0, notTriggered: 0, failed: 3, notExecuted: 2, mentions: 0 });
    expect(summary).toMatchObject({
      plannedSlots: 5,
      mentionRate: null,
      triggerRate: null,
      sampleValidityRate: 0,
    });
    expect(toPercent(null)).toBeNull();
  });

  it("真实为零时显示 0，与无样本区分", () => {
    expect(
      toPercent(
        summarizeMentions({ valid: 5, notTriggered: 1, failed: 0, notExecuted: 0, mentions: 0 }).mentionRate,
      ),
    ).toBe(0);
  });
});

describe("同口径复测对比", () => {
  const same = { sameConditions: true };

  it("百分点变化 = 本期百分比减基线百分比；单题单次样本标样本不足", () => {
    const result = compareMentionPeriods(
      { questionCount: 1, valid: 1, mentions: 0 },
      { questionCount: 1, valid: 1, mentions: 1 },
      same,
    );
    expect(result).toMatchObject({
      baselineRate: 0,
      recheckRate: 1,
      deltaPp: 100,
      comparable: true,
      insufficientSample: true,
    });
    expect(result.notes).toContain("样本不足，仅供观察");
  });

  it("多题且样本充足时不提示样本不足", () => {
    const result = compareMentionPeriods(
      { questionCount: 5, valid: 5, mentions: 1 },
      { questionCount: 5, valid: 5, mentions: 3 },
      same,
    );
    expect(result).toMatchObject({ deltaPp: 40, comparable: true, insufficientSample: false });
    expect(result.notes).toEqual([]);
  });

  it("差值保留一位小数且不受浮点误差影响", () => {
    const result = compareMentionPeriods(
      { questionCount: 3, valid: 3, mentions: 1 },
      { questionCount: 3, valid: 3, mentions: 2 },
      same,
    );
    expect(result.deltaPp).toBe(33.3);
  });

  it("采样条件改变标不可比，不输出差值", () => {
    const result = compareMentionPeriods(
      { questionCount: 3, valid: 3, mentions: 0 },
      { questionCount: 3, valid: 3, mentions: 3 },
      { sameConditions: false },
    );
    expect(result).toMatchObject({ comparable: false, deltaPp: null });
    expect(result.notes).toContain("采样条件改变，不可比");
  });

  it("任一期无有效回答时不输出差值", () => {
    const result = compareMentionPeriods(
      { questionCount: 3, valid: 0, mentions: 0 },
      { questionCount: 3, valid: 3, mentions: 2 },
      same,
    );
    expect(result).toMatchObject({ baselineRate: null, deltaPp: null, comparable: false });
    expect(result.notes).toContain("无有效样本");
  });
});

describe("发布指标与首页计数", () => {
  it("发布成功率只看成功与最终失败", () => {
    expect(toPercent(publishSuccessRate(19, 1))).toBe(95);
    expect(publishSuccessRate(0, 0)).toBeNull();
  });

  it("按 PRD 4.5 归类任务", () => {
    expect(
      countHomeTasks([
        { status: "pending" },
        { status: "pending_manual" },
        { status: "succeeded" },
        { status: "succeeded", successRevoked: true },
        { status: "failed" },
        { status: "paused" },
        { status: "reconciling" },
        { status: "cancelled" },
        { status: "superseded" },
        { status: "executing" },
      ]),
    ).toEqual({ pendingPublish: 2, published: 1, abnormal: 3 });
  });
});
