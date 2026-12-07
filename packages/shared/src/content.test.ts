import { describe, expect, it } from "vitest";
import type { ContentTaskLike, ContentVersionLike } from "./index.ts";
import { contentDisplayStatuses, deriveContentDisplay } from "./index.ts";

const now = new Date("2026-12-06T10:00:00Z");
const later = new Date("2026-12-07T10:00:00Z");
const manualDraft: ContentVersionLike = { sourceType: "manual", status: "draft" };
const aiPending: ContentVersionLike = { sourceType: "ai", status: "pending_confirmation" };
const aiConfirmed: ContentVersionLike = { sourceType: "ai", status: "confirmed" };
const task = (
  t: Omit<ContentTaskLike, "publishMode" | "scheduledAt"> & Partial<ContentTaskLike>,
): ContentTaskLike => ({
  publishMode: "manual",
  scheduledAt: null,
  ...t,
});

describe("稿件易读状态", () => {
  it("没有在途任务时显示草稿", () => {
    expect(
      deriveContentDisplay({ currentVersion: manualDraft, tasks: [], hasPublishedHistory: false, now }),
    ).toEqual({
      status: "draft",
      hint: null,
      hasPublishedHistory: false,
    });
  });

  it("AI 稿未确认时提示待确认，不可派发", () => {
    expect(
      deriveContentDisplay({ currentVersion: aiPending, tasks: [], hasPublishedHistory: false, now }),
    ).toMatchObject({
      status: "draft",
      hint: "ai_unconfirmed",
    });
  });

  it("人工方式未到点只显示待发布，到点后提示待人工发布", () => {
    const future = deriveContentDisplay({
      currentVersion: aiConfirmed,
      tasks: [task({ status: "pending_manual", scheduledAt: later })],
      hasPublishedHistory: false,
      now,
    });
    const due = deriveContentDisplay({
      currentVersion: aiConfirmed,
      tasks: [task({ status: "pending_manual", scheduledAt: null })],
      hasPublishedHistory: false,
      now,
    });
    expect(future).toMatchObject({ status: "pending_publish", hint: null });
    expect(due).toMatchObject({ status: "pending_publish", hint: "manual_ready" });
  });

  it("API 待执行显示待发布，执行中显示发布中", () => {
    expect(
      deriveContentDisplay({
        currentVersion: manualDraft,
        tasks: [task({ status: "pending", publishMode: "api" })],
        hasPublishedHistory: false,
        now,
      }),
    ).toMatchObject({ status: "pending_publish" });
    expect(
      deriveContentDisplay({
        currentVersion: manualDraft,
        tasks: [task({ status: "executing", publishMode: "api" })],
        hasPublishedHistory: false,
        now,
      }),
    ).toMatchObject({ status: "publishing", hint: null });
  });

  it("结果未知显示待核对发布结果", () => {
    expect(
      deriveContentDisplay({
        currentVersion: manualDraft,
        tasks: [task({ status: "reconciling" })],
        hasPublishedHistory: false,
        now,
      }),
    ).toMatchObject({ status: "publishing", hint: "result_unknown" });
  });

  it("暂停与失败显示发布失败并提示需处理，不混入已取消", () => {
    for (const status of ["paused", "failed"] as const) {
      expect(
        deriveContentDisplay({
          currentVersion: manualDraft,
          tasks: [task({ status })],
          hasPublishedHistory: false,
          now,
        }),
      ).toMatchObject({ status: "failed", hint: "needs_attention" });
    }
    expect(
      deriveContentDisplay({
        currentVersion: manualDraft,
        tasks: [task({ status: "cancelled" })],
        hasPublishedHistory: false,
        now,
      }),
    ).toMatchObject({ status: "cancelled", hint: null });
  });

  it("旧版已发、新版待确认时按当前版本显示，并保留已发历史标记", () => {
    const result = deriveContentDisplay({
      currentVersion: aiPending,
      tasks: [],
      hasPublishedHistory: true,
      now,
    });
    expect(result).toEqual({ status: "draft", hint: "ai_unconfirmed", hasPublishedHistory: true });
  });

  it("当前版本已有成功回执时显示已发布", () => {
    expect(
      deriveContentDisplay({
        currentVersion: aiConfirmed,
        tasks: [task({ status: "succeeded" })],
        hasPublishedHistory: true,
        now,
      }),
    ).toMatchObject({ status: "published", hint: null, hasPublishedHistory: true });
  });

  it("枚举覆盖全部易读状态", () => {
    expect(new Set(contentDisplayStatuses)).toEqual(
      new Set(["draft", "pending_publish", "publishing", "published", "failed", "cancelled"]),
    );
  });
});
