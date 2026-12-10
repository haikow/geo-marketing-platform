import { describe, expect, it } from "vitest";
import type { PublishMode, TaskStatus } from "./index.ts";
import {
  accountInPostUrl,
  aggregatePlanOutcome,
  assertTransition,
  DomainError,
  taskEvents,
  taskStatuses,
  transitionTask,
} from "./index.ts";

const task = (status: TaskStatus, publishMode: PublishMode = "manual") => ({ status, publishMode });
const yes = {
  verifiedReceipt: true,
  confirmedNotPublished: true,
  neverStartedOrConfirmedNotPublished: true,
  retryableFailure: true,
};

describe("派发", () => {
  it("人工方式进入待人工发布，API 方式进入执行中", () => {
    expect(transitionTask(task("pending", "manual"), "dispatch")).toMatchObject({
      ok: true,
      to: "pending_manual",
    });
    expect(transitionTask(task("pending", "api"), "dispatch")).toMatchObject({ ok: true, to: "executing" });
  });

  it("执行前复查未通过转暂停待复核", () => {
    expect(transitionTask(task("pending", "api"), "dispatch", { precheckPassed: false })).toMatchObject({
      ok: true,
      to: "paused",
    });
  });

  it("只有待执行的任务可以派发", () => {
    for (const status of taskStatuses) {
      if (status === "pending") continue;
      expect(transitionTask(task(status), "dispatch").ok).toBe(false);
    }
  });

  it("API 错过执行时窗转暂停，不自动补发", () => {
    expect(transitionTask(task("pending", "api"), "miss_window")).toMatchObject({ ok: true, to: "paused" });
    expect(transitionTask(task("executing", "api"), "miss_window").ok).toBe(false);
  });
});

describe("人工任务", () => {
  it("开始办理后进入待对账", () => {
    expect(transitionTask(task("pending_manual"), "start_manual")).toMatchObject({
      ok: true,
      to: "reconciling",
    });
  });

  it("登记已发必须提供可验证回执", () => {
    expect(transitionTask(task("reconciling"), "reconcile_published").ok).toBe(false);
    expect(
      transitionTask(task("reconciling"), "reconcile_published", { verifiedReceipt: true }),
    ).toMatchObject({ ok: true, to: "succeeded" });
  });

  it("确认未发后回到待人工发布；结果仍未知则保持待对账", () => {
    expect(transitionTask(task("reconciling"), "reconcile_not_published").ok).toBe(false);
    expect(transitionTask(task("reconciling"), "reconcile_not_published", yes)).toMatchObject({
      ok: true,
      to: "pending_manual",
    });
    expect(transitionTask(task("reconciling"), "reconcile_unknown")).toMatchObject({
      ok: true,
      to: "reconciling",
    });
  });
});

describe("API 任务结果", () => {
  it("有可验证真实回执才成功", () => {
    expect(transitionTask(task("executing", "api"), "api_succeeded").ok).toBe(false);
    expect(transitionTask(task("executing", "api"), "api_succeeded", yes)).toMatchObject({
      ok: true,
      to: "succeeded",
    });
  });

  it("明确未发才失败，超时或不确定为待对账", () => {
    expect(transitionTask(task("executing", "api"), "api_failed").ok).toBe(false);
    expect(transitionTask(task("executing", "api"), "api_failed", yes)).toMatchObject({
      ok: true,
      to: "failed",
    });
    expect(transitionTask(task("executing", "api"), "api_unknown")).toMatchObject({
      ok: true,
      to: "reconciling",
    });
  });

  it("API 任务对账确认未发后回到待执行", () => {
    expect(transitionTask(task("reconciling", "api"), "reconcile_not_published", yes)).toMatchObject({
      ok: true,
      to: "pending",
    });
  });

  it("只有明确未发且可重试的失败才能重试", () => {
    expect(transitionTask(task("failed", "api"), "retry").ok).toBe(false);
    expect(transitionTask(task("failed", "api"), "retry", yes)).toMatchObject({ ok: true, to: "pending" });
  });
});

describe("禁止的转换", () => {
  it("结果未知时不能直接重发、取消或替代", () => {
    for (const event of ["dispatch", "cancel", "supersede", "retry", "pause"] as const) {
      expect(transitionTask(task("reconciling", "api"), event, yes).ok, event).toBe(false);
      expect(transitionTask(task("executing", "api"), event, yes).ok, event).toBe(false);
    }
  });

  it("成功、已替代、已取消不重发", () => {
    for (const status of ["succeeded", "superseded", "cancelled"] as const) {
      expect(transitionTask(task(status, "api"), "retry", yes).ok, status).toBe(false);
      expect(transitionTask(task(status, "api"), "dispatch").ok, status).toBe(false);
      expect(transitionTask(task(status, "api"), "supersede", yes).ok, status).toBe(false);
      expect(transitionTask(task(status, "api"), "cancel", yes).ok, status).toBe(false);
    }
  });

  it("暂停的任务必须先确认从未开始或已对账未发，才能恢复、替代或取消", () => {
    for (const event of ["resume", "supersede", "cancel"] as const) {
      expect(transitionTask(task("paused"), event).ok, event).toBe(false);
      expect(transitionTask(task("paused"), event, yes).ok, event).toBe(true);
    }
    expect(transitionTask(task("paused"), "resume", { ...yes, precheckPassed: false }).ok).toBe(false);
  });

  it("已开始执行的任务不能暂停", () => {
    expect(transitionTask(task("executing", "api"), "pause").ok).toBe(false);
    expect(transitionTask(task("pending"), "pause")).toMatchObject({ ok: true, to: "paused" });
  });

  it("误记成功可撤销成功标记转回待对账", () => {
    expect(transitionTask(task("succeeded"), "revoke_success")).toMatchObject({
      ok: true,
      to: "reconciling",
    });
    expect(transitionTask(task("failed"), "revoke_success").ok).toBe(false);
  });
});

describe("穷举", () => {
  const generous = {
    precheckPassed: true,
    verifiedReceipt: true,
    confirmedNotPublished: true,
    neverStartedOrConfirmedNotPublished: true,
    retryableFailure: true,
  };

  it("任何被允许的转换，目标状态都在枚举内", () => {
    for (const status of taskStatuses) {
      for (const mode of ["manual", "api"] as const) {
        for (const event of taskEvents) {
          const result = transitionTask(task(status, mode), event, generous);
          if (result.ok) {
            expect(taskStatuses).toContain(result.to);
            expect(result.from).toBe(status);
          } else {
            expect(result.message.length).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it("证据充分时，每个事件至少在一种状态下成立", () => {
    for (const event of taskEvents) {
      const reachable = taskStatuses.some((status) =>
        ["manual", "api"].some(
          (mode) => transitionTask(task(status, mode as PublishMode), event, generous).ok,
        ),
      );
      expect(reachable, event).toBe(true);
    }
  });

  it("assertTransition 在被拒绝时抛出带错误码的领域错误", () => {
    expect(() => assertTransition(task("reconciling"), "cancel")).toThrowError(DomainError);
    expect(() => assertTransition(task("reconciling"), "cancel")).toThrowError(/先对账/);
    expect(assertTransition(task("pending"), "pause")).toEqual({ from: "pending", to: "paused" });
  });
});

describe("原帖链接里的账号", () => {
  it("带账号名的链接能读出账号；短码链接和平台保留路径没有账号名", () => {
    expect(accountInPostUrl("instagram", "https://www.instagram.com/Aigutta.demo/p/ABC123/")).toBe(
      "aigutta.demo",
    );
    expect(accountInPostUrl("instagram", "https://www.instagram.com/stories/Aigutta.demo/123456789/")).toBe(
      "aigutta.demo",
    );
    expect(accountInPostUrl("facebook", "https://www.facebook.com/aigutta.page/posts/12345")).toBe(
      "aigutta.page",
    );
    expect(accountInPostUrl("x", "https://x.com/Aigutta_US/status/1899999999")).toBe("aigutta_us");
    expect(accountInPostUrl("instagram", "https://www.instagram.com/p/ABC123/?img_index=2")).toBeNull();
    expect(accountInPostUrl("instagram", "https://www.instagram.com/reel/ABC123/")).toBeNull();
    expect(accountInPostUrl("instagram", "https://www.instagram.com/share/p/ABC123/")).toBeNull();
  });

  it("不是该平台的域名、格式不对的链接、不认识的平台都读不出账号", () => {
    expect(accountInPostUrl("instagram", "https://example.com/aigutta.demo/p/ABC/")).toBeNull();
    expect(accountInPostUrl("instagram", "not a url")).toBeNull();
    expect(accountInPostUrl("unknown-platform", "https://example.com/x/")).toBeNull();
  });
});

describe("计划聚合状态", () => {
  it("按 PRD 4.4 的规则聚合", () => {
    expect(aggregatePlanOutcome(["succeeded"])).toBe("success");
    expect(aggregatePlanOutcome(["succeeded", "failed"])).toBe("partial");
    expect(aggregatePlanOutcome(["failed"])).toBe("failed");
    expect(aggregatePlanOutcome(["succeeded", "reconciling"])).toBe("processing");
    expect(aggregatePlanOutcome(["pending"])).toBe("processing");
    expect(aggregatePlanOutcome(["cancelled"])).toBe("cancelled");
    expect(aggregatePlanOutcome([])).toBe("cancelled");
  });

  it("替代任务不重复计入", () => {
    expect(aggregatePlanOutcome(["superseded", "succeeded"])).toBe("success");
    expect(aggregatePlanOutcome(["superseded"])).toBe("cancelled");
  });
});
