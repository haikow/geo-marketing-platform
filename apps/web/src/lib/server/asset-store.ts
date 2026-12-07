// 上传文件的存放：写在本机目录（ASSET_DIR），由 /files/assets/[...key] 按归属核对后读出来。
// core 只认 AssetStore 这个小接口，以后换成对象存储只需要改这一个文件。

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { type AssetStore, attachAssetStore } from "@geo-platform/core";

/** 上传文件的访问地址前缀，与 app/files/assets/[...key] 路由对应。 */
export const ASSET_URL_PREFIX = "/files/assets/";

export class LocalAssetStore implements AssetStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** 存储键只能落在根目录里；地址栏里传进来的键可能带 ../，这里统一挡住。 */
  private resolve(key: string): string {
    const target = path.resolve(this.root, key);
    if (!target.startsWith(`${this.root}${path.sep}`)) {
      throw new Error("文件路径不在素材目录内");
    }
    return target;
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
    try {
      return await readFile(this.resolve(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      if (error instanceof Error && error.message === "文件路径不在素材目录内") return null;
      throw error;
    }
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
