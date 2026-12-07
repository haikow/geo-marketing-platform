// 表格：浅灰蓝表头、细分隔线。内容列表、发布任务、版本与发布证据、操作历史共用。
import { cn } from "cn";
import type { ReactNode } from "react";

/**
 * 列的排法：content 按内容宽度、不折行；fill 吃掉剩余宽度（内容过长时在单元格里省略或折行）。
 * 表头也按同样的排法，所以表身为空时各列的位置不会变。
 */
export type TableColumnLayout = "content" | "fill";

interface DataTableProps {
  /** 表头文字，与每一行的单元格一一对应 */
  head: string[];
  /** 各列的排法，与 head 一一对应；不传时由浏览器自行分配 */
  columns?: TableColumnLayout[];
  /** 没有数据时显示在表身位置的一句话 */
  empty?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function DataTable({ head, columns, empty, className, children }: DataTableProps) {
  return (
    <div className={cn("overflow-x-auto", className)}>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-[#F5F8FC]">
            {head.map((label, index) => (
              <th
                key={label}
                scope="col"
                className={cn(
                  "px-3 py-2 text-left font-medium whitespace-nowrap text-[#385172]",
                  columns?.[index] === "content" && "w-px",
                  columns?.[index] === "fill" && "w-full",
                )}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        {empty !== undefined ? (
          <tbody>
            <tr>
              <td colSpan={head.length} className="px-3 py-10 text-center text-muted-foreground">
                {empty}
              </td>
            </tr>
          </tbody>
        ) : (
          <tbody className="divide-y divide-[#E7EDF4]">{children}</tbody>
        )}
      </table>
    </div>
  );
}

/** 单元格的间距；列宽由 DataTable 的 columns 决定，行里不用再写。 */
export function cellClassName(className?: string) {
  return cn("px-3 py-2 align-middle", className);
}
