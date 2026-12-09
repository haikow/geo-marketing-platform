// 爆款库测试用的 instaHub 导出目录和内存文件存储。
// 文件内容照着 instaHub 真实的导出来写：帖子 id 是 19 位整数（超出 JS 的安全整数范围），
// 所以这里的 JSON 都是手写的文本，不能经过 JSON.stringify（它会把大整数舍入）。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AssetStore } from "../index.ts";

/** 超出 JS 安全整数范围的帖子 id，和 instaHub 真实数据同一个量级。 */
export const VIDEO_POST_ID = "3919405797694954409";
export const IMAGE_POST_ID = "4019277618348013680";
/** 新一代文件名（带 img / vid 序号）和老一代文件名（只有序号）各一个。 */
export const VIDEO_FILE = `${VIDEO_POST_ID}_vid0_1374baca08.mp4`;
export const COVER_FILE = `${VIDEO_POST_ID}_img0_4bc134fc50.jpg`;
export const OLD_STYLE_IMAGE = `${IMAGE_POST_ID}_0_28746e0c1b.jpg`;

const VIDEO_FIELDS =
  `"shortcode":"DZkhs6eNtup","permalink":"https://www.instagram.com/p/DZkhs6eNtup/",` +
  `"owner_id":75147467434,"owner_username":"thegracecoat",` +
  `"caption":"For the girl who belongs in a secret garden. Taking last January orders soon.",` +
  `"taken_at":1781449754,"post_type":"VIDEO","product_type":"clips","video_url":"https://cdn.example/v.m3u8",` +
  `"video_width":720,"video_height":1280,"video_duration":12.4,"original_width":1080,"original_height":1920`;

/** posts.jsonl 里的一条完整记录。播放数是 -1：接口没给，表示“未知”。 */
export function exportedVideoPost(overrides = ""): string {
  return (
    `{"platform":"instagram","schema_v":1,"captured_at":"2026-12-07 17:52:02","source":"passive",` +
    `"id":${VIDEO_POST_ID},${VIDEO_FIELDS},"like_count":122485,"comment_count":222,"repost_count":3475,` +
    `"share_count":24577,"save_count":35401,"play_count":-1,"is_ad":false${overrides}}`
  );
}

/** 采集时间（前面带逗号，接在条目末尾）：EARLY 是下午采的那一批，LATE 是晚上又采的一批。 */
export const CAPTURED_EARLY = ',"captured_at":"2026-12-07 17:52:02"';
export const CAPTURED_LATE = ',"captured_at":"2026-12-07 21:39:42"';

/**
 * 榜单或下载清单里的一条：带名次和互动总分，文案被截到 300 字以内，via 是来源标签。
 * id 和名次照给的原样写进 JSON：数字 id 直接给数字串，字符串 id 要自己带上引号。
 * 不带 platform 字段——真实的 rank.json 就是这样。
 */
export function rankedItem(id: string, rank: number, owner: string, extra = ""): string {
  return (
    `{"rank":${rank},"id":${id},"via":["search:街拍","explore"],` +
    // 短码和链接跟着 id 走：导入会按规范链接认帖子，几条帖子的链接不能一样
    `"taken_at":1781449754,"shortcode":"S${id.replaceAll('"', "")}","permalink":"https://www.instagram.com/p/S${id.replaceAll('"', "")}/",` +
    `"post_type":"VIDEO","product_type":"clips","owner_username":"${owner}","like_count":122485,` +
    `"comment_count":222,"repost_count":3475,"share_count":24577,"save_count":35401,"play_count":16113187,` +
    `"engagement_rate":0.046096,"engagement":987654.3,"caption":"For the girl who belongs",` +
    `"image_urls":["https://cdn.example/c.jpg"],"video_url":"https://cdn.example/v.m3u8"${extra}}`
  );
}

/** 视频帖在榜单上的那一条。它自己的短码和链接取 posts.jsonl 那一份（合并时排在前面）。 */
export function rankItem(rank: number, extra = ""): string {
  return rankedItem(VIDEO_POST_ID, rank, "thegracecoat", extra);
}

/** 下载清单：条目和榜单同构，多一个 downloaded（本地文件名）。 */
export function hotManifest(downloadedAt: string, items: string[]): string {
  return `{"downloaded_at":"${downloadedAt}","config":{},"items":[${items.join(",")}]}`;
}

/** 只出现在 rank.json 里的帖子：真实的榜单里就有这样的（浏览完直接排名，还没重新 export）。 */
export const RANK_ONLY_POST_ID = "4018509946461466647";
/** 榜单上的另一位作者的帖子；id 是 19 位整数。 */
export const SECOND_POST_ID = "4021104852420609091";
/** 只有下载好的文件、榜单里已经没有资料的帖子（真实的 pc/media 里就有这样的）。 */
export const ORPHAN_POST_ID = "4037050953879371622";
export const ORPHAN_VIDEO = `${ORPHAN_POST_ID}_0_1d3d952ca4.mp4`;
export const ORPHAN_IMAGE = `${ORPHAN_POST_ID}_0_dc3e2d3089.jpg`;

/** 一条图片帖：只在 posts.jsonl 里，没上榜单。 */
export function exportedImagePost(overrides = ""): string {
  return (
    `{"platform":"instagram","schema_v":1,"captured_at":"2026-12-07 17:50:00","source":"passive",` +
    `"id":${IMAGE_POST_ID},"shortcode":"Cabc123","permalink":"https://www.instagram.com/p/Cabc123/",` +
    `"owner_id":1234567,"owner_username":"nasa","caption":"A different view of the launch.","taken_at":1780000000,` +
    `"post_type":"IMAGE","like_count":5,"comment_count":-1,"repost_count":-1,"share_count":-1,` +
    `"save_count":-1,"play_count":-1,"is_ad":false${overrides}}`
  );
}

export interface InstaHubFixture {
  dir: string;
  /** 覆盖写导出文件；值为 null 表示删掉这个文件 */
  write(files: Record<string, string | null>): Promise<void>;
  /** 往 media/ 里放一个文件 */
  putMedia(name: string, content: string): Promise<void>;
  remove(): Promise<void>;
}

/** 建一个临时的 instaHub pc 目录，里面已有 out/ 和 media/。 */
export async function makeInstaHubDir(): Promise<InstaHubFixture> {
  const dir = await mkdtemp(path.join(tmpdir(), "geo-instahub-"));
  await Promise.all([
    mkdir(path.join(dir, "out"), { recursive: true }),
    mkdir(path.join(dir, "media"), { recursive: true }),
  ]);
  // 只允许写 out/ 和 media/ 下、文件名里不带路径的文件。
  const target = (name: string) => {
    if (!/^(out|media)\/[A-Za-z0-9._-]+$/.test(name)) throw new Error(`测试夹具不接受这个路径：${name}`);
    return path.join(dir, name);
  };
  return {
    dir,
    write: async (files) => {
      for (const [name, content] of Object.entries(files)) {
        if (content === null) await rm(target(name), { force: true });
        else await writeFile(target(name), content);
      }
    },
    putMedia: (name, content) => writeFile(target(`media/${name}`), content),
    remove: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** 把文件放进内存的存储，不落盘；putCount 是一共写了几次，用来核对重复导入没有再写一遍。 */
export function memoryStore(): { store: AssetStore; files: Map<string, Uint8Array>; putCount: () => number } {
  const files = new Map<string, Uint8Array>();
  let writes = 0;
  const store: AssetStore = {
    put: async (key, data) => {
      writes += 1;
      files.set(key, data);
      return `/files/assets/${key}`;
    },
    open: async (key) => {
      const data = files.get(key);
      if (!data) return null;
      return { size: data.byteLength, read: async ({ start, end }) => data.slice(start, end + 1) };
    },
  };
  return { store, files, putCount: () => writes };
}
