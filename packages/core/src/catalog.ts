// 预置产品资料（只读共享）、受控后台的配置项，以及授权素材的上传。

import {
  appSettingTable,
  assetTable,
  brandTable,
  channelAccountTable,
  type Db,
  factVersionTable,
  keywordTable,
  knowledgeTable,
  productTable,
  type Tx,
} from "@geo-platform/db";
import {
  ASSET_MAX_BYTES,
  ASSET_PURPOSE,
  type AssetMimeType,
  assetUploadInput,
  businessDayRange,
  DomainError,
  isVideoMimeType,
  VIDEO_ASSET_MAX_BYTES,
} from "@geo-platform/shared";
import { and, asc, eq, isNull, or } from "drizzle-orm";
import type { Actor } from "./actor.ts";
import { requireScope } from "./actor.ts";
import { writeAudit } from "./audit.ts";
import { imageSize, matchesImageMime, matchesVideoMime } from "./images.ts";
import { isUniqueViolation, parseInput } from "./validate.ts";

export interface EffectiveCatalog {
  brand: { id: string; code: string; name: string };
  product: { id: string; model: string; name: string; market: string; language: string };
  factVersion: { id: string; versionNo: number; sourceUrl: string; sourceNote: string };
  /** 形如 "key: text" 的事实条目 */
  facts: string[];
  keywords: { text: string; intent: string; usage: string }[];
  knowledge: {
    kind: "faq" | "contact" | "site" | "promise";
    title: string;
    content: string;
    url: string | null;
  }[];
}

/** 当前生效的产品资料。未生效的事实版本不会被引用。P0 只有一个启用中的产品。 */
export async function getEffectiveCatalog(tx: Tx): Promise<EffectiveCatalog> {
  const [product] = await tx.select().from(productTable).where(eq(productTable.status, "active")).limit(1);
  if (!product?.currentFactVersionId) {
    throw new DomainError("INTERNAL", "尚未配置生效的产品事实，请先完成受控后台配置");
  }
  const [brand] = await tx.select().from(brandTable).where(eq(brandTable.id, product.brandId));
  const [factVersion] = await tx
    .select()
    .from(factVersionTable)
    .where(eq(factVersionTable.id, product.currentFactVersionId));
  if (!brand || !factVersion || factVersion.status !== "effective") {
    throw new DomainError("INTERNAL", "生效的产品事实版本不存在或已失效");
  }
  const keywords = await tx
    .select({ text: keywordTable.text, intent: keywordTable.intent, usage: keywordTable.usage })
    .from(keywordTable)
    .where(eq(keywordTable.productId, product.id))
    .orderBy(asc(keywordTable.text));
  const knowledge = await tx
    .select({
      kind: knowledgeTable.kind,
      title: knowledgeTable.title,
      content: knowledgeTable.content,
      url: knowledgeTable.url,
    })
    .from(knowledgeTable)
    .where(eq(knowledgeTable.productId, product.id))
    .orderBy(asc(knowledgeTable.sortOrder), asc(knowledgeTable.title));

  return {
    brand: { id: brand.id, code: brand.code, name: brand.name },
    product: {
      id: product.id,
      model: product.model,
      name: product.name,
      market: product.market,
      language: product.language,
    },
    factVersion: {
      id: factVersion.id,
      versionNo: factVersion.versionNo,
      sourceUrl: factVersion.sourceUrl,
      sourceNote: factVersion.sourceNote,
    },
    facts: factVersion.facts,
    keywords,
    knowledge,
  };
}

export const SETTING_KEYS = {
  dailyLimitPerOwner: "ai.daily_limit_per_owner",
  /** App 推广的接入配置（App、活动、落地页、双店地址），受控后台维护 */
  appPromotion: "app.promotion",
} as const;

export interface ChannelAccountView {
  id: string;
  platform: string;
  handle: string;
  displayName: string;
  market: string;
  language: string;
  apiStatus: "pending" | "admitted" | "rejected";
  manualEnabled: boolean;
  timezone: string;
}

/** P0 后台预置默认发布账号（按创建时间最早的一条，保持单目标兼容）。API 未准入时不允许选择自动发帖。 */
export async function getChannelAccount(tx: Tx): Promise<ChannelAccountView | null> {
  const [account] = await tx
    .select({
      id: channelAccountTable.id,
      platform: channelAccountTable.platform,
      handle: channelAccountTable.handle,
      displayName: channelAccountTable.displayName,
      market: channelAccountTable.market,
      language: channelAccountTable.language,
      apiStatus: channelAccountTable.apiStatus,
      manualEnabled: channelAccountTable.manualEnabled,
      timezone: channelAccountTable.timezone,
    })
    .from(channelAccountTable)
    .orderBy(asc(channelAccountTable.createdAt))
    .limit(1);
  return account ?? null;
}

/** 列出全部已配置的发布账号（Instagram / Facebook Page / X 等首批多目标选择）。 */
export async function listChannelAccounts(tx: Tx): Promise<ChannelAccountView[]> {
  return tx
    .select({
      id: channelAccountTable.id,
      platform: channelAccountTable.platform,
      handle: channelAccountTable.handle,
      displayName: channelAccountTable.displayName,
      market: channelAccountTable.market,
      language: channelAccountTable.language,
      apiStatus: channelAccountTable.apiStatus,
      manualEnabled: channelAccountTable.manualEnabled,
      timezone: channelAccountTable.timezone,
    })
    .from(channelAccountTable)
    .orderBy(asc(channelAccountTable.createdAt));
}

export interface AssetView {
  id: string;
  /** 展示用序号：素材库里怎么称呼这份素材 */
  serial: number;
  /** image 或 video */
  kind: string;
  url: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  licenseSource: string;
  licenseType: "long_term" | "dated";
  licenseValidUntil: Date | null;
  /** 登记的用途，见 ASSET_PURPOSE */
  purpose: string;
}

/** 可选的素材：素材库的预置素材（所有人可用）加上本人上传的。只返回在用的。 */
export async function listAssets(tx: Tx, ownerId: string | null): Promise<AssetView[]> {
  return tx
    .select({
      id: assetTable.id,
      serial: assetTable.serial,
      kind: assetTable.kind,
      url: assetTable.url,
      mimeType: assetTable.mimeType,
      width: assetTable.width,
      height: assetTable.height,
      licenseSource: assetTable.licenseSource,
      licenseType: assetTable.licenseType,
      licenseValidUntil: assetTable.licenseValidUntil,
      purpose: assetTable.purpose,
    })
    .from(assetTable)
    .where(
      and(
        eq(assetTable.status, "active"),
        ownerId === null
          ? isNull(assetTable.ownerId)
          : or(isNull(assetTable.ownerId), eq(assetTable.ownerId, ownerId)),
      ),
    )
    .orderBy(asc(assetTable.serial));
}

/** 上传文件的存放处。应用进程在启动时接入（attachAssetStore）；测试里用内存实现。 */
export interface AssetStore {
  /** 存入一个文件，返回浏览器可以直接访问的相对地址 */
  put(key: string, data: Uint8Array, mimeType: string): Promise<string>;
  /** 打开一个文件；文件不存在或路径不合法返回 null。 */
  open(key: string): Promise<StoredFile | null>;
}

/** 打开的文件：按字节区间读。视频拖动进度条时只读需要的那一段，不把整个文件读进内存。 */
export interface StoredFile {
  /** 文件总大小（字节） */
  size: number;
  /** 读出一段字节，含首尾 */
  read(range: { start: number; end: number }): Promise<Uint8Array>;
}

export interface UploadedAsset extends AssetView {
  storageKey: string;
}

const EXT_BY_MIME: Record<AssetMimeType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

const BASE64_CHARS = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/");

/**
 * 严格的 base64：长度是 4 的倍数，只含规定的字符，结尾最多两个等号。
 * 逐字符检查而不用正则：几 MB 的字符串交给正则引擎会栈溢出。
 */
function isBase64(text: string): boolean {
  if (text.length === 0 || text.length % 4 !== 0) return false;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const end = text.length - padding;
  for (let index = 0; index < end; index += 1) {
    if (!BASE64_CHARS.has(text[index] ?? "")) return false;
  }
  // 只剩一个有效字符时解不出完整的字节，不是合法的结尾。
  return !(padding === 2 && end % 4 !== 2) && !(padding === 1 && end % 4 !== 3);
}

function decodeBase64(value: string, maxBytes: number, mediaLabel: "图片" | "视频"): Uint8Array {
  const compact = value.replace(/\s+/g, "");
  // base64 每 4 个字符表示 3 字节：先按长度拦下超限的文件，再做后面的检查。
  const maxChars = Math.ceil(maxBytes / 3) * 4;
  if (compact.length > maxChars) {
    throw new DomainError("VALIDATION", `${mediaLabel}不能超过 ${maxBytes / 1024 / 1024} MB`);
  }
  if (!isBase64(compact)) {
    throw new DomainError("VALIDATION", `${mediaLabel}数据不是合法的 base64`);
  }
  return new Uint8Array(Buffer.from(compact, "base64"));
}

/**
 * 上传已获授权的图片或已有视频（交互原型 02.02 / V4.11.6）。许可来源必填；有效期与长期授权至少填一项，
 * 有效期已经过去的不能上传。文件内容要与声明的格式一致。requestId 是幂等键。
 */
export async function uploadAsset(
  db: Db,
  store: AssetStore | null,
  actor: Actor,
  raw: unknown,
): Promise<UploadedAsset> {
  requireScope(actor, "content:write");
  const input = parseInput(assetUploadInput, raw);
  const isVideo = isVideoMimeType(input.mimeType);
  const mediaLabel = isVideo ? "视频" : "图片";
  const maxBytes = isVideo ? VIDEO_ASSET_MAX_BYTES : ASSET_MAX_BYTES;
  if (!input.longTerm && !input.licenseValidUntil) {
    throw new DomainError("VALIDATION", "请补齐有效期或明确长期授权");
  }
  // 有效期按上海时间的自然日算：填的这一天到结束都有效，存这一天的最后一刻。
  const day = input.licenseValidUntil ? businessDayRange(input.licenseValidUntil) : null;
  if (input.licenseValidUntil && (!day || day.end <= new Date())) {
    throw new DomainError(
      "LICENSE_INVALID",
      isVideo ? "视频许可已过期，请更换视频。" : "图片许可已过期，请更换图片。",
    );
  }
  const data = decodeBase64(input.dataBase64, maxBytes, mediaLabel);
  if (data.byteLength > maxBytes) {
    throw new DomainError("VALIDATION", `${mediaLabel}不能超过 ${maxBytes / 1024 / 1024} MB`);
  }
  // 只看扩展名不可靠：上传头几个字节必须真的是声明的图片或视频容器。
  if (isVideo ? !matchesVideoMime(data, input.mimeType) : !matchesImageMime(data, input.mimeType)) {
    throw new DomainError("VALIDATION", `文件内容与${mediaLabel}格式不符`);
  }
  if (!store) {
    throw new DomainError("INTERNAL", "服务端还没有配置文件存储，暂时不能上传");
  }
  const size = isVideo ? null : imageSize(data, input.mimeType);

  // 返回给调用方和幂等回查用的同一组字段。
  const view = {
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
  };
  const ownRequest = and(eq(assetTable.requestId, input.requestId), eq(assetTable.ownerId, actor.userId));
  const findOwn = async (tx: Tx): Promise<UploadedAsset | null> => {
    const [row] = await tx.select(view).from(assetTable).where(ownRequest).limit(1);
    return row ?? null;
  };

  try {
    return await db.transaction(async (tx) => {
      const existing = await findOwn(tx);
      if (existing) return existing;
      const catalog = await getEffectiveCatalog(tx);
      const storageKey = `upload/${input.requestId}.${EXT_BY_MIME[input.mimeType]}`;
      const url = await store.put(storageKey, data, input.mimeType);
      const [row] = await tx
        .insert(assetTable)
        .values({
          brandId: catalog.brand.id,
          productId: catalog.product.id,
          kind: isVideo ? "video" : "image",
          ownerId: actor.userId,
          storageKey,
          url,
          mimeType: input.mimeType,
          bytes: data.byteLength,
          width: size?.width ?? null,
          height: size?.height ?? null,
          licenseSource: input.licenseSource,
          licenseType: day ? "dated" : "long_term",
          licenseValidUntil: day ? new Date(day.end.getTime() - 1) : null,
          purpose: ASSET_PURPOSE,
          createdBy: actor.userId,
          requestId: input.requestId,
        })
        .returning(view);
      if (!row) throw new DomainError("INTERNAL", "素材写入失败");
      await writeAudit(tx, {
        actor,
        objectType: "asset",
        objectId: row.id,
        action: "asset.upload",
        requestId: input.requestId,
        metadata: {
          bytes: data.byteLength,
          mimeType: input.mimeType,
          licenseType: row.licenseType,
          purpose: row.purpose,
        },
      });
      return row;
    });
  } catch (error) {
    // 两个相同请求同时到达：先到的已经写入，后到的按幂等返回同一条。
    if (isUniqueViolation(error)) {
      const winner = await db.transaction((tx) => findOwn(tx));
      if (winner) return winner;
      throw new DomainError("CONFLICT", "这个上传请求正在处理，请稍后刷新查看");
    }
    throw error;
  }
}

/** 按存储键找素材，读取上传文件前用来核对归属。查不到返回 null。 */
export async function findAssetByKey(
  tx: Tx,
  storageKey: string,
): Promise<{ ownerId: string | null; mimeType: string } | null> {
  const [row] = await tx
    .select({ ownerId: assetTable.ownerId, mimeType: assetTable.mimeType })
    .from(assetTable)
    .where(eq(assetTable.storageKey, storageKey))
    .limit(1);
  return row ?? null;
}

export async function getSetting<T>(tx: Tx, key: string): Promise<T | null> {
  const [row] = await tx
    .select({ value: appSettingTable.value })
    .from(appSettingTable)
    .where(eq(appSettingTable.key, key));
  return row ? (row.value as T) : null;
}

/** 受控后台修改配置，留痕。 */
export async function setSetting(tx: Tx, actor: Actor, key: string, value: unknown): Promise<void> {
  await tx
    .insert(appSettingTable)
    .values({ key, value, updatedBy: actor.userId, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: appSettingTable.key,
      set: { value, updatedBy: actor.userId, updatedAt: new Date() },
    });
  await writeAudit(tx, {
    actor,
    objectType: "app_setting",
    objectId: key,
    action: "setting.set",
    metadata: { value },
  });
}
