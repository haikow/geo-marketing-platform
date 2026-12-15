// 上传文件的存放：写在本机目录（ASSET_DIR），由 /files/assets/[...key] 按归属核对后读出来。
// core 只认 AssetStore 这个小接口，以后换成对象存储只需要改这一个文件。

import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { type AssetStore, attachAssetStore, type StoredFile } from "@geo-platform/core";

/** 上传文件的访问地址前缀，与 app/files/assets/[...key] 路由对应。 */
export const ASSET_URL_PREFIX = "/files/assets/";

export class LocalAssetStore implements AssetStore {
  private readonly root: string;
  private readonly publicFallbackRoot: string;

  constructor(root: string, publicFallbackRoot?: string) {
    this.root = path.resolve(/* turbopackIgnore: true */ root);
    this.publicFallbackRoot = path.resolve(
      /* turbopackIgnore: true */ publicFallbackRoot ?? path.join(process.cwd(), "public", "assets"),
    );
  }

  /** 存储键只能落在根目录里；地址栏里传进来的键可能带 ../，这里统一挡住。 */
  private resolveIn(base: string, key: string): string {
    const target = path.resolve(base, key);
    if (!target.startsWith(`${base}${path.sep}`)) {
      throw new Error("文件路径不在素材目录内");
    }
    return target;
  }

  private resolve(key: string): string {
    return this.resolveIn(this.root, key);
  }

  private async locateExistingFile(key: string): Promise<string | null> {
    const candidates = [this.root];
    if (key.startsWith("demo/")) candidates.push(this.publicFallbackRoot);
    for (const base of candidates) {
      let target: string;
      try {
        target = this.resolveIn(base, key);
      } catch {
        continue;
      }
      const info = await stat(target).catch(() => null);
      if (info?.isFile()) return target;
    }
    return null;
  }

  async put(key: string, data: Uint8Array): Promise<string> {
    const target = this.resolve(key);
    await mkdir(path.dirname(target), { recursive: true });
    // 同一个 requestId 重复上传会写到同一个键，内容相同，直接覆盖。
    await writeFile(target, data);
    return `${ASSET_URL_PREFIX}${key}`;
  }

  /** 文件不存在返回 null；路径不合法按不存在处理，不向外抛错。 */
  async read(key: string): Promise<Buffer | null> {
    const target = await this.locateExistingFile(key);
    if (!target) return null;
    return readFile(target);
  }

  /** 打开一个文件。读其中一段时只读那一段，不把整个文件读进内存（视频拖进度条就是这么读的）。 */
  async open(key: string): Promise<StoredFile | null> {
    const target = await this.locateExistingFile(key);
    if (!target) return null;
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return null;
    return {
      size: info.size,
      read: async ({ start, end }) => {
        if (start === 0 && end >= info.size - 1) return readFile(target);
        const handle = await open(target, "r");
        try {
          const buffer = Buffer.alloc(end - start + 1);
          const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, start);
          return buffer.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
      },
    };
  }
}

let store: LocalAssetStore | null = null;

/** 当前进程使用的存放目录；没配置时用工作目录下的 .data/assets（不入库）。 */
export function getAssetStore(): LocalAssetStore {
  store ??= new LocalAssetStore(process.env.ASSET_DIR ?? ".data/assets");
  return store;
}

/** 服务进程启动时接入 core（instrumentation.ts 调用）。 */
export function attachLocalAssetStore(): void {
  attachAssetStore(getAssetStore());
}
