"use client";

// 创建类请求的幂等键。同一份请求因为超时、断网被重复提交时要用同一个键，
// 服务端才会返回同一条记录、不再扣一次额度；表单内容变了就是另一份请求，要换新的键。

import { useRef } from "react";

export function useRequestKey(): (payload: unknown) => string {
  const last = useRef<{ payload: string; id: string } | null>(null);
  return (payload: unknown) => {
    const text = JSON.stringify(payload);
    if (last.current?.payload !== text) {
      last.current = { payload: text, id: crypto.randomUUID() };
    }
    return last.current.id;
  };
}
