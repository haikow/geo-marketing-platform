// 推广编号、主链接与各平台专属链接映射表：支持 JSON 查询或 ?format=csv 导出（PRD 3.5.5.1）。
import { getCore } from "@geo-platform/core";
import { apiRoute } from "@/lib/server/http";

export const GET = apiRoute({
  handler: async ({ actor, request }) => {
    const core = getCore();
    const rows = await core.promotion.listMappings(actor);
    const format = new URL(request.url).searchParams.get("format");
    if (format === "csv") {
      const csv = `\uFEFF${core.promotion.serializeMappingsCsv(rows)}`;
      return new Response(csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="promotion-mappings.csv"',
          "cache-control": "no-store",
        },
      });
    }
    return rows;
  },
});
