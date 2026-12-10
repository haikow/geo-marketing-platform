"use client";

// 稿件快照（交互原型 03.03 历史回查）：回查某个版本当时的图文和确认记录，只读。

import type { VersionSnapshot } from "@geo-platform/core";
import { isVideoMimeType, VERSION_STATUS_LABELS } from "@geo-platform/shared";
import { useEffect, useState } from "react";
import { AppDialog } from "@/components/app/app-dialog";
import { Button } from "@/components/ui/button";
import { api, errorMessage, type Jsonified } from "@/lib/api-client";
import { formatStamp } from "@/lib/format";

interface VersionSnapshotDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contentId: string;
  /** 要查看的版本；没有选中的版本时弹窗不显示内容 */
  version: { id: string; versionNo: number } | null;
}

export function VersionSnapshotDialog({
  open,
  onOpenChange,
  contentId,
  version,
}: VersionSnapshotDialogProps) {
  const [snapshot, setSnapshot] = useState<Jsonified<VersionSnapshot> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !version) return;
    let cancelled = false;
    setSnapshot(null);
    setError(null);
    api<Jsonified<VersionSnapshot>>(`/api/v1/contents/${contentId}/versions/${version.id}`)
      .then((result) => {
        if (!cancelled) setSnapshot(result);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [open, contentId, version]);

  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={`稿件快照 · v${version?.versionNo ?? ""}`}
      footerLeft={
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          取消
        </Button>
      }
    >
      {error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : !snapshot ? (
        <p className="text-sm text-muted-foreground">正在读取…</p>
      ) : (
        <>
          {snapshot.title ? <p className="text-base font-bold">{snapshot.title}</p> : null}
          <p className="whitespace-pre-wrap text-sm">{snapshot.body}</p>
          {snapshot.hashtags.length > 0 ? (
            <p className="text-sm text-muted-foreground">{snapshot.hashtags.join(" ")}</p>
          ) : null}
          {snapshot.assets.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {snapshot.assets.map((asset) =>
                asset.kind === "video" || isVideoMimeType(asset.mimeType) ? (
                  // biome-ignore lint/a11y/useMediaCaption: 授权成片视频预览
                  <video
                    key={asset.id}
                    src={asset.url}
                    controls
                    preload="metadata"
                    className="h-24 w-36 rounded-md border bg-black object-cover"
                  />
                ) : (
                  // biome-ignore lint/performance/noImgElement: 素材图来自本站，尺寸不固定
                  <img
                    key={asset.id}
                    src={asset.url}
                    alt=""
                    className="size-20 rounded-md border object-cover"
                  />
                ),
              )}
            </div>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {/* 已确认的版本显示确认的时间；没确认过的显示它自己的状态。 */}
            {snapshot.confirmation
              ? `${formatStamp(snapshot.confirmation.at)} · 已确认 · 核验清单通过`
              : `${formatStamp(snapshot.createdAt)} · ${VERSION_STATUS_LABELS[snapshot.status]}`}
          </p>
        </>
      )}
    </AppDialog>
  );
}
