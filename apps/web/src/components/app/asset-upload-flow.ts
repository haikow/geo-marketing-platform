// “上传授权图片 / 已有视频”这一步的几条判断，不依赖页面，单独放一个文件方便测试。
// 交互原型里这一步有三个状态：上传授权素材 → 上传处理中 → 素材许可校验失败。

import {
  ASSET_MAX_BYTES,
  assetMimeTypes,
  isVideoMimeType,
  VIDEO_ASSET_MAX_BYTES,
} from "@geo-platform/shared";

/** 上传这一步停在哪 */
export type UploadStage = "form" | "uploading" | "failed";

/** 填写的内容。只用到文件的类型和大小，测试里不必造出真正的 File。 */
export interface UploadDraft {
  file: { type: string; size: number } | null;
  licenseSource: string;
  longTerm: boolean;
  /** 形如 YYYY-MM-DD；长期授权时可以不填 */
  validUntil: string;
}

/** 检查出来的问题。license 为 true 的是许可没登记好，按原型换成“素材许可校验失败”；其余直接在表单里提示。 */
export interface UploadProblem {
  license: boolean;
  message: string;
}

/**
 * 上传前先查一遍最常见的问题，服务端会重新核对，不依赖这里的检查。
 * 按员工填写的顺序报第一个：没选文件先选文件，不去催后面的。
 * today 是上海时间的今天（YYYY-MM-DD），有效期填在这一天之前的算过期。
 */
export function findUploadProblem(draft: UploadDraft, today: string): UploadProblem | null {
  const file = draft.file;
  if (!file) return { license: false, message: "请选择图片或视频文件" };
  if (!(assetMimeTypes as readonly string[]).includes(file.type)) {
    return { license: false, message: "仅支持 JPG、PNG、WebP 图片或 MP4、WebM、MOV 视频" };
  }
  const isVideo = isVideoMimeType(file.type);
  const maxBytes = isVideo ? VIDEO_ASSET_MAX_BYTES : ASSET_MAX_BYTES;
  if (file.size > maxBytes) {
    return {
      license: false,
      message: `${isVideo ? "视频" : "图片"}不能超过 ${maxBytes / 1024 / 1024} MB`,
    };
  }
  if (!draft.licenseSource.trim()) return { license: false, message: "请填写许可来源" };
  if (!draft.longTerm && !draft.validUntil) {
    return { license: true, message: "请补齐有效期或明确长期授权，已选文件保留。" };
  }
  if (!draft.longTerm && draft.validUntil < today) {
    return {
      license: true,
      message: isVideo ? "视频许可已过期，请更换视频。" : "图片许可已过期，请更换图片。",
    };
  }
  return null;
}

/** 标题跟着状态走。 */
export function uploadTitle(stage: UploadStage): string {
  if (stage === "uploading") return "上传处理中";
  return stage === "failed" ? "素材许可校验失败" : "上传授权图片 / 视频";
}
