// “上传授权图片 / 已有视频”这一步的判断：上传前查什么、查出来怎么提示、标题跟着状态怎么变。
import { describe, expect, it } from "vitest";
import { findUploadProblem, type UploadDraft, uploadTitle } from "./asset-upload-flow.ts";

const PNG = { type: "image/png", size: 1024 };
const MP4 = { type: "video/mp4", size: 20 * 1024 * 1024 };
const ready: UploadDraft = { file: PNG, licenseSource: "品牌方授权", longTerm: true, validUntil: "" };

describe("上传前先查一遍", () => {
  it("图片与已有视频（MP4/WebM/MOV）格式、大小、许可来源合规时均放行", () => {
    expect(findUploadProblem(ready, "2026-12-07")).toBeNull();
    expect(findUploadProblem({ ...ready, file: MP4 }, "2026-12-07")).toBeNull();
    expect(
      findUploadProblem(
        { ...ready, file: { type: "video/quicktime", size: 12 * 1024 * 1024 } },
        "2026-12-07",
      ),
    ).toBeNull();
    expect(
      findUploadProblem({ ...ready, longTerm: false, validUntil: "2099-12-31" }, "2026-12-07"),
    ).toBeNull();
  });

  it("没选文件、格式不支持、图片或视频超限、没填许可来源：直接在表单里提示，不算许可问题", () => {
    const cases: UploadDraft[] = [
      { ...ready, file: null },
      { ...ready, file: { type: "image/gif", size: 1024 } },
      { ...ready, file: { type: "image/png", size: 9 * 1024 * 1024 } },
      { ...ready, file: { type: "video/mp4", size: 65 * 1024 * 1024 } },
      { ...ready, licenseSource: "   " },
    ];
    const messages = cases.map((draft) => findUploadProblem(draft, "2026-12-07"));
    for (const problem of messages) expect(problem?.license).toBe(false);
    expect(messages.map((problem) => problem?.message)).toEqual([
      "请选择图片或视频文件",
      "仅支持 JPG、PNG、WebP 图片或 MP4、WebM、MOV 视频",
      "图片不能超过 8 MB",
      "视频不能超过 64 MB",
      "请填写许可来源",
    ]);
  });

  it("既没勾长期许可也没填有效期，按原型换成“素材许可校验失败”", () => {
    expect(findUploadProblem({ ...ready, longTerm: false }, "2026-12-07")).toEqual({
      license: true,
      message: "请补齐有效期或明确长期授权，已选文件保留。",
    });
  });

  it("有效期已经过去的也是许可问题；长期授权不带日期不受影响", () => {
    const expired = findUploadProblem({ ...ready, longTerm: false, validUntil: "2020-01-01" }, "2026-12-07");
    expect(expired).toEqual({ license: true, message: "图片许可已过期，请更换图片。" });
    const expiredVideo = findUploadProblem(
      { ...ready, file: MP4, longTerm: false, validUntil: "2020-01-01" },
      "2026-12-07",
    );
    expect(expiredVideo).toEqual({ license: true, message: "视频许可已过期，请更换视频。" });
    expect(
      findUploadProblem({ ...ready, longTerm: false, validUntil: "2026-12-07" }, "2026-12-07"),
    ).toBeNull();
  });

  it("前面的检查先报：没选文件时先让人选文件，不去催许可", () => {
    expect(
      findUploadProblem({ ...ready, file: null, licenseSource: "", longTerm: false }, "2026-12-07"),
    ).toEqual({ license: false, message: "请选择图片或视频文件" });
  });
});

describe("上传这一步的标题", () => {
  it("跟着三个状态走，和原型一致", () => {
    expect(uploadTitle("form")).toBe("上传授权图片 / 视频");
    expect(uploadTitle("uploading")).toBe("上传处理中");
    expect(uploadTitle("failed")).toBe("素材许可校验失败");
  });
});
