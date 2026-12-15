"use client";

// 创建类请求的幂等键与浏览器通用 UUID / 剪贴板工具。
// 注意：局域网同事通过 http://192.168.x.x:3000（非 HTTPS、非 localhost）访问时，
// 现代浏览器的 crypto.randomUUID 与 navigator.clipboard 会因非安全上下文变为 undefined；
// 这里统一回退到全环境可用的 crypto.getRandomValues（标准 RFC 4122 v4 UUID）与隐藏 textarea 复制。

import { useRef } from "react";

const HEX = Array.from({ length: 256 }, (_, idx) => idx.toString(16).padStart(2, "0"));

export function generateUuid(
  cryptoObj: Pick<Crypto, "getRandomValues"> & Partial<Pick<Crypto, "randomUUID">> = globalThis.crypto,
): string {
  if (typeof cryptoObj?.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  const bytes = new Uint8Array(16);
  cryptoObj.getRandomValues(bytes);
  // RFC 4122 version 4 & variant 10xx
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return (
    `${HEX[bytes[0] ?? 0]}${HEX[bytes[1] ?? 0]}${HEX[bytes[2] ?? 0]}${HEX[bytes[3] ?? 0]}-` +
    `${HEX[bytes[4] ?? 0]}${HEX[bytes[5] ?? 0]}-` +
    `${HEX[bytes[6] ?? 0]}${HEX[bytes[7] ?? 0]}-` +
    `${HEX[bytes[8] ?? 0]}${HEX[bytes[9] ?? 0]}-` +
    `${HEX[bytes[10] ?? 0]}${HEX[bytes[11] ?? 0]}${HEX[bytes[12] ?? 0]}${HEX[bytes[13] ?? 0]}${HEX[bytes[14] ?? 0]}${HEX[bytes[15] ?? 0]}`
  );
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 落到下方兼容局域网 HTTP 的隐藏文本框复制
    }
  }
  if (typeof document !== "undefined") {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    document.execCommand("copy");
    helper.remove();
  }
}

export function useRequestKey(): (payload: unknown) => string {
  const last = useRef<{ payload: string; id: string } | null>(null);
  return (payload: unknown) => {
    const text = JSON.stringify(payload);
    if (last.current?.payload !== text) {
      last.current = { payload: text, id: generateUuid() };
    }
    return last.current.id;
  };
}
