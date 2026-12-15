// 剪同款拍摄单（Shooting Order）与单镜头授权切片素材库（Asset Clips）核心服务。
// 核心闭环：
// 1. 从任意爆款视频（或空白立项）自动按秒级节奏切分分镜，生成结合我方生效产品事实的替换拍法与道具清单；
// 2. 单镜头切片素材库（2~8 秒实拍片段）按角色标签 + 中英文双语词元/二元组余弦相似度，在每个分镜下自动推荐 Top-3 相近切片；
// 3. 严格执行版权隔离：外部爆款媒体只作循环参考对照，绑定的每个镜头槽位必须是 asset 表内有效授权的我方素材；
// 4. 全部镜头绑定齐全后，一键用本机 FFmpeg 零 Token 合成双版成片（1:1 原款节奏复刻版 + Remix 混剪变体版），严格继承最短授权有效期，并支持导出标准剪映草稿。

import { createHash } from "node:crypto";
import {
  assetClipTable,
  assetTable,
  type Db,
  shootingOrderTable,
  shootingShotTable,
  type Tx,
  viralBreakdownTable,
  viralMediaTable,
  viralPostTable,
} from "@geo-platform/db";
import {
  ASSET_PURPOSE,
  autoSliceAssetClipsInput,
  createAssetClipInput,
  createShootingOrderInput,
  DomainError,
  listAssetClipsQuery,
  listShootingOrdersQuery,
  type ShootingOrderStatus,
  type ShootingShotRole,
  shootingShotRoles,
  synthesizeShootingOrderInput,
  updateShootingOrderInput,
  updateShootingShotInput,
  VIRAL_PLATFORM_LABELS,
  type VideoScript,
  type ViralPlatform,
} from "@geo-platform/shared";
import { and, asc, count, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { type Actor, requireScope } from "../actor.ts";
import { writeAudit } from "../audit.ts";
import { type AssetStore, type AssetView, getEffectiveCatalog } from "../catalog.ts";
import { saveDraft } from "../content/service.ts";
import { matchesVideoMime } from "../images.ts";
import { parseInput, recordId } from "../validate.ts";
import { viralMediaUrl } from "../viral/service.ts";
import {
  buildJianYingDraftBundle,
  type DualVideoSynthesizer,
  defaultDualVideoSynthesizer,
  detectVideoScenes,
  type JianYingDraftExportBundle,
  type RemixShotInput,
} from "./ffmpeg-remix.ts";

export interface AssetClipView {
  id: string;
  assetId: string;
  assetUrl: string;
  assetKind: string;
  assetMimeType: string;
  ownerId: string | null;
  title: string;
  sceneDesc: string;
  role: ShootingShotRole;
  tags: string[];
  startSec: number;
  endSec: number;
  durationSec: number;
  createdAt: Date;
}

export interface RecommendedClipView {
  clipId: string;
  assetId: string;
  assetUrl: string;
  assetKind: string;
  title: string;
  role: ShootingShotRole;
  tags: string[];
  durationSec: number;
  /** 0 ~ 1 的相似度得分（保留两位小数，如 0.86） */
  similarity: number;
}

export interface ShootingShotView {
  id: string;
  orderId: string;
  shotNo: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  minShootSec: number;
  role: ShootingShotRole;
  referenceDesc: string;
  shootInstruction: string;
  subtitleText: string;
  boundClipId: string | null;
  boundAssetId: string | null;
  boundAssetUrl: string | null;
  boundAssetKind: string | null;
  boundClipTitle: string | null;
  recommendedClips: RecommendedClipView[];
  updatedAt: Date;
}

export interface ShootingReferenceViralView {
  id: string;
  platform: ViralPlatform;
  ownerUsername: string;
  caption: string;
  permalink: string | null;
  videoUrl: string | null;
  coverUrl: string | null;
  videoDurationMs: number | null;
}

export interface ShootingOrderSummaryView {
  id: string;
  ownerId: string;
  viralPostId: string | null;
  productId: string | null;
  title: string;
  focusNote: string;
  propsChecklist: string[];
  bgmNote: string;
  status: ShootingOrderStatus;
  totalDurationSec: number;
  shotCount: number;
  filledShotCount: number;
  originalAsset: AssetView | null;
  remixAsset: AssetView | null;
  contentId: string | null;
  referenceCoverUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShootingOrderDetailView extends ShootingOrderSummaryView {
  referenceViral: ShootingReferenceViralView | null;
  shots: ShootingShotView[];
}

export interface ShootingOrderList {
  items: ShootingOrderSummaryView[];
  total: number;
  nextCursor: number | null;
}

type OrderRow = typeof shootingOrderTable.$inferSelect;
type ShotRow = typeof shootingShotTable.$inferSelect;
type ClipRow = typeof assetClipTable.$inferSelect;

function roundSec(val: number): number {
  return Math.round(val * 10) / 10;
}

/** 由 requestId 派生确定性的子 UUID，用于一次双版合成里幂等写入两份授权视频与配套稿件。 */
function deriveUuid(baseUuid: string, salt: string): string {
  const hex = createHash("sha256").update(`${baseUuid}:${salt}`).digest("hex").slice(0, 32).split("");
  hex[12] = "4";
  const variant = Number.parseInt(hex[16] ?? "8", 16);
  hex[16] = ((variant & 0x3) | 0x8).toString(16);
  const s = hex.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

// ───── 中英文双语词元 + 汉字二元组相似度引擎（零外部向量库依赖，毫秒级响应） ─────

function extractFeatureSet(text: string, tags: string[] = []): Map<string, number> {
  const weights = new Map<string, number>();
  const bump = (tok: string, w: number) => {
    if (!tok) return;
    weights.set(tok, (weights.get(tok) ?? 0) + w);
  };

  for (const tag of tags) {
    const clean = tag.trim().toLowerCase();
    if (clean) bump(`tag:${clean}`, 2.4);
  }

  const normalized = `${text} ${tags.join(" ")}`.toLowerCase();
  const enWords = normalized.match(/[a-z0-9]{2,}/g) ?? [];
  for (const w of enWords) {
    bump(w, 1.3);
  }

  const cnBlocks = normalized.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const block of cnBlocks) {
    const chars = [...block];
    for (let i = 0; i < chars.length - 1; i += 1) {
      bump(`${chars[i]}${chars[i + 1]}`, 1.1);
    }
    if (chars.length <= 4) {
      bump(block, 1.6);
    }
  }
  return weights;
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, va] of a) {
    normA += va * va;
    const vb = b.get(k);
    if (vb !== undefined) dot += va * vb;
  }
  for (const vb of b.values()) {
    normB += vb * vb;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function rankSimilarClipsForShot(
  shot: Pick<ShotRow, "role" | "referenceDesc" | "shootInstruction" | "subtitleText" | "startSec" | "endSec">,
  clips: AssetClipView[],
): RecommendedClipView[] {
  if (clips.length === 0) return [];
  const targetDur = Math.max(1, shot.endSec - shot.startSec);
  const shotFeatures = extractFeatureSet(
    `${shot.shootInstruction} ${shot.referenceDesc} ${shot.subtitleText}`,
    [shot.role],
  );

  const scored = clips.map((clip) => {
    const clipFeatures = extractFeatureSet(`${clip.title} ${clip.sceneDesc}`, [clip.role, ...clip.tags]);
    const textSim = cosineSimilarity(shotFeatures, clipFeatures);
    const roleBonus = clip.role === shot.role ? 0.32 : 0;
    const durRatio = Math.min(1, clip.durationSec / Math.max(1, targetDur * 0.85));
    const durBonus = durRatio * 0.14;
    const rawScore = Math.min(0.99, roleBonus + textSim * 0.56 + durBonus);
    return {
      clip,
      similarity: Math.round(rawScore * 100) / 100,
    };
  });

  return scored
    .filter((item) => item.similarity >= 0.2)
    .sort((a, b) => b.similarity - a.similarity || b.clip.durationSec - a.clip.durationSec)
    .slice(0, 3)
    .map(({ clip, similarity }) => ({
      clipId: clip.id,
      assetId: clip.assetId,
      assetUrl: clip.assetUrl,
      assetKind: clip.assetKind,
      title: clip.title,
      role: clip.role,
      tags: clip.tags,
      durationSec: clip.durationSec,
      similarity,
    }));
}

// ───── 授权素材可用性与继承有效期核验 ─────

interface UsableAssetRow extends AssetView {
  storageKey: string;
  ownerId: string | null;
  status: "active" | "disabled";
}

const ASSET_VIEW_COLS = {
  id: assetTable.id,
  serial: assetTable.serial,
  kind: assetTable.kind,
  storageKey: assetTable.storageKey,
  url: assetTable.url,
  mimeType: assetTable.mimeType,
  width: assetTable.width,
  height: assetTable.height,
  licenseSource: assetTable.licenseSource,
  licenseType: assetTable.licenseType,
  licenseValidUntil: assetTable.licenseValidUntil,
  purpose: assetTable.purpose,
  ownerId: assetTable.ownerId,
  status: assetTable.status,
};

async function requireUsableAsset(tx: Tx, actor: Actor, assetId: string, now: Date): Promise<UsableAssetRow> {
  const [row] = await tx.select(ASSET_VIEW_COLS).from(assetTable).where(eq(assetTable.id, assetId)).limit(1);
  if (!row || (row.ownerId !== null && row.ownerId !== actor.userId)) {
    throw new DomainError("NOT_FOUND", "所选授权素材不存在或无权使用");
  }
  if (row.status !== "active") {
    throw new DomainError("LICENSE_INVALID", "所选素材已停用，请更换有效授权素材");
  }
  if (row.licenseType === "dated" && (!row.licenseValidUntil || row.licenseValidUntil <= now)) {
    throw new DomainError("LICENSE_INVALID", "所选素材的授权许可已过期，请更换有效授权素材");
  }
  return row;
}

function toPublicAssetView(row: UsableAssetRow): AssetView {
  return {
    id: row.id,
    serial: row.serial,
    kind: row.kind,
    url: row.url,
    mimeType: row.mimeType,
    width: row.width,
    height: row.height,
    licenseSource: row.licenseSource,
    licenseType: row.licenseType,
    licenseValidUntil: row.licenseValidUntil,
    purpose: row.purpose,
  };
}

function deriveInheritedLicense(sources: UsableAssetRow[]): {
  licenseSource: string;
  licenseType: "long_term" | "dated";
  licenseValidUntil: Date | null;
} {
  let earliest: Date | null = null;
  for (const src of sources) {
    if (src.licenseType === "dated" && src.licenseValidUntil) {
      if (!earliest || src.licenseValidUntil < earliest) {
        earliest = src.licenseValidUntil;
      }
    }
  }
  const serials = [...new Set(sources.map((s) => `#${s.serial}`))].slice(0, 6).join(", ");
  return {
    licenseSource: `拍摄单授权切片合成（源素材 ${serials || "已核验"}）`,
    licenseType: earliest ? "dated" : "long_term",
    licenseValidUntil: earliest,
  };
}

// ───── 单镜头切片素材库（Asset Clips） ─────

async function loadClipsForActor(tx: Tx, actor: Actor): Promise<AssetClipView[]> {
  const rows = await tx
    .select({
      clip: assetClipTable,
      assetUrl: assetTable.url,
      assetKind: assetTable.kind,
      assetMimeType: assetTable.mimeType,
      assetStatus: assetTable.status,
    })
    .from(assetClipTable)
    .innerJoin(assetTable, eq(assetTable.id, assetClipTable.assetId))
    .where(
      and(
        eq(assetTable.status, "active"),
        or(isNull(assetClipTable.ownerId), eq(assetClipTable.ownerId, actor.userId)),
      ),
    )
    .orderBy(desc(assetClipTable.createdAt));

  return rows.map(({ clip, assetUrl, assetKind, assetMimeType }) => ({
    id: clip.id,
    assetId: clip.assetId,
    assetUrl,
    assetKind,
    assetMimeType,
    ownerId: clip.ownerId,
    title: clip.title,
    sceneDesc: clip.sceneDesc,
    role: (shootingShotRoles as readonly string[]).includes(clip.role)
      ? (clip.role as ShootingShotRole)
      : "product_demo",
    tags: clip.tags,
    startSec: clip.startSec,
    endSec: clip.endSec,
    durationSec: clip.durationSec,
    createdAt: clip.createdAt,
  }));
}

export async function listAssetClips(db: Db, actor: Actor, raw: unknown = {}): Promise<AssetClipView[]> {
  requireScope(actor, "content:read");
  const query = parseInput(listAssetClipsQuery, raw ?? {});
  return db.transaction(async (tx) => {
    const all = await loadClipsForActor(tx, actor);
    const needle = query.q?.trim().toLowerCase() ?? "";
    return all
      .filter((clip) => {
        if (query.role && clip.role !== query.role) return false;
        if (needle) {
          const hay = `${clip.title} ${clip.sceneDesc} ${clip.tags.join(" ")}`.toLowerCase();
          if (!hay.includes(needle)) return false;
        }
        return true;
      })
      .slice(0, query.limit);
  });
}

export async function createAssetClip(db: Db, actor: Actor, raw: unknown): Promise<AssetClipView> {
  requireScope(actor, "content:write");
  const input = parseInput(createAssetClipInput, raw);
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(assetClipTable)
      .where(and(eq(assetClipTable.requestId, input.requestId), eq(assetClipTable.ownerId, actor.userId)))
      .limit(1);
    if (existing) {
      const clips = await loadClipsForActor(tx, actor);
      const found = clips.find((c) => c.id === existing.id);
      if (found) return found;
    }

    const now = new Date();
    const asset = await requireUsableAsset(tx, actor, input.assetId, now);
    const startSec = roundSec(input.startSec);
    const endSec = roundSec(input.endSec ?? startSec + 3.5);
    if (endSec <= startSec) {
      throw new DomainError("VALIDATION", "切片结束秒数必须大于起始秒数");
    }
    const durationSec = roundSec(endSec - startSec);

    const [created] = await tx
      .insert(assetClipTable)
      .values({
        assetId: asset.id,
        ownerId: actor.userId,
        title: input.title,
        sceneDesc: input.sceneDesc,
        role: input.role,
        tags: input.tags,
        startSec,
        endSec,
        durationSec,
        requestId: input.requestId,
        createdBy: actor.userId,
        createdAt: now,
      })
      .returning();
    if (!created) throw new DomainError("INTERNAL", "切片入库失败");

    await writeAudit(tx, {
      actor,
      objectType: "asset_clip",
      objectId: created.id,
      action: "shooting.clip.create",
      requestId: input.requestId,
      metadata: { assetId: asset.id, durationSec, role: input.role },
    });

    return {
      id: created.id,
      assetId: asset.id,
      assetUrl: asset.url,
      assetKind: asset.kind,
      assetMimeType: asset.mimeType,
      ownerId: created.ownerId,
      title: created.title,
      sceneDesc: created.sceneDesc,
      role: input.role,
      tags: created.tags,
      startSec: created.startSec,
      endSec: created.endSec,
      durationSec: created.durationSec,
      createdAt: created.createdAt,
    };
  });
}

/** 将一段已获授权的实拍长视频用 FFmpeg 自动按画面切点拆成多条 2~8s 单镜头切片入库（带 requestId 幂等）。 */
export async function autoSliceAssetToClips(
  db: Db,
  store: AssetStore | null,
  actor: Actor,
  raw: unknown,
): Promise<AssetClipView[]> {
  requireScope(actor, "content:write");
  const input = parseInput(autoSliceAssetClipsInput, raw);
  if (!store) {
    throw new DomainError("INTERNAL", "服务端尚未配置文件存储，暂时不能切分视频素材");
  }

  const firstDerivedId = deriveUuid(input.requestId, "slice-0");
  const already = await db
    .select({ id: assetClipTable.id })
    .from(assetClipTable)
    .where(and(eq(assetClipTable.requestId, firstDerivedId), eq(assetClipTable.ownerId, actor.userId)))
    .limit(1);
  if (already.length > 0) {
    return listAssetClips(db, actor, { limit: 40 });
  }

  const asset = await db.transaction((tx) => requireUsableAsset(tx, actor, input.assetId, new Date()));
  if (asset.kind !== "video") {
    throw new DomainError("VALIDATION", "自动按镜头切分仅支持已上传的授权视频素材");
  }
  const stored = await store.open(asset.storageKey);
  if (!stored || stored.size <= 0) {
    throw new DomainError("VALIDATION", "读取视频文件失败，请重新上传后再试");
  }
  const videoBytes = await stored.read({ start: 0, end: stored.size - 1 });
  const segments = await detectVideoScenes(videoBytes, 15);
  const prefix = input.titlePrefix.trim() || `实拍素材 #${asset.serial}`;

  return db.transaction(async (tx) => {
    const now = new Date();
    const createdClips: AssetClipView[] = [];
    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx];
      if (!seg) continue;
      const role: ShootingShotRole =
        idx === 0 ? "hook" : idx === segments.length - 1 ? "cta" : idx === 1 ? "pain_point" : "product_demo";
      const durationSec = roundSec(Math.max(1.2, seg.endSec - seg.startSec));
      const reqId = deriveUuid(input.requestId, `slice-${idx}`);
      const [row] = await tx
        .insert(assetClipTable)
        .values({
          assetId: asset.id,
          ownerId: actor.userId,
          title: `${prefix} · 镜头 ${idx + 1} (${seg.startSec}s-${seg.endSec}s)`,
          sceneDesc: `从实拍视频 #${asset.serial} 自动切分的第 ${idx + 1} 个单镜头片段`,
          role,
          tags: [...new Set([...input.defaultTags, role])],
          startSec: seg.startSec,
          endSec: seg.endSec,
          durationSec,
          requestId: reqId,
          createdBy: actor.userId,
          createdAt: now,
        })
        .onConflictDoNothing({ target: assetClipTable.requestId })
        .returning();
      if (row) {
        createdClips.push({
          id: row.id,
          assetId: asset.id,
          assetUrl: asset.url,
          assetKind: asset.kind,
          assetMimeType: asset.mimeType,
          ownerId: row.ownerId,
          title: row.title,
          sceneDesc: row.sceneDesc,
          role,
          tags: row.tags,
          startSec: row.startSec,
          endSec: row.endSec,
          durationSec: row.durationSec,
          createdAt: row.createdAt,
        });
      }
    }
    await writeAudit(tx, {
      actor,
      objectType: "asset",
      objectId: asset.id,
      action: "shooting.clip.auto_slice",
      requestId: input.requestId,
      metadata: { slicesCreated: createdClips.length },
    });
    return createdClips;
  });
}

// ───── 拍摄单分镜自动生成、查询、镜头绑定与双版 FFmpeg 合成 ─────

function assignShotRole(idx: number, total: number): ShootingShotRole {
  if (idx === 0) return "hook";
  if (idx === total - 1 && total >= 3) return "cta";
  if (idx === 1 && total >= 4) return "pain_point";
  if (idx === total - 2 && total >= 5) return "proof";
  return "product_demo";
}

function buildShotAdaptation(params: {
  idx: number;
  total: number;
  role: ShootingShotRole;
  startSec: number;
  endSec: number;
  brandName: string;
  productName: string;
  facts: string[];
  viralCaption: string;
  breakdownHook: string;
  breakdownVisual: string;
  breakdownSuggestion: string;
  focusNote: string;
}): { referenceDesc: string; shootInstruction: string; subtitleText: string } {
  const { idx, role, startSec, endSec, brandName, productName, facts, viralCaption, breakdownHook } = params;
  const primaryFact = (facts[0] ?? `${productName} 轻量日常穿戴，支持主流手机协同`).replace(
    /^[^:：]+[:：]\s*/,
    "",
  );
  const secondFact = (facts[1] ?? primaryFact).replace(/^[^:：]+[:：]\s*/, "");
  const cleanCap = viralCaption.replace(/\s+/g, " ").trim().slice(0, 72);

  if (role === "hook") {
    return {
      referenceDesc:
        breakdownHook ||
        `原片 ${startSec}s–${endSec}s 开场前 3 秒视觉钩子${cleanCap ? `（原帖主题：${cleanCap}）` : ""}`,
      shootInstruction: `第一视角或近景快切：双手占满/通勤或会议突发记录场景，顺手轻触胸前 ${brandName} ${productName}，动作干净利落${params.focusNote ? `（侧重：${params.focusNote}）` : ""}`,
      subtitleText: `Hands-free capture with ${productName}`,
    };
  }
  if (role === "pain_point") {
    return {
      referenceDesc: `原片 ${startSec}s–${endSec}s 痛点铺垫或传统做法反差镜头`,
      shootInstruction: `拍掏手机解锁来不及、或桌面凌乱手忙脚乱的 2 秒真实痛点反差，自然过渡到随身佩戴方案`,
      subtitleText: "Stop fumbling with your phone on the go",
    };
  }
  if (role === "proof") {
    return {
      referenceDesc: `原片 ${startSec}s–${endSec}s 实际使用效果与手机端联动展示`,
      shootInstruction: `拍 ${productName} 与主流智能手机同框协同画面（依据生效事实：${secondFact.slice(0, 60)}），严禁虚构未核实参数`,
      subtitleText: "Seamless companion with your smartphone",
    };
  }
  if (role === "cta") {
    return {
      referenceDesc: `原片 ${startSec}s–${endSec}s 结尾定格与评论/主页链接转化引导`,
      shootInstruction: `手托或佩戴 ${brandName} ${productName} 微笑定格 2~3 秒，留出底部行动引导字幕安全区`,
      subtitleText: `Tap the link to explore ${brandName} ${productName}`,
    };
  }
  return {
    referenceDesc:
      params.breakdownVisual || `原片 ${startSec}s–${endSec}s 核心主体特写镜头（第 ${idx + 1} 镜）`,
    shootInstruction:
      params.breakdownSuggestion ||
      `自然光近景特写 ${brandName} ${productName} 质感与佩戴细节（依据生效事实：${primaryFact.slice(0, 64)}）`,
    subtitleText: `Lightweight ${productName}, made for everyday wear`,
  };
}

function buildPropsChecklist(brandName: string, productName: string, focusNote: string): string[] {
  const list = [
    `${brandName} ${productName} 样机 1 台（擦净表面指纹，确认指示灯/佩戴扣正常）`,
    "主流智能手机 1 台（屏幕调至干净演示页，开启勿扰模式避免通知穿帮）",
    "自然光靠窗桌面或通勤背包/外套穿搭场景（准备三脚架或手机第一视角胸挂支架）",
  ];
  if (focusNote.trim()) {
    list.push(`本单特别侧重准备：${focusNote.trim()}`);
  }
  return list;
}

async function hydrateOrderSummaries(tx: Tx, rows: OrderRow[]): Promise<ShootingOrderSummaryView[]> {
  if (rows.length === 0) return [];
  const orderIds = rows.map((r) => r.id);
  const viralIds = [...new Set(rows.map((r) => r.viralPostId).filter((v): v is string => Boolean(v)))];
  const assetIds = [
    ...new Set(
      rows.flatMap((r) => [r.originalAssetId, r.remixAssetId]).filter((v): v is string => Boolean(v)),
    ),
  ];

  const [shotRows, assetRows, viralCovers] = await Promise.all([
    tx
      .select({
        orderId: shootingShotTable.orderId,
        boundAssetId: shootingShotTable.boundAssetId,
        boundClipId: shootingShotTable.boundClipId,
      })
      .from(shootingShotTable)
      .where(inArray(shootingShotTable.orderId, orderIds)),
    assetIds.length > 0
      ? tx.select(ASSET_VIEW_COLS).from(assetTable).where(inArray(assetTable.id, assetIds))
      : Promise.resolve([]),
    viralIds.length > 0
      ? tx
          .select({ postId: viralMediaTable.postId, storageKey: viralMediaTable.storageKey })
          .from(viralMediaTable)
          .where(and(inArray(viralMediaTable.postId, viralIds), eq(viralMediaTable.kind, "image")))
          .orderBy(asc(viralMediaTable.sortOrder))
      : Promise.resolve([]),
  ]);

  const countsByOrder = new Map<string, { total: number; filled: number }>();
  for (const s of shotRows) {
    const cur = countsByOrder.get(s.orderId) ?? { total: 0, filled: 0 };
    cur.total += 1;
    if (s.boundAssetId || s.boundClipId) cur.filled += 1;
    countsByOrder.set(s.orderId, cur);
  }
  const assetById = new Map(assetRows.map((a) => [a.id, toPublicAssetView(a)]));
  const coverByViral = new Map<string, string>();
  for (const c of viralCovers) {
    if (!coverByViral.has(c.postId)) coverByViral.set(c.postId, viralMediaUrl(c.storageKey));
  }

  return rows.map((row) => {
    const shotStats = countsByOrder.get(row.id) ?? { total: 0, filled: 0 };
    return {
      id: row.id,
      ownerId: row.ownerId,
      viralPostId: row.viralPostId,
      productId: row.productId,
      title: row.title,
      focusNote: row.focusNote,
      propsChecklist: Array.isArray(row.propsChecklist) ? row.propsChecklist : [],
      bgmNote: row.bgmNote,
      status: row.status as ShootingOrderStatus,
      totalDurationSec: row.totalDurationSec,
      shotCount: shotStats.total,
      filledShotCount: shotStats.filled,
      originalAsset: row.originalAssetId ? (assetById.get(row.originalAssetId) ?? null) : null,
      remixAsset: row.remixAssetId ? (assetById.get(row.remixAssetId) ?? null) : null,
      contentId: row.contentId,
      referenceCoverUrl: row.viralPostId ? (coverByViral.get(row.viralPostId) ?? null) : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });
}

async function loadOrderDetail(tx: Tx, actor: Actor, orderId: string): Promise<ShootingOrderDetailView> {
  recordId(orderId, "拍摄单编号");
  const [order] = await tx
    .select()
    .from(shootingOrderTable)
    .where(eq(shootingOrderTable.id, orderId))
    .limit(1);
  if (!order || order.ownerId !== actor.userId) {
    throw new DomainError("NOT_FOUND", "拍摄单不存在或无权访问");
  }

  const [summaries, shotRows, allClips] = await Promise.all([
    hydrateOrderSummaries(tx, [order]),
    tx
      .select()
      .from(shootingShotTable)
      .where(eq(shootingShotTable.orderId, order.id))
      .orderBy(asc(shootingShotTable.shotNo)),
    loadClipsForActor(tx, actor),
  ]);
  const summary = summaries[0];
  if (!summary) throw new DomainError("INTERNAL", "加载拍摄单摘要失败");

  const boundAssetIds = [
    ...new Set(shotRows.map((s) => s.boundAssetId).filter((v): v is string => Boolean(v))),
  ];
  const boundAssets =
    boundAssetIds.length > 0
      ? await tx.select(ASSET_VIEW_COLS).from(assetTable).where(inArray(assetTable.id, boundAssetIds))
      : [];
  const boundAssetById = new Map(boundAssets.map((a) => [a.id, a]));
  const clipById = new Map(allClips.map((c) => [c.id, c]));

  let referenceViral: ShootingReferenceViralView | null = null;
  if (order.viralPostId) {
    const [vPost] = await tx
      .select()
      .from(viralPostTable)
      .where(eq(viralPostTable.id, order.viralPostId))
      .limit(1);
    if (vPost) {
      const vMedia = await tx
        .select()
        .from(viralMediaTable)
        .where(eq(viralMediaTable.postId, vPost.id))
        .orderBy(asc(viralMediaTable.sortOrder));
      const vid = vMedia.find((m) => m.kind === "video");
      const cov = vMedia.find((m) => m.kind === "image");
      referenceViral = {
        id: vPost.id,
        platform: vPost.platform as ViralPlatform,
        ownerUsername: vPost.ownerUsername,
        caption: vPost.caption,
        permalink: vPost.permalink,
        videoUrl: vid ? viralMediaUrl(vid.storageKey) : null,
        coverUrl: cov ? viralMediaUrl(cov.storageKey) : null,
        videoDurationMs: vPost.videoDurationMs,
      };
    }
  }

  const shots: ShootingShotView[] = shotRows.map((s) => {
    const boundClip = s.boundClipId ? (clipById.get(s.boundClipId) ?? null) : null;
    const effectiveAssetId = s.boundAssetId ?? boundClip?.assetId ?? null;
    const boundAsset = effectiveAssetId ? (boundAssetById.get(effectiveAssetId) ?? null) : null;
    return {
      id: s.id,
      orderId: s.orderId,
      shotNo: s.shotNo,
      startSec: s.startSec,
      endSec: s.endSec,
      durationSec: roundSec(Math.max(0.5, s.endSec - s.startSec)),
      minShootSec: s.minShootSec,
      role: (shootingShotRoles as readonly string[]).includes(s.role)
        ? (s.role as ShootingShotRole)
        : "product_demo",
      referenceDesc: s.referenceDesc,
      shootInstruction: s.shootInstruction,
      subtitleText: s.subtitleText,
      boundClipId: s.boundClipId,
      boundAssetId: effectiveAssetId,
      boundAssetUrl: boundAsset?.url ?? boundClip?.assetUrl ?? null,
      boundAssetKind: boundAsset?.kind ?? boundClip?.assetKind ?? null,
      boundClipTitle: boundClip?.title ?? null,
      recommendedClips: rankSimilarClipsForShot(s, allClips),
      updatedAt: s.updatedAt,
    };
  });

  return {
    ...summary,
    referenceViral,
    shots,
  };
}

/** 从一条爆款帖子一键拆出「剪同款拍摄单」（自动用 FFmpeg 切出原片镜头秒数、匹配切片库相近镜头并生成道具清单，带 requestId 幂等）。 */
export async function createShootingOrder(
  db: Db,
  store: AssetStore | null,
  actor: Actor,
  raw: unknown,
): Promise<ShootingOrderDetailView> {
  requireScope(actor, "content:write");
  const input = parseInput(createShootingOrderInput, raw);

  const [existing] = await db
    .select({ id: shootingOrderTable.id })
    .from(shootingOrderTable)
    .where(
      and(eq(shootingOrderTable.requestId, input.requestId), eq(shootingOrderTable.ownerId, actor.userId)),
    )
    .limit(1);
  if (existing) {
    return db.transaction((tx) => loadOrderDetail(tx, actor, existing.id));
  }

  const prep = await db.transaction(async (tx) => {
    const catalog = await getEffectiveCatalog(tx);
    if (!input.viralPostId) {
      return {
        catalog,
        viralPost: null,
        breakdown: null,
        viralVideoKey: null as string | null,
        fallbackDurationSec: 15,
      };
    }
    requireScope(actor, "viral:read");
    const [vPost] = await tx
      .select()
      .from(viralPostTable)
      .where(eq(viralPostTable.id, input.viralPostId))
      .limit(1);
    if (!vPost) {
      throw new DomainError("NOT_FOUND", "要拆解剪同款的爆款帖子不存在");
    }
    const [vMedia, breakdowns] = await Promise.all([
      tx
        .select()
        .from(viralMediaTable)
        .where(eq(viralMediaTable.postId, vPost.id))
        .orderBy(asc(viralMediaTable.sortOrder)),
      tx
        .select()
        .from(viralBreakdownTable)
        .where(and(eq(viralBreakdownTable.postId, vPost.id), eq(viralBreakdownTable.ownerId, actor.userId)))
        .limit(1),
    ]);
    const videoRow = vMedia.find((m) => m.kind === "video") ?? null;
    const fallbackDurationSec =
      vPost.videoDurationMs && vPost.videoDurationMs > 2000 ? roundSec(vPost.videoDurationMs / 1000) : 15;
    return {
      catalog,
      viralPost: vPost,
      breakdown: breakdowns[0] ?? null,
      viralVideoKey: videoRow?.storageKey ?? null,
      fallbackDurationSec,
    };
  });

  // 在数据库事务外读取参考原片并用 FFmpeg 做画面切点检测
  let refVideoBytes: Uint8Array | null = null;
  if (prep.viralVideoKey && store) {
    const file = await store.open(prep.viralVideoKey).catch(() => null);
    if (file && file.size > 0 && file.size <= 120 * 1024 * 1024) {
      refVideoBytes = await file.read({ start: 0, end: file.size - 1 }).catch(() => null);
    }
  }
  const segments = await detectVideoScenes(refVideoBytes, prep.fallbackDurationSec);
  const totalDurationSec = roundSec(segments.at(-1)?.endSec ?? prep.fallbackDurationSec);

  return db.transaction(async (tx) => {
    const [raceWinner] = await tx
      .select({ id: shootingOrderTable.id })
      .from(shootingOrderTable)
      .where(
        and(eq(shootingOrderTable.requestId, input.requestId), eq(shootingOrderTable.ownerId, actor.userId)),
      )
      .limit(1);
    if (raceWinner) return loadOrderDetail(tx, actor, raceWinner.id);

    const now = new Date();
    const defaultTitle =
      input.title?.trim() ||
      (prep.viralPost
        ? `剪同款 · ${VIRAL_PLATFORM_LABELS[prep.viralPost.platform as ViralPlatform] ?? prep.viralPost.platform} @${prep.viralPost.ownerUsername || "热门帖"}`
        : `${prep.catalog.brand.name} ${prep.catalog.product.name} 分镜实拍单`);

    const propsChecklist = buildPropsChecklist(
      prep.catalog.brand.name,
      prep.catalog.product.name,
      input.focusNote,
    );
    const bgmNote = prep.breakdown?.bgm?.trim() || "中快节奏现代轻电子鼓点，人声口播清晰优先";

    const [createdOrder] = await tx
      .insert(shootingOrderTable)
      .values({
        ownerId: actor.userId,
        viralPostId: prep.viralPost?.id ?? null,
        productId: prep.catalog.product.id,
        title: defaultTitle.slice(0, 120),
        focusNote: input.focusNote,
        propsChecklist,
        bgmNote,
        status: "draft",
        totalDurationSec,
        requestId: input.requestId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!createdOrder) throw new DomainError("INTERNAL", "创建拍摄单失败");

    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx];
      if (!seg) continue;
      const role = assignShotRole(idx, segments.length);
      const segDur = Math.max(1.2, roundSec(seg.endSec - seg.startSec));
      // 至少多拍 1 秒余量，方便 FFmpeg 掐头去尾取最稳中段
      const minShootSec = roundSec(segDur + 1.0);
      const adapted = buildShotAdaptation({
        idx,
        total: segments.length,
        role,
        startSec: seg.startSec,
        endSec: seg.endSec,
        brandName: prep.catalog.brand.name,
        productName: prep.catalog.product.name,
        facts: prep.catalog.facts,
        viralCaption: prep.viralPost?.caption ?? "",
        breakdownHook: prep.breakdown?.hook ?? "",
        breakdownVisual: prep.breakdown?.visual ?? "",
        breakdownSuggestion: prep.breakdown?.suggestion ?? "",
        focusNote: input.focusNote,
      });
      await tx.insert(shootingShotTable).values({
        orderId: createdOrder.id,
        shotNo: idx + 1,
        startSec: seg.startSec,
        endSec: seg.endSec,
        minShootSec,
        role,
        referenceDesc: adapted.referenceDesc,
        shootInstruction: adapted.shootInstruction,
        subtitleText: adapted.subtitleText,
        updatedAt: now,
      });
    }

    await writeAudit(tx, {
      actor,
      objectType: "shooting_order",
      objectId: createdOrder.id,
      action: "shooting.order.create",
      requestId: input.requestId,
      metadata: {
        viralPostId: prep.viralPost?.id ?? null,
        shotCount: segments.length,
        totalDurationSec,
      },
    });

    return loadOrderDetail(tx, actor, createdOrder.id);
  });
}

export async function listShootingOrders(
  db: Db,
  actor: Actor,
  raw: unknown = {},
): Promise<ShootingOrderList> {
  requireScope(actor, "content:read");
  const query = parseInput(listShootingOrdersQuery, raw ?? {});
  return db.transaction(async (tx) => {
    const conds = [eq(shootingOrderTable.ownerId, actor.userId)];
    if (query.status) conds.push(eq(shootingOrderTable.status, query.status));
    if (query.viralPostId) conds.push(eq(shootingOrderTable.viralPostId, query.viralPostId));
    const where = and(...conds);

    const [totalRow, rows] = await Promise.all([
      tx.select({ total: count() }).from(shootingOrderTable).where(where),
      tx
        .select()
        .from(shootingOrderTable)
        .where(where)
        .orderBy(desc(shootingOrderTable.updatedAt), desc(shootingOrderTable.createdAt))
        .limit(query.limit + 1)
        .offset(query.cursor),
    ]);

    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const items = await hydrateOrderSummaries(tx, pageRows);
    return {
      items,
      total: totalRow[0]?.total ?? 0,
      nextCursor: hasMore ? query.cursor + items.length : null,
    };
  });
}

export async function getShootingOrder(
  db: Db,
  actor: Actor,
  orderId: string,
): Promise<ShootingOrderDetailView> {
  requireScope(actor, "content:read");
  return db.transaction((tx) => loadOrderDetail(tx, actor, orderId));
}

export async function updateShootingOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  raw: unknown,
): Promise<ShootingOrderDetailView> {
  requireScope(actor, "content:write");
  const input = parseInput(updateShootingOrderInput, raw);
  return db.transaction(async (tx) => {
    recordId(orderId, "拍摄单编号");
    const [order] = await tx
      .select()
      .from(shootingOrderTable)
      .where(eq(shootingOrderTable.id, orderId))
      .limit(1);
    if (!order || order.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "拍摄单不存在或无权访问");
    }
    const now = new Date();
    await tx
      .update(shootingOrderTable)
      .set({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.propsChecklist !== undefined ? { propsChecklist: input.propsChecklist } : {}),
        ...(input.bgmNote !== undefined ? { bgmNote: input.bgmNote } : {}),
        updatedAt: now,
      })
      .where(eq(shootingOrderTable.id, orderId));
    return loadOrderDetail(tx, actor, orderId);
  });
}

/** 更新单个镜头的拍法字幕，或绑定一段切片库镜头 / 手机扫码现场上传的实拍素材。自动推算拍摄单齐套状态。 */
export async function updateShootingShot(
  db: Db,
  actor: Actor,
  orderId: string,
  shotId: string,
  raw: unknown,
): Promise<ShootingOrderDetailView> {
  requireScope(actor, "content:write");
  const input = parseInput(updateShootingShotInput, raw);
  return db.transaction(async (tx) => {
    recordId(orderId, "拍摄单编号");
    recordId(shotId, "分镜编号");
    const [order] = await tx
      .select()
      .from(shootingOrderTable)
      .where(eq(shootingOrderTable.id, orderId))
      .limit(1);
    if (!order || order.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "拍摄单不存在或无权访问");
    }
    const [shot] = await tx
      .select()
      .from(shootingShotTable)
      .where(and(eq(shootingShotTable.id, shotId), eq(shootingShotTable.orderId, orderId)))
      .limit(1);
    if (!shot) {
      throw new DomainError("NOT_FOUND", "该分镜不存在");
    }

    const now = new Date();
    let nextBoundClipId = input.boundClipId === undefined ? shot.boundClipId : input.boundClipId;
    let nextBoundAssetId = input.boundAssetId === undefined ? shot.boundAssetId : input.boundAssetId;

    if (input.boundClipId !== undefined && input.boundClipId !== null) {
      const [clip] = await tx
        .select()
        .from(assetClipTable)
        .where(eq(assetClipTable.id, input.boundClipId))
        .limit(1);
      if (!clip || (clip.ownerId !== null && clip.ownerId !== actor.userId)) {
        throw new DomainError("NOT_FOUND", "所选切片不存在或无权使用");
      }
      await requireUsableAsset(tx, actor, clip.assetId, now);
      nextBoundClipId = clip.id;
      nextBoundAssetId = clip.assetId;
    } else if (input.boundAssetId !== undefined) {
      if (input.boundAssetId !== null) {
        await requireUsableAsset(tx, actor, input.boundAssetId, now);
      }
      if (input.boundClipId === undefined) {
        // 直接上传或重新指定素材时解绑旧切片引用，避免指向不一致
        nextBoundClipId = null;
      }
    }

    await tx
      .update(shootingShotTable)
      .set({
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.referenceDesc !== undefined ? { referenceDesc: input.referenceDesc } : {}),
        ...(input.shootInstruction !== undefined ? { shootInstruction: input.shootInstruction } : {}),
        ...(input.subtitleText !== undefined ? { subtitleText: input.subtitleText } : {}),
        ...(input.minShootSec !== undefined ? { minShootSec: input.minShootSec } : {}),
        boundClipId: nextBoundClipId,
        boundAssetId: nextBoundAssetId,
        updatedAt: now,
      })
      .where(eq(shootingShotTable.id, shot.id));

    const allShots = await tx
      .select({
        boundAssetId: shootingShotTable.boundAssetId,
        boundClipId: shootingShotTable.boundClipId,
      })
      .from(shootingShotTable)
      .where(eq(shootingShotTable.orderId, orderId));
    const filledCount = allShots.filter((s) => s.boundAssetId !== null || s.boundClipId !== null).length;
    const nextStatus: ShootingOrderStatus =
      filledCount === 0
        ? "draft"
        : filledCount < allShots.length
          ? "shooting"
          : order.status === "synthesized" &&
              input.boundAssetId === undefined &&
              input.boundClipId === undefined &&
              input.subtitleText === undefined
            ? "synthesized"
            : "ready";

    await tx
      .update(shootingOrderTable)
      .set({ status: nextStatus, updatedAt: now })
      .where(eq(shootingOrderTable.id, orderId));

    await writeAudit(tx, {
      actor,
      objectType: "shooting_order",
      objectId: orderId,
      action: "shooting.shot.update",
      metadata: {
        shotId,
        shotNo: shot.shotNo,
        boundClipId: nextBoundClipId,
        boundAssetId: nextBoundAssetId,
        status: nextStatus,
      },
    });

    return loadOrderDetail(tx, actor, orderId);
  });
}

/**
 * 一键用本机 FFmpeg 零 Token 合成双版成片：
 * - `originalAsset`：1:1 按参考爆款分镜顺序与秒数卡点剪辑的复刻成片；
 * - `remixAsset`：保留首尾钩子/CTA、中段重排收紧节奏的混剪变体成片；
 * - 严格校验每个镜头均为有效授权素材并自动继承最短许可有效期；可选顺手建一篇挂载成片的待确认短视频稿件。
 */
export async function synthesizeShootingOrder(
  db: Db,
  store: AssetStore | null,
  actor: Actor,
  orderId: string,
  raw: unknown,
  synthesizer: DualVideoSynthesizer = defaultDualVideoSynthesizer,
): Promise<ShootingOrderDetailView> {
  requireScope(actor, "content:write");
  const input = parseInput(synthesizeShootingOrderInput, raw);
  if (!store) {
    throw new DomainError("INTERNAL", "服务端尚未配置文件存储，暂时不能合成视频");
  }

  const prep = await db.transaction(async (tx) => {
    recordId(orderId, "拍摄单编号");
    const [order] = await tx
      .select()
      .from(shootingOrderTable)
      .where(eq(shootingOrderTable.id, orderId))
      .limit(1);
    if (!order || order.ownerId !== actor.userId) {
      throw new DomainError("NOT_FOUND", "拍摄单不存在或无权访问");
    }
    if (order.synthesizeRequestId === input.requestId && order.originalAssetId && order.remixAssetId) {
      return { alreadyDone: true as const, orderId: order.id };
    }

    const shots = await tx
      .select()
      .from(shootingShotTable)
      .where(eq(shootingShotTable.orderId, order.id))
      .orderBy(asc(shootingShotTable.shotNo));
    if (shots.length === 0) {
      throw new DomainError("VALIDATION", "拍摄单还没有任何分镜");
    }

    const clipIds = [...new Set(shots.map((s) => s.boundClipId).filter((v): v is string => Boolean(v)))];
    const clips =
      clipIds.length > 0
        ? await tx.select().from(assetClipTable).where(inArray(assetClipTable.id, clipIds))
        : [];
    const clipById = new Map<string, ClipRow>(clips.map((c) => [c.id, c]));

    const now = new Date();
    const resolvedShots: Array<{
      shot: ShotRow;
      asset: UsableAssetRow;
      clip: ClipRow | null;
    }> = [];

    for (const s of shots) {
      const clip = s.boundClipId ? (clipById.get(s.boundClipId) ?? null) : null;
      const assetId = s.boundAssetId ?? clip?.assetId ?? null;
      if (!assetId) {
        throw new DomainError(
          "VALIDATION",
          `镜头 #${s.shotNo} 尚未绑定实拍素材或切片，请先拍完或选用切片库素材后再合成`,
        );
      }
      const asset = await requireUsableAsset(tx, actor, assetId, now);
      resolvedShots.push({ shot: s, asset, clip });
    }

    const catalog = await getEffectiveCatalog(tx);
    return {
      alreadyDone: false as const,
      order,
      catalog,
      resolvedShots,
    };
  });

  if (prep.alreadyDone) {
    return db.transaction((tx) => loadOrderDetail(tx, actor, prep.orderId));
  }

  // 在事务外读取所有已绑定授权素材的字节并调用 FFmpeg 合成双版 MP4
  const remixInputs: RemixShotInput[] = [];
  for (const { shot, asset, clip } of prep.resolvedShots) {
    const file = await store.open(asset.storageKey);
    if (!file || file.size <= 0) {
      throw new DomainError("VALIDATION", `无法读取镜头 #${shot.shotNo} 所绑定的素材文件 #${asset.serial}`);
    }
    const bytes = await file.read({ start: 0, end: file.size - 1 });
    remixInputs.push({
      shotNo: shot.shotNo,
      role: (shootingShotRoles as readonly string[]).includes(shot.role)
        ? (shot.role as ShootingShotRole)
        : "product_demo",
      targetDurationSec: Math.max(1.2, roundSec(shot.endSec - shot.startSec)),
      subtitleText: shot.subtitleText,
      kind: asset.kind === "video" ? "video" : "image",
      mimeType: asset.mimeType,
      data: bytes,
      clipStartSec: clip?.startSec,
      clipEndSec: clip?.endSec,
    });
  }

  const synthesized = await synthesizer({
    brandName: prep.catalog.brand.name,
    productName: prep.catalog.product.name,
    orderTitle: prep.order.title,
    bgmNote: prep.order.bgmNote,
    shots: remixInputs,
  });

  if (
    !matchesVideoMime(synthesized.originalMp4, "video/mp4") ||
    !matchesVideoMime(synthesized.remixMp4, "video/mp4")
  ) {
    throw new DomainError("INTERNAL", "双版视频合成产物格式校验未通过（非标准 MP4）");
  }

  const origReqId = deriveUuid(input.requestId, "original-mp4");
  const remixReqId = deriveUuid(input.requestId, "remix-mp4");
  const origKey = `generated/${origReqId}.mp4`;
  const remixKey = `generated/${remixReqId}.mp4`;

  const [origUrl, remixUrl] = await Promise.all([
    store.put(origKey, synthesized.originalMp4, "video/mp4"),
    store.put(remixKey, synthesized.remixMp4, "video/mp4"),
  ]);

  const inheritedLicense = deriveInheritedLicense(prep.resolvedShots.map((s) => s.asset));

  const savedAssetIds = await db.transaction(async (tx) => {
    const upsertGeneratedAsset = async (
      reqId: string,
      storageKey: string,
      url: string,
      bytes: number,
      variantLabel: string,
    ): Promise<string> => {
      const [existing] = await tx
        .select({ id: assetTable.id })
        .from(assetTable)
        .where(eq(assetTable.requestId, reqId))
        .limit(1);
      if (existing) return existing.id;

      const [created] = await tx
        .insert(assetTable)
        .values({
          brandId: prep.catalog.brand.id,
          productId: prep.catalog.product.id,
          kind: "video",
          ownerId: actor.userId,
          storageKey,
          url,
          mimeType: "video/mp4",
          bytes,
          width: synthesized.width,
          height: synthesized.height,
          licenseSource: `${inheritedLicense.licenseSource} · ${variantLabel}`,
          licenseType: inheritedLicense.licenseType,
          licenseValidUntil: inheritedLicense.licenseValidUntil,
          purpose: ASSET_PURPOSE,
          createdBy: actor.userId,
          requestId: reqId,
        })
        .returning({ id: assetTable.id });
      if (!created) throw new DomainError("INTERNAL", "合成成片写入素材库失败");
      return created.id;
    };

    const originalAssetId = await upsertGeneratedAsset(
      origReqId,
      origKey,
      origUrl,
      synthesized.originalMp4.byteLength,
      "1:1原款节奏版",
    );
    const remixAssetId = await upsertGeneratedAsset(
      remixReqId,
      remixKey,
      remixUrl,
      synthesized.remixMp4.byteLength,
      "Remix混剪版",
    );

    const now = new Date();
    await tx
      .update(shootingOrderTable)
      .set({
        originalAssetId,
        remixAssetId,
        status: "synthesized",
        synthesizeRequestId: input.requestId,
        updatedAt: now,
      })
      .where(eq(shootingOrderTable.id, prep.order.id));

    await writeAudit(tx, {
      actor,
      objectType: "shooting_order",
      objectId: prep.order.id,
      action: "shooting.order.synthesize",
      requestId: input.requestId,
      metadata: {
        originalAssetId,
        remixAssetId,
        originalDurationSec: synthesized.originalDurationSec,
        remixDurationSec: synthesized.remixDurationSec,
      },
    });

    return { originalAssetId, remixAssetId };
  });

  if (input.createContentDraft) {
    const draftReqId = deriveUuid(input.requestId, "content-draft");
    const videoScript: VideoScript = {
      hookLine:
        prep.resolvedShots[0]?.shot.subtitleText ||
        `Hands-free everyday capture with ${prep.catalog.product.name}`,
      bgmStyle: prep.order.bgmNote || "轻快现代电子节拍",
      ctaLine:
        prep.resolvedShots.at(-1)?.shot.subtitleText ||
        `Tap link to explore ${prep.catalog.brand.name} ${prep.catalog.product.name}`,
      scenes: prep.resolvedShots.map(({ shot }, idx) => ({
        index: idx + 1,
        durationSec: Math.max(1, Math.min(30, Math.round(shot.endSec - shot.startSec))),
        shotDescription: shot.shootInstruction || `镜头 #${shot.shotNo}`,
        overlayText: shot.subtitleText || prep.catalog.product.name,
        voiceover: shot.subtitleText || "",
      })),
    };
    const bodyLines = prep.resolvedShots
      .map(({ shot }) => shot.subtitleText.trim())
      .filter(Boolean)
      .join(" ");
    const createdContent = await saveDraft(db, actor, {
      requestId: draftReqId,
      topic: prep.order.title,
      title: `${prep.catalog.brand.name} ${prep.catalog.product.name}: Hands-Free Everyday`,
      body:
        bodyLines ||
        `Meet the ${prep.catalog.brand.name} ${prep.catalog.product.name} — built for effortless everyday wear.`,
      hashtags: [`#${prep.catalog.brand.name.replace(/\s+/g, "")}`, "#HandsFree", "#WearableTech"],
      contentFormat: "short_video",
      videoScript,
      assetIds: [savedAssetIds.originalAssetId],
    });
    await db
      .update(shootingOrderTable)
      .set({ contentId: createdContent.id, updatedAt: new Date() })
      .where(eq(shootingOrderTable.id, prep.order.id));
  }

  return db.transaction((tx) => loadOrderDetail(tx, actor, prep.order.id));
}

/** 导出该拍摄单对应的标准剪映 / CapCut 桌面版草稿 JSON 包（供剪辑师二次精修花字与音效）。 */
export async function exportShootingOrderJianYingDraft(
  db: Db,
  actor: Actor,
  orderId: string,
): Promise<JianYingDraftExportBundle> {
  requireScope(actor, "content:read");
  const { detail, clipById } = await db.transaction(async (tx) => {
    const loaded = await loadOrderDetail(tx, actor, orderId);
    const clips = await loadClipsForActor(tx, actor);
    return {
      detail: loaded,
      clipById: new Map(clips.map((c) => [c.id, c])),
    };
  });
  return buildJianYingDraftBundle({
    orderId: detail.id,
    title: detail.title,
    shots: detail.shots.map((s) => {
      const boundClip = s.boundClipId ? (clipById.get(s.boundClipId) ?? null) : null;
      return {
        shotNo: s.shotNo,
        role: s.role,
        durationSec: s.durationSec,
        clipStartSec: boundClip?.startSec ?? 0,
        subtitleText: s.subtitleText,
        assetUrl: s.boundAssetUrl,
        kind: s.boundAssetKind === "image" ? "image" : "video",
      };
    }),
  });
}
