"use client";

// 拍摄单首页交互组件：新建空白分镜拍摄单、登记单镜头授权切片、把长实拍视频按镜头自动切分成 2~8 秒单镜头切片库。

import type { AssetClipView, AssetView, ShootingOrderDetailView } from "@geo-platform/core";
import { SHOOTING_SHOT_ROLE_LABELS, type ShootingShotRole, shootingShotRoles } from "@geo-platform/shared";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Panel } from "@/components/app/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { shootingHref } from "@/lib/links";
import { useRequestKey } from "@/lib/request-key";

type Asset = Jsonified<AssetView>;
type Clip = Jsonified<AssetClipView>;

export function CreateBlankShootingOrderButton({ canWrite }: { canWrite: boolean }) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const epochRef = useRef(0);
  const [pending, setPending] = useState(false);

  if (!canWrite) return null;

  async function createBlank() {
    if (pending) return;
    setPending(true);
    try {
      const requestId = requestKey({ kind: "blank-shooting-order", epoch: epochRef.current });
      const created = await api<Jsonified<ShootingOrderDetailView>>("/api/v1/shooting-orders", {
        method: "POST",
        body: JSON.stringify({ requestId }),
      });
      epochRef.current += 1;
      toast.success(`已新建分镜实拍单（共 ${created.shots.length} 镜）`);
      router.push(shootingHref(created.id));
    } catch (failure) {
      toast.error(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }

  return (
    <Button onClick={createBlank} disabled={pending}>
      {pending ? "正在创建…" : "+ 新建标准分镜实拍单"}
    </Button>
  );
}

export function AssetClipsLibraryPanel({
  initialClips,
  assets,
  canWrite,
}: {
  initialClips: Clip[];
  assets: Asset[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const requestKey = useRequestKey();
  const epochRef = useRef(0);

  const [clips, setClips] = useState<Clip[]>(initialClips);
  const [selectedAssetId, setSelectedAssetId] = useState(assets[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [sceneDesc, setSceneDesc] = useState("");
  const [role, setRole] = useState<ShootingShotRole>("product_demo");
  const [tagsText, setTagsText] = useState("");
  const [pending, setPending] = useState<"create" | "slice" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedAsset = assets.find((a) => a.id === selectedAssetId) ?? null;

  async function createClip() {
    if (!canWrite || !selectedAssetId || !title.trim() || pending) return;
    setPending("create");
    setError(null);
    try {
      const tags = tagsText
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10);
      const requestId = requestKey({
        kind: "create-asset-clip",
        assetId: selectedAssetId,
        title: title.trim(),
        epoch: epochRef.current,
      });
      const created = await api<Clip>("/api/v1/asset-clips", {
        method: "POST",
        body: JSON.stringify({
          requestId,
          assetId: selectedAssetId,
          title: title.trim(),
          sceneDesc: sceneDesc.trim(),
          role,
          tags,
        }),
      });
      epochRef.current += 1;
      setClips((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      setTitle("");
      setSceneDesc("");
      setTagsText("");
      toast.success(`已登记单镜头切片「${created.title}」`);
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  async function autoSliceVideo() {
    if (!canWrite || !selectedAsset || selectedAsset.kind !== "video" || pending) return;
    setPending("slice");
    setError(null);
    try {
      const tags = tagsText
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 8);
      const requestId = requestKey({
        kind: "auto-slice-clips",
        assetId: selectedAsset.id,
        epoch: epochRef.current,
      });
      const sliced = await api<Clip[]>("/api/v1/asset-clips/auto-slice", {
        method: "POST",
        body: JSON.stringify({
          requestId,
          assetId: selectedAsset.id,
          titlePrefix: title.trim(),
          defaultTags: tags,
        }),
      });
      epochRef.current += 1;
      setClips((prev) => {
        const seen = new Set(sliced.map((c) => c.id));
        return [...sliced, ...prev.filter((c) => !seen.has(c.id))];
      });
      toast.success(`FFmpeg 已将该视频自动切分为 ${sliced.length} 条单镜头切片`);
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  }

  return (
    <Panel
      title={`🎞 单镜头授权切片素材库（${clips.length}）`}
      description="按 2~8 秒单镜头粒度沉淀我方硬件实拍切片（特写、佩戴、会议桌面、手机联动）。新建剪同款拍摄单时，系统会自动按语义与角色相似度推荐历史切片免重拍复用。"
    >
      {canWrite && assets.length > 0 ? (
        <div className="mb-4 rounded-lg border border-[#DCE7F5] bg-[#F8FBFF] p-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1">
              <label htmlFor="clip-asset" className="text-xs font-medium text-[#284469]">
                选择已获授权的视频或图片素材
              </label>
              <Select
                id="clip-asset"
                value={selectedAssetId}
                onChange={(e) => setSelectedAssetId(e.target.value)}
              >
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    #{a.serial} · {a.kind === "video" ? "视频" : "图片"} · {a.licenseSource.slice(0, 22)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="clip-role" className="text-xs font-medium text-[#284469]">
                镜头角色定位
              </label>
              <Select
                id="clip-role"
                value={role}
                onChange={(e) => setRole(e.target.value as ShootingShotRole)}
              >
                {shootingShotRoles.map((r) => (
                  <option key={r} value={r}>
                    {SHOOTING_SHOT_ROLE_LABELS[r]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="clip-title" className="text-xs font-medium text-[#284469]">
                切片名称（或自动切分前缀）
              </label>
              <Input
                id="clip-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="如：自然光胸前轻触吊坠特写"
                className="h-9"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="clip-tags" className="text-xs font-medium text-[#284469]">
                特征标签（空格或逗号分隔）
              </label>
              <Input
                id="clip-tags"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="佩戴, 第一视角, 通勤, 特写"
                className="h-9"
              />
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
            <Input
              value={sceneDesc}
              onChange={(e) => setSceneDesc(e.target.value)}
              placeholder="补充画面动作与景别描述（有助于提高拍摄单自动相似度匹配准确率）"
              className="h-9 min-w-[220px] flex-1"
            />
            <Button
              type="button"
              onClick={createClip}
              disabled={pending !== null || !selectedAssetId || !title.trim()}
            >
              {pending === "create" ? "正在登记…" : "登记单镜头切片"}
            </Button>
            {selectedAsset?.kind === "video" ? (
              <Button
                type="button"
                variant="outline"
                onClick={autoSliceVideo}
                disabled={pending !== null}
                className="border-[#1677FF] text-[#095DC2]"
              >
                {pending === "slice" ? "FFmpeg 正在切分…" : "✂ FFmpeg 自动按画面切成多镜头"}
              </Button>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="mt-2 text-xs text-[#BF2930]">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}

      {clips.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#CCD9E9] py-10 text-center text-sm text-muted-foreground">
          切片库还是空的。从上方选择一段已上传的授权实拍视频或产品图登记切片，或在拍摄单里用手机扫码实拍后自动沉淀。
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {clips.map((clip) => (
            <div
              key={clip.id}
              className="flex flex-col overflow-hidden rounded-lg border border-[#DCE7F5] bg-white"
            >
              <div className="relative aspect-video bg-[#0E1A2B]">
                {clip.assetKind === "video" ? (
                  <video
                    src={`${clip.assetUrl}#t=${clip.startSec},${clip.endSec}`}
                    muted
                    playsInline
                    preload="metadata"
                    controls
                    className="size-full object-cover"
                  />
                ) : (
                  // biome-ignore lint/performance/noImgElement: 本站登录态鉴权素材图
                  <img src={clip.assetUrl} alt="" className="size-full object-cover" />
                )}
                <span className="absolute top-1.5 left-1.5 rounded bg-[#0F2747]/85 px-2 py-0.5 text-[11px] font-medium text-white">
                  {SHOOTING_SHOT_ROLE_LABELS[clip.role]}
                </span>
                <span className="absolute right-1.5 bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white tabular-nums">
                  {clip.durationSec}s
                </span>
              </div>
              <div className="flex flex-1 flex-col gap-1 p-2.5">
                <p className="line-clamp-1 text-sm font-semibold text-[#182D4B]">{clip.title}</p>
                {clip.sceneDesc ? (
                  <p className="line-clamp-2 text-xs text-[#516582]">{clip.sceneDesc}</p>
                ) : null}
                {clip.tags.length > 0 ? (
                  <div className="mt-auto flex flex-wrap gap-1 pt-1">
                    {clip.tags.slice(0, 4).map((t) => (
                      <Badge key={t} className="bg-[#EEF4FB] text-[11px] text-[#284469]">
                        {t}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
