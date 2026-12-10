// 上传授权图片（PRD 3.4.4 / 交互原型 02.02）：许可来源和有效期必须登记，文件内容要和格式一致，
// 上传后只有本人能选用。文件存放在应用接入的存储里，这里用内存实现。

import { randomUUID } from "node:crypto";
import { assetTable, getDb } from "@geo-platform/db";
import { count, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { AssetStore, Core } from "../index.ts";
import { actorOf, createEmployee, createTestCore, errorOf, seedCatalogForTest } from "./helpers.ts";

// 1×1 的 PNG，文件头里带着宽高。
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z4cwDwABgAGBfwV0zQAAAABJRU5ErkJggg==",
  "base64",
);
// 只有文件头的 JPEG：FF D8 FF 开头，后面不是 PNG 的结构。
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

/** 把文件放进内存，不落盘。 */
function memoryStore(): { store: AssetStore; files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const store: AssetStore = {
    put: async (key, data) => {
      files.set(key, data);
      return `/files/assets/${key}`;
    },
    open: async (key) => {
      const data = files.get(key);
      if (!data) return null;
      return { size: data.byteLength, read: async ({ start, end }) => data.slice(start, end + 1) };
    },
  };
  return { store, files };
}

const upload = (overrides: Record<string, unknown> = {}) => ({
  requestId: randomUUID(),
  fileName: "product.png",
  mimeType: "image/png",
  dataBase64: PNG_1X1.toString("base64"),
  licenseSource: "品牌方授权",
  longTerm: true,
  ...overrides,
});

describe("上传授权图片", () => {
  let core: Core;
  let files: Map<string, Uint8Array>;

  beforeEach(async () => {
    await seedCatalogForTest();
    const memory = memoryStore();
    files = memory.files;
    core = createTestCore(undefined, { assetStore: memory.store }).core;
  });

  it("登记许可后进入本人的可选素材，其他人和素材库都看不到；读到的是文件里真实的宽高", async () => {
    const alice = await createEmployee(core, { username: "alice" });
    const bob = await createEmployee(core, { username: "bob" });

    const asset = await core.catalog.uploadAsset(
      actorOf(alice),
      upload({ longTerm: false, licenseValidUntil: "2099-12-31" }),
    );

    expect(asset).toMatchObject({
      mimeType: "image/png",
      width: 1,
      height: 1,
      licenseSource: "品牌方授权",
      licenseType: "dated",
    });
    // 有效期按上海时间的当天算，存的是这一天的结束时刻。
    expect(asset.licenseValidUntil?.toISOString()).toBe("2099-12-31T15:59:59.999Z");
    expect(files.has(asset.storageKey)).toBe(true);
    const mine = await core.catalog.listAssets(alice.id);
    expect(mine.map((item) => item.id)).toContain(asset.id);
    expect((await core.catalog.listAssets(bob.id)).map((item) => item.id)).not.toContain(asset.id);
    expect((await core.catalog.listAssets(null)).map((item) => item.id)).not.toContain(asset.id);
  });

  it("上传时登记用途（PRD 3.4.3）；素材库预置的图也带着用途", async () => {
    const alice = await createEmployee(core, { username: "alice" });

    const asset = await core.catalog.uploadAsset(actorOf(alice), upload());

    expect(asset.purpose).toBe("社媒图文");
    const library = await core.catalog.listAssets(null);
    expect(library.length).toBeGreaterThan(0);
    expect(library.every((item) => item.purpose === "社媒图文")).toBe(true);
  });

  it("长期授权和有效期必须填一项；有效期已经过去的不能上传", async () => {
    const alice = await createEmployee(core, { username: "alice" });

    const missing = await errorOf(core.catalog.uploadAsset(actorOf(alice), upload({ longTerm: false })));
    expect(missing).toMatchObject({ code: "VALIDATION", message: "请补齐有效期或明确长期授权" });

    const expired = await errorOf(
      core.catalog.uploadAsset(actorOf(alice), upload({ longTerm: false, licenseValidUntil: "2020-01-01" })),
    );
    expect(expired).toMatchObject({ code: "LICENSE_INVALID", message: "图片许可已过期，请更换图片。" });
    expect(files.size).toBe(0);
  });

  it("文件内容必须和声明的图片格式一致，空文件和过大的文件也不收", async () => {
    const alice = await createEmployee(core, { username: "alice" });

    const mismatch = await errorOf(
      core.catalog.uploadAsset(
        actorOf(alice),
        upload({ mimeType: "image/png", dataBase64: JPEG_HEAD.toString("base64") }),
      ),
    );
    expect(mismatch).toMatchObject({ code: "VALIDATION", message: "文件内容与图片格式不符" });

    const empty = await errorOf(core.catalog.uploadAsset(actorOf(alice), upload({ dataBase64: "" })));
    expect(empty.code).toBe("VALIDATION");
    const tooLarge = await errorOf(
      core.catalog.uploadAsset(
        actorOf(alice),
        upload({ dataBase64: Buffer.alloc(9 * 1024 * 1024).toString("base64") }),
      ),
    );
    expect(tooLarge.code).toBe("VALIDATION");
    expect(files.size).toBe(0);
  });

  it("同一个 requestId 重复上传只存一份，返回同一条素材", async () => {
    const alice = await createEmployee(core, { username: "alice" });
    const input = upload();

    const first = await core.catalog.uploadAsset(actorOf(alice), input);
    const again = await core.catalog.uploadAsset(actorOf(alice), input);

    expect(again.id).toBe(first.id);
    expect(files.size).toBe(1);
    // 种子数据自带几张素材库的图，所以只数本人上传的。
    const db = getDb();
    const [row] = await db
      .select({ total: count() })
      .from(assetTable)
      .where(eq(assetTable.ownerId, alice.id));
    expect(row?.total).toBe(1);
  });

  it("没有写权限的身份不能上传；应用没有接入文件存储时给出明确提示", async () => {
    const alice = await createEmployee(core, { username: "alice" });
    const readOnly = { userId: alice.id, via: "api" as const, scopes: ["content:read" as const] };
    expect((await errorOf(core.catalog.uploadAsset(readOnly, upload()))).code).toBe("FORBIDDEN");

    const bare = createTestCore(undefined, { assetStore: null }).core;
    const unconfigured = await errorOf(bare.catalog.uploadAsset(actorOf(alice), upload()));
    expect(unconfigured).toMatchObject({
      code: "INTERNAL",
      message: "服务端还没有配置文件存储，暂时不能上传",
    });
  });

  it("支持上传已有授权视频（MP4 / WebM / MOV），记录 kind=video 并拦截伪造文件头", async () => {
    const alice = await createEmployee(core, { username: "alice" });
    // 标准 ISO BMFF MP4 ftyp 盒子头
    const mp4Head = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    ]);
    const videoAsset = await core.catalog.uploadAsset(
      actorOf(alice),
      upload({
        fileName: "grad-story.mp4",
        mimeType: "video/mp4",
        dataBase64: mp4Head.toString("base64"),
      }),
    );
    expect(videoAsset).toMatchObject({
      kind: "video",
      mimeType: "video/mp4",
      width: null,
      height: null,
    });
    expect(videoAsset.storageKey.endsWith(".mp4")).toBe(true);

    // 用 PNG 文件头冒充 MP4 视频时被拦截
    const fakeVideo = await errorOf(
      core.catalog.uploadAsset(
        actorOf(alice),
        upload({
          fileName: "fake.mp4",
          mimeType: "video/mp4",
          dataBase64: PNG_1X1.toString("base64"),
        }),
      ),
    );
    expect(fakeVideo).toMatchObject({ code: "VALIDATION", message: "文件内容与视频格式不符" });
  });
});
