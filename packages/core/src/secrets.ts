// 配置里的敏感值（模型的 API Key）加密后再入库：数据库备份或导出泄露，也拿不到明文。
// 加密密钥由 BETTER_AUTH_SECRET 派生，所以它换了之后已保存的密钥就解不开，需要重新填写。

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { authConfig } from "@geo-platform/config";

const CONTEXT = "geo-platform/settings-secret/v1";

function key(): Buffer {
  return Buffer.from(hkdfSync("sha256", authConfig().BETTER_AUTH_SECRET, "", CONTEXT, 32));
}

/** 输出形如 "v1.<iv>.<tag>.<密文>"，各段为 base64url。 */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(
    ".",
  );
}

/** 解不开（格式不对、不是这里加密的，或派生密钥换过）时返回 null，由调用方提示重新填写。 */
export function decryptSecret(sealed: string): string | null {
  const [version, iv, tag, ciphertext] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const plain = Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]);
    return plain.toString("utf8");
  } catch {
    return null;
  }
}
