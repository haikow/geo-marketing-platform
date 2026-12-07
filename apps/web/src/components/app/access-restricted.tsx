// 访问受限：直接打开别人的稿件或任务地址时看到的面板（PRD 2.1，统一报“不存在或无权访问”，
// 不说明记录是否存在）。两个按钮都回到列表。
import Link from "next/link";
import { Notice } from "@/components/app/notice";
import { Button } from "@/components/ui/button";

export function AccessRestricted({ returnHref = "/" }: { returnHref?: string }) {
  return (
    <div className="mx-auto mt-16 w-full max-w-[680px] rounded-lg border border-[#CCD9E9] bg-white shadow-sm">
      <div className="flex items-center justify-between px-5 pt-4 pb-3">
        <h2 className="text-lg font-bold">访问受限</h2>
        <Link href={returnHref} className="text-sm font-medium text-[#17385F] hover:underline">
          关闭
        </Link>
      </div>
      <div className="px-5 pb-4">
        <Notice tone="danger">当前员工无法访问该记录。</Notice>
      </div>
      <div className="flex items-center justify-between rounded-b-lg border-t border-[#E3EAF3] bg-[#F7FAFF] px-5 py-3">
        <Button variant="outline" render={<Link href={returnHref} />} nativeButton={false}>
          取消
        </Button>
        <Button render={<Link href={returnHref} />} nativeButton={false}>
          关闭
        </Button>
      </div>
    </div>
  );
}
