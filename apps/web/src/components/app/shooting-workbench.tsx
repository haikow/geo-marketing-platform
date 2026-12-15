"use client";

// 剪同款拍摄单工作台（支持桌面分镜精排模式 + 手机扫码现场伴随补拍模式 ?mode=shoot）：
// - 参考爆款原片按每个镜头的 [startSec, endSec] 自动区间无限循环对照预览；
// - 每个镜头下方自动展示单镜头切片库 Top-3 相似镜头（带相似度 0.XX，点「一键用它」免重拍）；
// - 手机扫码进入 ?mode=shoot 后直接唤起后置相机录制当前镜头，上传后自动绑定、沉淀进切片库并跳至下一未拍镜头；
// - 全镜头齐套后，一键调用本机 FFmpeg 零 Token 合成「1:1 原款节奏复刻版」+「Remix 混剪变体版」双成片，或导出标准剪映草稿 JSON。

import type {
  AssetClipView,
  AssetView,
  JianYingDraftExportBundle,
  ShootingOrderDetailView,
  ShootingShotView,
  UploadedAsset,
} from "@geo-platform/core";
import {
  type AssetMimeType,
  assetMimeTypes,
  SHOOTING_ORDER_STATUS_LABELS,
  SHOOTING_SHOT_ROLE_LABELS,
  VIRAL_PLATFORM_LABELS,
} from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AppDialog } from "@/components/app/app-dialog";
import { Panel } from "@/components/app/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { api, apiWithProgress, errorMessage, type Jsonified } from "@/lib/api-client";
import { shootingHref, viralHref } from "@/lib/links";
import { encodeQrSvg } from "@/lib/qr-matrix";
import { generateUuid, useRequestKey } from "@/lib/request-key";

type Order = Jsonified<ShootingOrderDetailView>;
type Shot = Jsonified<ShootingShotView>;
type Asset = Jsonified<AssetView>;

function normalizeUploadMime(file: File): AssetMimeType | null {
  if ((assetMimeTypes as readonly string[]).includes(file.type)) {
    return file.type as AssetMimeType;
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return null;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取拍摄文件失败"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

/** 参考原片局部时间段无限循环播放器：严格在 [startSec, endSec] 内循环，方便现场跟拍卡动作节奏。 */
function LoopingSegmentPlayer({
  videoUrl,
  posterUrl,
  startSec,
  endSec,
  autoPlay = false,
  className,
}: {
  videoUrl: string | null;
  posterUrl: string | null;
  startSec: number;
  endSec: number;
  autoPlay?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !videoUrl) return;
    const jumpToStart = () => {
      if (Math.abs(el.currentTime - startSec) > 0.15) {
        el.currentTime = startSec;
      }
      if (autoPlay) {
        el.play().catch(() => undefined);
      }
    };
    if (el.readyState >= 1) jumpToStart();
    el.addEventListener("loadedmetadata", jumpToStart);
    return () => el.removeEventListener("loadedmetadata", jumpToStart);
  }, [autoPlay, startSec, videoUrl]);

  if (!videoUrl) {
    return (
      <div
        className={cn(
          "flex flex-col items-center justify-center rounded-md bg-[#0E1A2B] px-3 py-6 text-center text-xs text-[#B9CAE3]",
          className,
        )}
      >
        {posterUrl ? (
          // biome-ignore lint/performance/noImgElement: 本站登录态鉴权素材图
          <img src={posterUrl} alt="" className="max-h-40 rounded object-contain" />
        ) : (
          <span>
            参考段 {startSec}s – {endSec}s（无参考原片文件，按拍法提示实拍）
          </span>
        )}
      </div>
    );
  }

  return (
    <video
      ref={ref}
      src={videoUrl}
      poster={posterUrl ?? undefined}
      muted
      playsInline
      controls
      autoPlay={autoPlay}
      preload="metadata"
      onTimeUpdate={(e) => {
        const v = e.currentTarget;
        if (v.currentTime >= endSec || v.currentTime < Math.max(0, startSec - 0.25)) {
          v.currentTime = startSec;
          if (!v.paused) v.play().catch(() => undefined);
        }
      }}
      className={cn("w-full rounded-md bg-[#0E1A2B] object-contain", className)}
    />
  );
}

export function ShootingWorkbench({
  initialOrder,
  assets: initialAssets,
  initialShootMode = false,
  canWrite,
}: {
  initialOrder: Order;
  assets: Asset[];
  initialShootMode?: boolean;
  canWrite: boolean;
}) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const synthEpochRef = useRef(0);

  const [order, setOrder] = useState<Order>(initialOrder);
  const [assets, setAssets] = useState<Asset[]>(initialAssets);
  const [shootMode, setShootMode] = useState(initialShootMode);
  const [activeShotIdx, setActiveShotIdx] = useState(() => {
    const firstEmpty = initialOrder.shots.findIndex((s) => !s.boundAssetId);
    return Math.max(firstEmpty, 0);
  });
  const [showQrModal, setShowQrModal] = useState(false);
  const [originInput, setOriginInput] = useState("");
  const [createDraftOnSynth, setCreateDraftOnSynth] = useState(true);
  const [saveToClipLibrary, setSaveToClipLibrary] = useState(true);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOrder(initialOrder);
  }, [initialOrder]);

  useEffect(() => {
    if (typeof window !== "undefined" && !originInput) {
      setOriginInput(window.location.origin);
    }
  }, [originInput]);

  const mobileCompanionUrl = useMemo(() => {
    const base = (originInput.trim() || "http://localhost:3000").replace(/\/+$/, "");
    return `${base}${shootingHref(order.id, true)}`;
  }, [order.id, originInput]);

  const qrSvg = useMemo(
    () => (showQrModal ? encodeQrSvg(mobileCompanionUrl) : null),
    [mobileCompanionUrl, showQrModal],
  );

  const allShotsFilled = order.shots.length > 0 && order.filledShotCount === order.shotCount;

  async function patchShot(shotId: string, body: Record<string, unknown>, label = "shot") {
    if (!canWrite || pending) return;
    setPending(`${label}:${shotId}`);
    setError(null);
    try {
      const updated = await api<Order>(`/api/v1/shooting-orders/${order.id}/shots/${shotId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setOrder(updated);
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function autoFillRecommendedClips() {
    if (!canWrite || pending) return;
    const candidates = order.shots.filter((s) => !s.boundAssetId && s.recommendedClips.length > 0);
    if (candidates.length === 0) {
      toast.info("没有可自动填入相似切片的空镜头");
      return;
    }
    setPending("autofill");
    setError(null);
    try {
      let latest = order;
      for (const shot of candidates) {
        const top = shot.recommendedClips[0];
        if (!top) continue;
        latest = await api<Order>(`/api/v1/shooting-orders/${order.id}/shots/${shot.id}`, {
          method: "PATCH",
          body: JSON.stringify({ boundClipId: top.clipId }),
        });
      }
      setOrder(latest);
      toast.success(`已为 ${candidates.length} 个镜头自动绑定最相似切片`);
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function handleCaptureOrUpload(shot: Shot, file: File) {
    if (!canWrite || pending) return;
    const mimeType = normalizeUploadMime(file);
    if (!mimeType) {
      setError("仅支持 MP4 / MOV / WebM 视频或 JPG / PNG / WebP 图片");
      return;
    }
    setPending(`upload:${shot.id}`);
    setUploadProgress(0.02);
    setError(null);
    try {
      const dataBase64 = await fileToBase64(file);
      const uploadReqId = generateUuid();
      const uploaded = await apiWithProgress<Jsonified<UploadedAsset>>(
        "/api/v1/assets",
        {
          requestId: uploadReqId,
          fileName: file.name || `shot-${shot.shotNo}.mp4`,
          mimeType,
          dataBase64,
          licenseSource: `拍摄单实拍 · ${order.title.slice(0, 40)} #${shot.shotNo}`,
          longTerm: true,
        },
        (frac) => setUploadProgress(frac),
      );
      setAssets((prev) => [uploaded, ...prev.filter((a) => a.id !== uploaded.id)]);

      let createdClipId: string | null = null;
      if (saveToClipLibrary) {
        const clip = await api<Jsonified<AssetClipView>>("/api/v1/asset-clips", {
          method: "POST",
          body: JSON.stringify({
            requestId: generateUuid(),
            assetId: uploaded.id,
            title: `${order.title.slice(0, 32)} · 镜头#${shot.shotNo} ${SHOOTING_SHOT_ROLE_LABELS[shot.role]}`,
            sceneDesc: shot.shootInstruction,
            role: shot.role,
            tags: [SHOOTING_SHOT_ROLE_LABELS[shot.role], "实拍沉淀"],
            startSec: 0,
            endSec: Math.max(1.5, shot.minShootSec),
          }),
        }).catch(() => null);
        createdClipId = clip?.id ?? null;
      }

      const updated = await api<Order>(`/api/v1/shooting-orders/${order.id}/shots/${shot.id}`, {
        method: "PATCH",
        body: JSON.stringify(createdClipId ? { boundClipId: createdClipId } : { boundAssetId: uploaded.id }),
      });
      setOrder(updated);
      toast.success(`镜头 #${shot.shotNo} 已上传绑定${createdClipId ? "并入库单镜头切片池" : ""}`);

      // 手机伴随补拍模式下自动跳到下一个未拍镜头
      const nextEmpty = updated.shots.findIndex((s, idx) => idx > shot.shotNo - 1 && !s.boundAssetId);
      const anyEmpty = updated.shots.findIndex((s) => !s.boundAssetId);
      if (nextEmpty >= 0) setActiveShotIdx(nextEmpty);
      else if (anyEmpty >= 0) setActiveShotIdx(anyEmpty);
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setUploadProgress(null);
      setPending(null);
    }
  }

  async function runDualSynthesize() {
    if (!canWrite || !allShotsFilled || pending) return;
    setPending("synthesize");
    setError(null);
    try {
      const requestId = requestKey({
        kind: "synthesize-shooting-order",
        orderId: order.id,
        createContentDraft: createDraftOnSynth,
        epoch: synthEpochRef.current,
      });
      const updated = await api<Order>(`/api/v1/shooting-orders/${order.id}/synthesize`, {
        method: "POST",
        body: JSON.stringify({
          requestId,
          createContentDraft: createDraftOnSynth,
        }),
      });
      synthEpochRef.current += 1;
      setOrder(updated);
      toast.success("FFmpeg 已完成 1:1 原款复刻版 + Remix 混剪版双成片零 Token 合成！");
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function downloadJianYingDraft() {
    if (pending) return;
    setPending("jianying");
    setError(null);
    try {
      const bundle = await api<Jsonified<JianYingDraftExportBundle>>(
        `/api/v1/shooting-orders/${order.id}/jianying-draft`,
      );
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = bundle.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success("已导出剪映专业版草稿工程 JSON");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  const activeShot = order.shots[activeShotIdx] ?? order.shots[0] ?? null;

  return (
    <div className="flex flex-col gap-5">
      {/* 顶栏操作区 */}
      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link href="/shooting" className="text-xs text-[#095DC2] hover:underline">
                ← 返回拍摄单列表
              </Link>
              <Badge className="bg-[#EAF3FF] text-[#165BD5]">
                {SHOOTING_ORDER_STATUS_LABELS[order.status]}
              </Badge>
              <span className="text-xs text-muted-foreground tabular-nums">
                已就绪 {order.filledShotCount} / {order.shotCount} 镜 · 总长 {order.totalDurationSec}s
              </span>
            </div>
            <h1 className="mt-1 text-xl font-bold text-[#182D4B]">{order.title}</h1>
            {order.referenceViral ? (
              <p className="mt-0.5 text-xs text-[#516582]">
                节奏参考：
                <Link
                  href={viralHref(order.referenceViral.id)}
                  className="ml-1 font-medium text-[#095DC2] hover:underline"
                >
                  {VIRAL_PLATFORM_LABELS[order.referenceViral.platform]} @{order.referenceViral.ownerUsername}
                </Link>
                {" · "}
                {order.referenceViral.caption.slice(0, 68)}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={shootMode ? "default" : "outline"}
              onClick={() => setShootMode((v) => !v)}
            >
              {shootMode ? "🖥 切回桌面分镜台" : "📱 手机现场补拍视图"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setShowQrModal(true)}>
              📷 手机扫码跟拍
            </Button>
            {canWrite ? (
              <Button
                size="sm"
                variant="outline"
                onClick={autoFillRecommendedClips}
                disabled={pending !== null}
              >
                {pending === "autofill" ? "正在匹配…" : "⚡ 一键填入最相似切片"}
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={downloadJianYingDraft} disabled={pending !== null}>
              {pending === "jianying" ? "正在导出…" : "📥 导出剪映草稿 JSON"}
            </Button>
          </div>
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-sm text-[#BF2930]">
            {error}
          </p>
        ) : null}
      </Panel>

      {/* 双版成片合成与对照预览区 */}
      <Panel
        title="🎬 本机 FFmpeg 零 Token 双版成片合成（1:1 原款节奏复刻版 + Remix 混剪变体版）"
        description="全部镜头绑定授权素材后即可一键合成：自动掐头去尾截取每段实拍最稳的中间帧、统一 1080×1920 30fps + 叠加高清字幕胶囊，一次产出两支不同剪辑节奏的授权成片。"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[#284469]">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={createDraftOnSynth}
                onChange={(e) => setCreateDraftOnSynth(e.target.checked)}
                className="accent-[#1677FF]"
              />
              合成后同步新建挂载成片的“待确认”短视频稿件
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={saveToClipLibrary}
                onChange={(e) => setSaveToClipLibrary(e.target.checked)}
                className="accent-[#1677FF]"
              />
              新上传的实拍镜头自动沉淀入单镜头切片库供下次复用
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {order.contentId ? (
              <Button
                variant="outline"
                render={<Link href={`/contents/${order.contentId}`} />}
                nativeButton={false}
              >
                去确认并发布关联稿件 →
              </Button>
            ) : null}
            {canWrite ? (
              <Button onClick={runDualSynthesize} disabled={!allShotsFilled || pending !== null}>
                {pending === "synthesize"
                  ? "FFmpeg 正在合成双版 MP4…"
                  : allShotsFilled
                    ? "🎬 一键合成双版成片（原款 + Remix）"
                    : `还差 ${order.shotCount - order.filledShotCount} 个镜头待绑定`}
              </Button>
            ) : null}
          </div>
        </div>

        {order.originalAsset || order.remixAsset ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {order.originalAsset ? (
              <div className="rounded-lg border border-[#B8D4F8] bg-[#F5F9FF] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-bold text-[#0F2747]">
                    版本 A · 1:1 原款节奏复刻版（素材 #{order.originalAsset.serial}）
                  </span>
                  <a
                    href={order.originalAsset.url}
                    download={`original_${order.id.slice(0, 8)}.mp4`}
                    className="text-xs font-medium text-[#095DC2] hover:underline"
                  >
                    下载 MP4
                  </a>
                </div>
                {/* biome-ignore lint/a11y/useMediaCaption: 合成视频画面已内置烧录字幕 */}
                <video
                  src={order.originalAsset.url}
                  controls
                  playsInline
                  preload="metadata"
                  className="mx-auto max-h-[420px] rounded-md bg-black"
                />
              </div>
            ) : null}

            {order.remixAsset ? (
              <div className="rounded-lg border border-[#A5DFC4] bg-[#F2FBF6] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-bold text-[#0E5438]">
                    版本 B · Remix 中段混剪变体版（素材 #{order.remixAsset.serial}）
                  </span>
                  <a
                    href={order.remixAsset.url}
                    download={`remix_${order.id.slice(0, 8)}.mp4`}
                    className="text-xs font-medium text-[#146B49] hover:underline"
                  >
                    下载 MP4
                  </a>
                </div>
                {/* biome-ignore lint/a11y/useMediaCaption: 合成视频画面已内置烧录字幕 */}
                <video
                  src={order.remixAsset.url}
                  controls
                  playsInline
                  preload="metadata"
                  className="mx-auto max-h-[420px] rounded-md bg-black"
                />
              </div>
            ) : null}
          </div>
        ) : null}
      </Panel>

      {/* 模式一：手机伴随补拍页（?mode=shoot） */}
      {shootMode && activeShot ? (
        <Panel
          title={`📱 现场伴随补拍 · 镜头 #${activeShot.shotNo} / ${order.shotCount}（${SHOOTING_SHOT_ROLE_LABELS[activeShot.role]}）`}
          description="上方无限循环播放原爆款对应 2~4 秒片段；照着动作提示拍一段至少够时长的视频，上传后自动跳至下一镜。"
        >
          <div className="mb-3 flex flex-wrap gap-1.5">
            {order.shots.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveShotIdx(idx)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-semibold tabular-nums",
                  idx === activeShotIdx
                    ? "border-[#1677FF] bg-[#1677FF] text-white"
                    : s.boundAssetId
                      ? "border-[#9AD7B8] bg-[#E8F7F0] text-[#146B49]"
                      : "border-[#D3E0F0] bg-[#F7FAFF] text-[#284469]",
                )}
              >
                #{s.shotNo} {s.boundAssetId ? "✅" : "待拍"}
              </button>
            ))}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="mb-1.5 text-xs font-semibold text-[#516582]">
                原片参考循环段（{activeShot.startSec}s – {activeShot.endSec}s）：
              </p>
              <LoopingSegmentPlayer
                key={activeShot.id}
                videoUrl={order.referenceViral?.videoUrl ?? null}
                posterUrl={order.referenceViral?.coverUrl ?? null}
                startSec={activeShot.startSec}
                endSec={activeShot.endSec}
                autoPlay
                className="max-h-[380px]"
              />
              <p className="mt-2 text-xs text-[#516582]">{activeShot.referenceDesc}</p>
            </div>

            <div className="flex flex-col justify-between gap-3 rounded-lg border border-[#DCE7F5] bg-[#F8FBFF] p-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <Badge className="bg-[#FFF4EC] text-[#B93800]">至少录制 {activeShot.minShootSec} 秒</Badge>
                  <span className="text-xs text-muted-foreground">
                    成片截取中间最稳的 {activeShot.durationSec} 秒
                  </span>
                </div>
                <p className="text-base font-bold leading-snug text-[#182D4B]">
                  {activeShot.shootInstruction}
                </p>
                <p className="rounded bg-white px-2.5 py-1.5 text-xs text-[#284469]">
                  屏幕字幕：{activeShot.subtitleText || "（无字幕）"}
                </p>

                {activeShot.boundAssetUrl ? (
                  <div className="mt-1">
                    <p className="mb-1 text-xs font-semibold text-[#146B49]">✅ 当前已绑定我方实拍素材：</p>
                    {activeShot.boundAssetKind === "video" ? (
                      // biome-ignore lint/a11y/useMediaCaption: 现场刚拍的无字幕原片预览
                      <video
                        src={activeShot.boundAssetUrl}
                        controls
                        playsInline
                        className="max-h-48 w-full rounded bg-black object-contain"
                      />
                    ) : (
                      // biome-ignore lint/performance/noImgElement: 本站登录态鉴权素材图
                      <img
                        src={activeShot.boundAssetUrl}
                        alt=""
                        className="max-h-48 w-full rounded object-contain"
                      />
                    )}
                  </div>
                ) : null}
              </div>

              {canWrite ? (
                <div className="flex flex-col gap-2">
                  <label
                    className={cn(
                      "flex h-12 cursor-pointer items-center justify-center rounded-lg bg-[#E5484D] px-4 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#C9363B]",
                      pending !== null && "pointer-events-none opacity-60",
                    )}
                  >
                    <input
                      type="file"
                      accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,image/webp"
                      capture="environment"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.currentTarget.value = "";
                        if (file) void handleCaptureOrUpload(activeShot, file);
                      }}
                    />
                    {pending === `upload:${activeShot.id}`
                      ? `正在上传绑定 (${Math.round((uploadProgress ?? 0) * 100)}%)…`
                      : activeShot.boundAssetId
                        ? "📹 重拍 / 替换这个镜头"
                        : `📹 拍这个镜头（至少 ${activeShot.minShootSec} 秒）`}
                  </label>

                  {activeShot.recommendedClips.length > 0 ? (
                    <div className="rounded border border-[#DCE7F5] bg-white p-2">
                      <p className="mb-1 text-[11px] font-semibold text-[#284469]">
                        或直接复用切片库里的相近历史镜头：
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {activeShot.recommendedClips.map((rec) => (
                          <Button
                            key={rec.clipId}
                            size="sm"
                            variant="outline"
                            disabled={pending !== null}
                            onClick={() => void patchShot(activeShot.id, { boundClipId: rec.clipId })}
                          >
                            用「{rec.title.slice(0, 14)}」({rec.similarity})
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </Panel>
      ) : (
        /* 模式二：桌面完整分镜台 */
        <>
          <Panel title="📦 拍摄前道具与场景准备清单">
            <ul className="grid gap-2 text-sm text-[#182D4B] sm:grid-cols-2">
              {order.propsChecklist.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-2 rounded-md border border-[#E6EEF8] bg-[#F8FBFF] px-3 py-2"
                >
                  <span className="text-[#1677FF]">☑</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            {order.bgmNote ? (
              <p className="mt-2.5 text-xs text-[#516582]">🎵 配乐与收音建议：{order.bgmNote}</p>
            ) : null}
          </Panel>

          <div className="flex flex-col gap-4">
            {order.shots.map((shot) => (
              <DesktopShotCard
                key={shot.id}
                shot={shot}
                referenceVideoUrl={order.referenceViral?.videoUrl ?? null}
                referenceCoverUrl={order.referenceViral?.coverUrl ?? null}
                assets={assets}
                canWrite={canWrite}
                busy={pending !== null}
                uploadingThis={pending === `upload:${shot.id}`}
                uploadProgress={uploadProgress}
                onPatch={(body) => void patchShot(shot.id, body)}
                onUploadFile={(file) => void handleCaptureOrUpload(shot, file)}
              />
            ))}
          </div>
        </>
      )}

      {/* 手机扫码伴随补拍弹窗 */}
      <AppDialog
        open={showQrModal}
        onOpenChange={setShowQrModal}
        title="📱 手机扫码进入现场伴随补拍页"
        className="sm:max-w-[460px]"
        footer={
          <Button variant="outline" onClick={() => setShowQrModal(false)}>
            关闭
          </Button>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-xs leading-relaxed text-[#516582]">
            保持手机与电脑处于同一局域网（如地址为 localhost，请将其改为本机局域网 IP 如{" "}
            <code className="rounded bg-[#EFF4FA] px-1">http://192.168.x.x:3000</code>
            ），扫码即可边看原片 2~4 秒局部循环边拍实拍镜头。
          </p>
          <Input
            value={originInput}
            onChange={(e) => setOriginInput(e.target.value)}
            placeholder="http://192.168.1.x:3000"
            spellCheck={false}
            className="h-9 text-xs"
          />
          {qrSvg ? (
            <div
              className="mx-auto size-52 rounded-lg border border-[#DCE7F5] bg-white p-3"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: 本站纯数学矩阵编码出的离线无脚本 SVG 二维码
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
          ) : null}
          <p className="break-all rounded bg-[#F7FAFF] p-2 text-center text-xs text-[#095DC2]">
            {mobileCompanionUrl}
          </p>
        </div>
      </AppDialog>
    </div>
  );
}

function DesktopShotCard({
  shot,
  referenceVideoUrl,
  referenceCoverUrl,
  assets,
  canWrite,
  busy,
  uploadingThis,
  uploadProgress,
  onPatch,
  onUploadFile,
}: {
  shot: Shot;
  referenceVideoUrl: string | null;
  referenceCoverUrl: string | null;
  assets: Asset[];
  canWrite: boolean;
  busy: boolean;
  uploadingThis: boolean;
  uploadProgress: number | null;
  onPatch: (body: Record<string, unknown>) => void;
  onUploadFile: (file: File) => void;
}) {
  const [instruction, setInstruction] = useState(shot.shootInstruction);
  const [subtitle, setSubtitle] = useState(shot.subtitleText);

  useEffect(() => {
    setInstruction(shot.shootInstruction);
    setSubtitle(shot.subtitleText);
  }, [shot.shootInstruction, shot.subtitleText]);

  const textDirty = instruction !== shot.shootInstruction || subtitle !== shot.subtitleText;

  return (
    <Panel>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#E6EEF8] pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-[#0F2747] px-2.5 py-0.5 text-xs font-bold text-white tabular-nums">
            镜头 #{shot.shotNo}
          </span>
          <Badge className="bg-[#EAF3FF] text-[#165BD5]">{SHOOTING_SHOT_ROLE_LABELS[shot.role]}</Badge>
          <span className="text-xs text-[#516582] tabular-nums">
            原片时间轴 {shot.startSec}s – {shot.endSec}s（成片占 {shot.durationSec}s · 建议至少拍{" "}
            <strong className="text-[#B93800]">{shot.minShootSec}s</strong>）
          </span>
        </div>
        <span
          className={cn(
            "rounded-full px-2.5 py-0.5 text-xs font-semibold",
            shot.boundAssetId ? "bg-[#E8F7F0] text-[#146B49]" : "bg-[#FFF4EC] text-[#B93800]",
          )}
        >
          {shot.boundAssetId
            ? `✅ 已绑定${shot.boundClipTitle ? `切片「${shot.boundClipTitle.slice(0, 18)}」` : "授权素材"}`
            : "⏳ 待实拍或选用切片"}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,3.2fr)_minmax(0,4.5fr)_minmax(0,4.3fr)]">
        {/* 左栏：原片局部循环对照 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold text-[#516582]">原爆款局部循环参考（仅对照节奏）：</span>
          <LoopingSegmentPlayer
            videoUrl={referenceVideoUrl}
            posterUrl={referenceCoverUrl}
            startSec={shot.startSec}
            endSec={shot.endSec}
            className="max-h-56"
          />
          <p className="text-xs leading-snug text-[#516582]">{shot.referenceDesc}</p>
        </div>

        {/* 中栏：我方硬件替换拍法与屏幕字幕 */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`shot-inst-${shot.id}`} className="text-xs font-semibold text-[#284469]">
              我方硬件替换拍法指引
            </label>
            <Textarea
              id={`shot-inst-${shot.id}`}
              rows={3}
              value={instruction}
              disabled={!canWrite || busy}
              onChange={(e) => setInstruction(e.target.value)}
              className="text-xs leading-relaxed"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`shot-sub-${shot.id}`} className="text-xs font-semibold text-[#284469]">
              该镜屏幕烧录花字 / 口播句
            </label>
            <Input
              id={`shot-sub-${shot.id}`}
              value={subtitle}
              disabled={!canWrite || busy}
              onChange={(e) => setSubtitle(e.target.value)}
              className="h-8 text-xs"
            />
          </div>
          {canWrite && textDirty ? (
            <div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  onPatch({
                    shootInstruction: instruction.trim(),
                    subtitleText: subtitle.trim(),
                  })
                }
              >
                保存拍法与字幕修改
              </Button>
            </div>
          ) : null}
        </div>

        {/* 右栏：已绑定的授权素材 / 相似切片一键复用 / 直接上传 */}
        <div className="flex flex-col gap-2.5 rounded-lg border border-[#DCE7F5] bg-[#F8FBFF] p-3">
          {shot.boundAssetUrl ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#146B49]">我方授权实拍画面：</span>
                {canWrite ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onPatch({ boundAssetId: null, boundClipId: null })}
                    className="text-xs text-[#BF2930] hover:underline"
                  >
                    解绑重选
                  </button>
                ) : null}
              </div>
              {shot.boundAssetKind === "video" ? (
                // biome-ignore lint/a11y/useMediaCaption: 硬件无声动作切片预览
                <video
                  src={shot.boundAssetUrl}
                  controls
                  playsInline
                  preload="metadata"
                  className="max-h-40 w-full rounded bg-black object-contain"
                />
              ) : (
                // biome-ignore lint/performance/noImgElement: 本站登录态鉴权素材图
                <img
                  src={shot.boundAssetUrl}
                  alt=""
                  className="max-h-40 w-full rounded bg-black/5 object-contain"
                />
              )}
            </div>
          ) : null}

          {canWrite && shot.recommendedClips.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-[#182D4B]">
                🎯 切片库相近镜头推荐（免重拍复用）：
              </span>
              {shot.recommendedClips.map((rec) => (
                <div
                  key={rec.clipId}
                  className="flex items-center justify-between gap-2 rounded border border-[#DCE7F5] bg-white px-2.5 py-1.5 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#182D4B]">{rec.title}</p>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      相似度 <strong className="text-[#165BD5]">{rec.similarity}</strong> · {rec.durationSec}s
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={shot.boundClipId === rec.clipId ? "default" : "outline"}
                    disabled={busy}
                    onClick={() => onPatch({ boundClipId: rec.clipId })}
                  >
                    {shot.boundClipId === rec.clipId ? "已选用" : "用它"}
                  </Button>
                </div>
              ))}
            </div>
          ) : null}

          {canWrite ? (
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
              <label
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center rounded-md bg-[#1677FF] px-3 text-xs font-medium text-white hover:bg-[#095DC2]",
                  busy && "pointer-events-none opacity-60",
                )}
              >
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.currentTarget.value = "";
                    if (file) onUploadFile(file);
                  }}
                />
                {uploadingThis
                  ? `上传中 ${Math.round((uploadProgress ?? 0) * 100)}%…`
                  : "📹 上传实拍视频/图片"}
              </label>

              {assets.length > 0 ? (
                <Select
                  value={shot.boundAssetId ?? ""}
                  disabled={busy}
                  onChange={(e) => {
                    const val = e.target.value;
                    onPatch({ boundAssetId: val || null, boundClipId: null });
                  }}
                  className="h-8 flex-1 text-xs"
                >
                  <option value="">或从授权素材库选择…</option>
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      #{a.serial} ({a.kind === "video" ? "视频" : "图片"}) {a.licenseSource.slice(0, 18)}
                    </option>
                  ))}
                </Select>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Panel>
  );
}
