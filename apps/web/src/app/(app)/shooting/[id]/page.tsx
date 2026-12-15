// 单张剪同款拍摄单详情与手机现场伴随补拍页（/shooting/[id] 与 /shooting/[id]?mode=shoot）。

import { getCore, isDomainError } from "@geo-platform/core";
import { AccessRestricted } from "@/components/app/access-restricted";
import { ShootingWorkbench } from "@/components/app/shooting-workbench";
import { jsonify, listAssetsFor, requirePageActor } from "@/lib/server/pages";

export const metadata = { title: "分镜拍摄单 / 伴随补拍" };

export default async function ShootingOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const actor = await requirePageActor(`/shooting/${id}`);
  const core = getCore();

  const detail = await core.shooting.getOrder(actor, id).catch((err: unknown) => {
    if (
      isDomainError(err) &&
      (err.code === "NOT_FOUND" || err.code === "FORBIDDEN" || err.code === "VALIDATION")
    ) {
      return null;
    }
    throw err;
  });

  if (!detail) return <AccessRestricted />;

  const assets = await listAssetsFor(actor).catch(() => []);
  const shootMode = query.mode === "shoot" || query.mode === "1";

  return (
    <ShootingWorkbench
      initialOrder={jsonify(detail)}
      assets={jsonify(assets)}
      initialShootMode={shootMode}
      canWrite={actor.scopes.includes("content:write")}
    />
  );
}
