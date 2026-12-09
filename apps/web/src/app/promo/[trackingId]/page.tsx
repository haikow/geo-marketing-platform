// 双店选择落地页：设备无法自动识别时显示，让访客手动选 iOS 或 Android（PRD 3.5.5）。
// 公开页面，访客无需登录。

import { getCore } from "@geo-platform/core";
import type { PageProps } from "next/types";
import { notFound } from "next/navigation";

export const metadata = { title: "下载 App" };

export default async function DualStoreFallbackPage({ params }: PageProps<"/promo/[trackingId]">) {
  const { trackingId } = await params;
  const data = await getCore().promotion.getDualStoreFallbackPageData(trackingId);
  if (!data) notFound();

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-2xl font-bold">{data.appName}</h1>
      <p className="text-muted-foreground text-sm">请选择你的设备平台下载</p>
      <div className="flex flex-col gap-3 w-full max-w-xs">
        {data.iosStoreUrl && (
          <a
            href={data.iosStoreUrl}
            className="flex items-center justify-center rounded-lg bg-black px-6 py-3 text-sm font-medium text-white hover:bg-zinc-800"
          >
            在 App Store 下载
          </a>
        )}
        {data.androidStoreUrl && (
          <a
            href={data.androidStoreUrl}
            className="flex items-center justify-center rounded-lg bg-green-700 px-6 py-3 text-sm font-medium text-white hover:bg-green-800"
          >
            在 Google Play 下载
          </a>
        )}
        {!data.iosStoreUrl && !data.androidStoreUrl && (
          <p className="text-center text-sm text-muted-foreground">下载链接暂未配置，请稍后再试。</p>
        )}
      </div>
    </div>
  );
}
