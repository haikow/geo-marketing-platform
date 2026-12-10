// 双店选择落地页：设备无法自动识别为 iOS / Android 时显示，让访客手动选 App Store 或 Google Play（PRD 3.5.5.2）。
// 公开页面，访客无需登录；按钮经过首方安全选店路由，保留原始访问设备 OS 并记录目标端跳转。

import { getCore } from "@geo-platform/core";
import { notFound } from "next/navigation";

export const metadata = { title: "选择应用商店下载" };

function buildChoiceHref(
  trackingId: string,
  store: "ios" | "android",
  extra: { vid?: string; src?: string; pub?: string; test?: string },
): string {
  const query = new URLSearchParams({ store });
  if (extra.vid) query.set("vid", extra.vid);
  if (extra.src) query.set("src", extra.src);
  if (extra.pub) query.set("pub", extra.pub);
  if (extra.test === "1") query.set("test", "1");
  return `/promo/${encodeURIComponent(trackingId)}/go?${query.toString()}`;
}

export default async function DualStoreFallbackPage({
  params,
  searchParams,
}: PageProps<"/promo/[trackingId]">) {
  const { trackingId } = await params;
  const sp = await searchParams;
  const src = typeof sp.src === "string" ? sp.src : undefined;
  const pub = typeof sp.pub === "string" ? sp.pub : undefined;
  const vid = typeof sp.vid === "string" ? sp.vid : undefined;
  const test = typeof sp.test === "string" ? sp.test : undefined;

  const data = await getCore().promotion.getDualStoreFallbackPageData(trackingId, src);
  if (!data) notFound();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#F6F9FD] p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-6 rounded-2xl border border-[#DCE4EF] bg-white p-8 shadow-sm">
        <div className="flex flex-col items-center gap-2 text-center">
          <span className="rounded-full bg-[#EDF4FF] px-3 py-1 text-xs font-medium text-[#165DFF]">
            官方应用下载入口
          </span>
          <h1 className="text-2xl font-bold text-[#17233D]">{data.appName}</h1>
          <p className="text-sm text-[#52627B]">
            未能自动识别你的移动设备系统，请选择对应的官方应用商店继续下载。
          </p>
        </div>

        <div className="flex w-full flex-col gap-3">
          {data.iosStoreUrl ? (
            <a
              href={buildChoiceHref(data.trackingId, "ios", { vid, src, pub, test })}
              rel="noopener noreferrer"
              className="flex items-center justify-center rounded-lg bg-[#17233D] px-6 py-3.5 text-sm font-medium text-white transition hover:bg-[#25365C]"
            >
              前往 App Store 下载（iOS）
            </a>
          ) : null}
          {data.androidStoreUrl ? (
            <a
              href={buildChoiceHref(data.trackingId, "android", { vid, src, pub, test })}
              rel="noopener noreferrer"
              className="flex items-center justify-center rounded-lg bg-[#0F7B49] px-6 py-3.5 text-sm font-medium text-white transition hover:bg-[#0B6139]"
            >
              前往 Google Play 下载（Android）
            </a>
          ) : null}
          {!data.iosStoreUrl && !data.androidStoreUrl ? (
            <p className="text-center text-sm text-muted-foreground">
              官方商店下载链接暂未开放，请稍后再试。
            </p>
          ) : null}
        </div>

        {test === "1" ? (
          <p className="text-center text-xs text-[#8A5A00]">
            当前为发前试跳模式（test=1），本次访问与选店不计入正式推广访问统计。
          </p>
        ) : null}
      </div>
    </div>
  );
}
