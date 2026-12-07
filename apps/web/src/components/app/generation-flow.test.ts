// “AI 创建”弹窗的几条判断：打开时停在哪一步，生成进度什么时候可以接管弹窗。
import { describe, expect, it } from "vitest";
import {
  cancelGoesTo,
  failedOf,
  followsJobs,
  inProgress,
  stageOfResult,
  stageOnOpen,
} from "./generation-flow.ts";

const empty = { draftJob: null, ideaJob: null, topicJob: null };

describe("手动打开弹窗时停在哪一步", () => {
  it("没有未完成的任务就是空白表单", () => {
    expect(stageOnOpen(empty)).toBe("form");
  });

  it("成稿在生成就接着看进度，排队的也算", () => {
    expect(stageOnOpen({ ...empty, draftJob: { status: "running" } })).toBe("generating");
    expect(stageOnOpen({ ...empty, draftJob: { status: "queued" } })).toBe("generating");
  });

  it("推荐完成、还有没选的选题就接着挑", () => {
    expect(stageOnOpen({ ...empty, topicJob: { status: "succeeded" } })).toBe("candidates");
  });

  it("有失败的任务先让人处理失败，三种任务都算", () => {
    for (const type of ["draftJob", "ideaJob", "topicJob"] as const) {
      expect(stageOnOpen({ ...empty, [type]: { status: "failed" } }), type).toBe("failed");
    }
  });

  it("已经成功的成稿不再挡着，回到表单", () => {
    expect(stageOnOpen({ ...empty, draftJob: { status: "succeeded" } })).toBe("form");
  });
});

describe("inProgress", () => {
  it("排队和生成中算进行中，成功、失败和没有任务都不算", () => {
    expect(inProgress({ status: "queued" })).toBe(true);
    expect(inProgress({ status: "running" })).toBe(true);
    expect(inProgress({ status: "succeeded" })).toBe(false);
    expect(inProgress({ status: "failed" })).toBe(false);
    expect(inProgress(null)).toBe(false);
  });
});

describe("哪一笔算没处理的失败", () => {
  it("三种任务里排在最前的那一个失败的；都没有失败就是 null", () => {
    const failed = { status: "failed" };
    expect(failedOf({ ...empty, ideaJob: failed, topicJob: failed })).toBe(failed);
    expect(
      failedOf({ ...empty, draftJob: { status: "succeeded" }, topicJob: { status: "running" } }),
    ).toBeNull();
    expect(failedOf(empty)).toBeNull();
  });
});

describe("生成进度要不要接管“AI 创建”弹窗", () => {
  it("员工手动点开的弹窗由进度接管；已经关掉的弹窗不接管，只弹提示", () => {
    expect(followsJobs(true, "manual")).toBe(true);
    expect(followsJobs(false, "manual")).toBe(false);
  });

  it("带着监测证据进来的弹窗停在表单：当天的任务不能接管，否则带入的证据会被挤掉", () => {
    expect(followsJobs(true, "citation")).toBe(false);
  });
});

describe("提示条上点按钮来看某一笔的结果", () => {
  it("失败的看“生成失败”，推荐完成的挑选题", () => {
    expect(stageOfResult({ type: "draft", status: "failed" })).toBe("failed");
    expect(stageOfResult({ type: "idea_draft", status: "failed" })).toBe("failed");
    expect(stageOfResult({ type: "topic", status: "failed" })).toBe("failed");
    expect(stageOfResult({ type: "topic", status: "succeeded" })).toBe("candidates");
  });

  it("成稿不在弹窗里看（按钮直接进编辑页），还在生成的还没有结果可看", () => {
    expect(stageOfResult({ type: "draft", status: "succeeded" })).toBeNull();
    expect(stageOfResult({ type: "idea_draft", status: "succeeded" })).toBeNull();
    expect(stageOfResult({ type: "topic", status: "running" })).toBeNull();
  });
});

describe("点“取消”之后弹窗去哪", () => {
  it("带着证据进来的，看完任务的结果回到证据表单，证据和填到一半的内容都还在", () => {
    expect(cancelGoesTo("citation", "failed")).toBe("form");
    expect(cancelGoesTo("citation", "candidates")).toBe("form");
  });

  it("证据表单自己关掉就是关掉；手动打开的弹窗从哪一步取消都是关掉", () => {
    expect(cancelGoesTo("citation", "form")).toBe("close");
    for (const stage of ["form", "candidates", "generating", "failed"] as const) {
      expect(cancelGoesTo("manual", stage), stage).toBe("close");
    }
  });
});
