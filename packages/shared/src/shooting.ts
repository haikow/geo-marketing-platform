// 剪同款拍摄单（Shooting Order）与单镜头切片素材库（Asset Clips）契约。
// 合规铁律：外部爆款视频只提供镜头起止节奏、画面参考与循环对照预览；
// 真正绑定到拍摄单并参与合成/导出剪映草稿的每个镜头，必须全部来自 asset 表中已获授权的我方实拍切片或产品素材。

import { z } from "zod";

const uuid = z.uuid();

export const shootingOrderStatuses = ["draft", "shooting", "ready", "synthesized"] as const;
export type ShootingOrderStatus = (typeof shootingOrderStatuses)[number];
export const SHOOTING_ORDER_STATUS_LABELS: Record<ShootingOrderStatus, string> = {
  draft: "待补拍",
  shooting: "补拍中",
  ready: "镜头已齐",
  synthesized: "已出双版成片",
};

export const shootingShotRoles = ["hook", "pain_point", "product_demo", "proof", "cta"] as const;
export type ShootingShotRole = (typeof shootingShotRoles)[number];
export const SHOOTING_SHOT_ROLE_LABELS: Record<ShootingShotRole, string> = {
  hook: "前3秒钩子",
  pain_point: "痛点反差",
  product_demo: "产品展示",
  proof: "效果实证",
  cta: "行动引导",
};

/** 从一条爆款帖子（或空白立项）一键拆出带秒级机位、道具清单与相似切片推荐的拍摄单（带 requestId 幂等）。 */
export const createShootingOrderInput = z.object({
  requestId: uuid,
  viralPostId: uuid.optional(),
  title: z.string().trim().max(120, "拍摄单标题最多 120 个字符").optional(),
  focusNote: z.string().trim().max(400, "改编侧重说明最多 400 个字符").default(""),
});
export type CreateShootingOrderInput = z.output<typeof createShootingOrderInput>;

export const listShootingOrdersQuery = z.object({
  status: z.enum(shootingOrderStatuses).optional(),
  viralPostId: uuid.optional(),
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.number().int().nonnegative().default(0),
});
export type ListShootingOrdersQuery = z.output<typeof listShootingOrdersQuery>;

export const updateShootingOrderInput = z
  .object({
    title: z.string().trim().min(1, "标题不能为空").max(120).optional(),
    propsChecklist: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
    bgmNote: z.string().trim().max(300).optional(),
  })
  .refine((v) => Object.values(v).some((field) => field !== undefined), {
    message: "没有要修改的内容",
  });
export type UpdateShootingOrderInput = z.output<typeof updateShootingOrderInput>;

export const updateShootingShotInput = z
  .object({
    role: z.enum(shootingShotRoles).optional(),
    referenceDesc: z.string().trim().max(400).optional(),
    shootInstruction: z.string().trim().max(500).optional(),
    subtitleText: z.string().trim().max(160).optional(),
    minShootSec: z.number().min(1).max(60).optional(),
    /** 绑定一段切片库镜头；传 null 表示解绑重拍 */
    boundClipId: uuid.nullable().optional(),
    /** 直接绑定一段已获授权的视频或图片素材（例如手机扫码现场拍完上传的镜头）；传 null 表示解绑 */
    boundAssetId: uuid.nullable().optional(),
  })
  .refine((v) => Object.values(v).some((field) => field !== undefined), {
    message: "没有要修改的镜头内容",
  });
export type UpdateShootingShotInput = z.output<typeof updateShootingShotInput>;

/** 登记一段单镜头授权切片进切片素材库（供后续拍摄单按语义/标签相似度自动复用，带 requestId 幂等）。 */
export const createAssetClipInput = z.object({
  requestId: uuid,
  assetId: uuid,
  title: z.string().trim().min(1, "请填写镜头切片名称").max(120),
  sceneDesc: z.string().trim().max(400).default(""),
  role: z.enum(shootingShotRoles).default("product_demo"),
  tags: z.array(z.string().trim().min(1).max(24)).max(12).default([]),
  startSec: z.number().min(0).max(1800).default(0),
  endSec: z.number().min(0.5).max(1800).optional(),
});
export type CreateAssetClipInput = z.output<typeof createAssetClipInput>;

/** 用本机 FFmpeg 场景切分自动将一段已上传的长实拍视频拆成多条 2~8 秒单镜头切片（带 requestId 幂等）。 */
export const autoSliceAssetClipsInput = z.object({
  requestId: uuid,
  assetId: uuid,
  titlePrefix: z.string().trim().max(80).default(""),
  defaultTags: z.array(z.string().trim().min(1).max(24)).max(10).default([]),
});
export type AutoSliceAssetClipsInput = z.output<typeof autoSliceAssetClipsInput>;

export const listAssetClipsQuery = z.object({
  role: z.enum(shootingShotRoles).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.number().int().min(1).max(100).default(40),
});
export type ListAssetClipsQuery = z.output<typeof listAssetClipsQuery>;

/**
 * 一键用本机 FFmpeg 零 Token 合成双版 9:16 竖屏成片（1:1 原款节奏复刻版 + Remix 混剪变体版），
 * 严格校验所有绑定镜头均来自有效授权素材，并支持同步建一篇挂载成片的待确认短视频草稿（带 requestId 幂等）。
 */
export const synthesizeShootingOrderInput = z.object({
  requestId: uuid,
  /** 合成完成后是否顺手新建一篇挂载 1:1 复刻成片的“待确认”短视频稿件 */
  createContentDraft: z.boolean().default(false),
});
export type SynthesizeShootingOrderInput = z.output<typeof synthesizeShootingOrderInput>;
