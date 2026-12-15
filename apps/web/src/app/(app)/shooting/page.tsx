// 拍摄单与单镜头切片素材库总览页：查看所有剪同款拍摄单进度、管理单镜头实拍切片库。

import { getCore, isDomainError } from "@geo-platform/core";
import {
  SHOOTING_ORDER_STATUS_LABELS,
  type ShootingOrderStatus,
  shootingOrderStatuses,
} from "@geo-platform/shared";
import { cn } from "cn";
import Link from "next/link";
import { Notice } from "@/components/app/notice";
import { PageHeader } from "@/components/app/page-header";
import { Panel } from "@/components/app/panel";
import {
  AssetClipsLibraryPanel,
  CreateBlankShootingOrderButton,
} from "@/components/app/shooting-index-client";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { shootingHref } from "@/lib/links";
import { jsonify, listAssetsFor, requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "拍摄单 / 剪同款" };

const STATUS_STYLE: Record<ShootingOrderStatus, string> = {
  draft: "bg-[#EEF2F8] text-[#284469]",
  shooting: "bg-[#FFF4EC] text-[#B93800]",
  ready: "bg-[#EAF3FF] text-[#165BD5]",
  synthesized: "bg-[#E8F7F0] text-[#146B49]",
};

export default async function ShootingIndexPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requirePageActor("/shooting");
  const params = await searchParams;
  const statusFilter =
    typeof params.status === "string" && (shootingOrderStatuses as readonly string[]).includes(params.status)
      ? (params.status as ShootingOrderStatus)
      : undefined;

  const core = getCore();
  const [orders, clips, assets] = await Promise.all([
    core.shooting
      .listOrders(actor, { ...(statusFilter ? { status: statusFilter } : {}), limit: 30 })
      .catch((err: unknown) => {
        if (isDomainError(err) && err.code === "FORBIDDEN") return null;
        throw err;
      }),
    core.shooting.listClips(actor, { limit: 40 }).catch(() => []),
    listAssetsFor(actor).catch(() => []),
  ]);

  if (orders === null) {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader title="拍摄单 / 剪同款" />
        <Panel>
          <p className="text-sm text-muted-foreground">你的账号没有查看内容与拍摄单的权限。</p>
        </Panel>
      </div>
    );
  }

  const canWrite = actor.scopes.includes("content:write");

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="拍摄单 / 剪同款"
        description="复刻爆款秒级节奏：自动拆镜头与道具清单 → 切片库相似度匹配免重拍 → 手机扫码现场对照补拍 → 本机 FFmpeg 零 Token 一键出双版成片与剪映草稿"
      >
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" render={<Link href="/viral" />} nativeButton={false}>
            去爆款库选帖剪同款 →
          </Button>
          <CreateBlankShootingOrderButton canWrite={canWrite} />
        </div>
      </PageHeader>

      <Notice>
        合规保障：参考爆款原片仅用作镜头卡点与现场循环对照预览，绝不参与成片拼接；每一条合成成片（1:1
        原款节奏版 + Remix 混剪版）100% 由我方已获授权的实拍切片或产品素材组成，并自动继承最短授权有效期。
      </Notice>

      <Panel
        title={`📋 我的剪同款拍摄单（${orders.total}）`}
        description="点进任一拍摄单即可打开桌面分镜台，或生成二维码用手机扫码进入现场伴随补拍页。"
      >
        <div className="mb-4 flex flex-wrap gap-2">
          <Link
            href="/shooting"
            className={cn(
              "rounded-full border px-3 py-1 text-xs font-medium",
              !statusFilter
                ? "border-[#1677FF] bg-[#EAF3FF] text-[#095DC2]"
                : "border-[#D3E0F0] bg-[#F7FAFF] text-[#284469]",
            )}
          >
            全部状态
          </Link>
          {shootingOrderStatuses.map((st) => (
            <Link
              key={st}
              href={`/shooting?status=${st}`}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium",
                statusFilter === st
                  ? "border-[#1677FF] bg-[#EAF3FF] text-[#095DC2]"
                  : "border-[#D3E0F0] bg-[#F7FAFF] text-[#284469]",
              )}
            >
              {SHOOTING_ORDER_STATUS_LABELS[st]}
            </Link>
          ))}
        </div>

        {orders.items.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#CCD9E9] py-12 text-center text-sm text-muted-foreground">
            还没有拍摄单。去{" "}
            <Link href="/viral" className="text-[#095DC2] hover:underline">
              爆款库
            </Link>{" "}
            点开任一爆款视频点击「✂ 一键剪同款（拆拍摄单）」，或点右上角新建标准分镜实拍单。
          </div>
        ) : (
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {orders.items.map((item) => (
              <Link
                key={item.id}
                href={shootingHref(item.id)}
                className="flex flex-col justify-between gap-3 rounded-lg border border-[#DCE7F5] bg-white p-4 transition-colors hover:border-[#1677FF]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="line-clamp-2 text-sm font-bold text-[#182D4B]">{item.title}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      共 {item.shotCount} 镜 · 总长 {item.totalDurationSec}s · 创建于{" "}
                      {formatDate(item.createdAt)}
                    </p>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold",
                      STATUS_STYLE[item.status],
                    )}
                  >
                    {SHOOTING_ORDER_STATUS_LABELS[item.status]}
                  </span>
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs text-[#284469]">
                    <span>镜头就绪进度</span>
                    <span className="font-semibold tabular-nums">
                      {item.filledShotCount} / {item.shotCount} 镜
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[#EEF4FB]">
                    <div
                      style={{
                        width: `${item.shotCount > 0 ? Math.round((item.filledShotCount / item.shotCount) * 100) : 0}%`,
                      }}
                      className="h-full bg-[#1677FF] transition-all"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs text-[#095DC2]">
                  <span>
                    {item.originalAsset && item.remixAsset
                      ? "✅ 已产出 1:1 复刻版 + Remix 双成片"
                      : item.filledShotCount === item.shotCount && item.shotCount > 0
                        ? "🎬 镜头已齐，可一键合成双版成片"
                        : "📹 点击进入分镜台 / 扫码补拍"}
                  </span>
                  <span>打开 →</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </Panel>

      <AssetClipsLibraryPanel initialClips={jsonify(clips)} assets={jsonify(assets)} canWrite={canWrite} />
    </div>
  );
}
