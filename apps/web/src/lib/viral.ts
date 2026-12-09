// 爆款库和达人库里展示用的小工具：帖子形式的中文名、很大的互动数、视频时长。

import { VIRAL_POST_TYPE_LABELS } from "@geo-platform/shared";

/** 帖子的形式。采集工具给了不认识的形式时原样显示。 */
export function viralTypeLabel(postType: string): string {
  return (VIRAL_POST_TYPE_LABELS as Record<string, string>)[postType] ?? postType;
}

/** 互动数这类很大的数用“万”“亿”作单位（例：12.2万）；采集不到的显示「—」，不显示成 0。 */
export function formatCompact(value: number | null): string {
  if (value === null) return "—";
  return new Intl.NumberFormat("zh-CN", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

/** 视频时长：一分半写成 1:30；采集不到时为空串。 */
export function viralDuration(ms: number | null): string {
  if (ms === null || ms <= 0) return "";
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
