// 爆款库：从 instaHub 的导出目录导入采集到的帖子（只读它的产物，不替它下载、不替它采集），
// 在工作台里查看、拆解，并带着参考进入创作。爆款帖子只作参考，不是可以发布的授权素材。

import { randomUUID } from "node:crypto";
import { DEFAULT_BOT_SCOPES } from "@geo-platform/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AssetStore, type Core, createCore, systemActor } from "../index.ts";
import { actorOf, createEmployee, errorOf } from "./helpers.ts";
import {
  CAPTURED_EARLY,
  CAPTURED_LATE,
  COVER_FILE,
  exportedImagePost,
  exportedVideoPost,
  hotManifest,
  IMAGE_POST_ID,
  type InstaHubFixture,
  makeInstaHubDir,
  memoryStore,
  OLD_STYLE_IMAGE,
  ORPHAN_IMAGE,
  ORPHAN_POST_ID,
  ORPHAN_VIDEO,
  RANK_ONLY_POST_ID,
  rankedItem,
  rankItem,
  SECOND_POST_ID,
  VIDEO_FILE,
  VIDEO_POST_ID,
} from "./instahub-fixture.ts";

describe("从 instaHub 导入爆款库", () => {
  let core: Core;
  let store: ReturnType<typeof memoryStore>;
  let hub: InstaHubFixture;
  let admin: ReturnType<typeof actorOf>;

  beforeEach(async () => {
    hub = await makeInstaHubDir();
    store = memoryStore();
    core = createCore({ llm: null, queue: null, assetStore: store.store as AssetStore });
    admin = actorOf(await createEmployee(core, { username: "admin", role: "admin" }));
  });

  afterEach(async () => {
    delete process.env.INSTAHUB_DIR;
    await hub.remove();
  });

  /** 用保存好的目录导入；管理员和页面走的就是这一条 */
  async function importSaved(requestId = randomUUID()) {
    await core.viral.setSource(admin, { dir: hub.dir });
    return core.viral.importFromInstaHub(admin, { requestId });
  }

  async function allPosts() {
    return (await core.viral.listPosts(admin, { scope: "all" })).items;
  }

  it("三份导出文件按帖子 id 合并成一条：榜单带来名次和总分，全文保留，-1 当未知，大整数 id 不丢精度", async () => {
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n${exportedImagePost()}\n`,
      "out/rank.json": `[${rankItem(3)}]`,
    });

    const result = await importSaved();

    expect(result).toMatchObject({
      read: 2,
      created: 2,
      updated: 0,
      skipped: 0,
      creatorsCreated: 2,
      // 爆款帖子上榜了，但还没在采集工具里下载视频：提醒管理员去下载
      hotWithoutVideo: 1,
    });
    const hot = (await allPosts()).find((post) => post.externalId === VIDEO_POST_ID);
    expect(hot).toMatchObject({
      // 19 位的 id 原样保存，没有被舍入（媒体文件名靠它对上）
      externalId: VIDEO_POST_ID,
      platform: "instagram",
      permalink: "https://www.instagram.com/p/DZkhs6eNtup/",
      postType: "VIDEO",
      ownerUsername: "thegracecoat",
      caption: "For the girl who belongs in a secret garden. Taking last January orders soon.",
      hotRank: 3,
      score: 987654.3,
      sources: ["search:街拍", "explore"],
      likeCount: 122485,
      commentCount: 222,
      repostCount: 3475,
      shareCount: 24577,
      saveCount: 35401,
      // 榜单那次采到了播放数：取较完整的一份
      playCount: 16113187,
      videoDurationMs: 12400,
      width: 1080,
      height: 1920,
      archived: false,
      breakdown: null,
      media: [],
    });
    expect(hot?.publishedAt?.toISOString()).toBe(new Date(1781449754 * 1000).toISOString());
    // 互动率 =（赞 + 评 + 转发 + 分享 + 收藏）/ 播放数
    expect(hot?.engagementRate).toBeCloseTo((122485 + 222 + 3475 + 24577 + 35401) / 16113187, 6);

    const image = (await allPosts()).find((post) => post.externalId === IMAGE_POST_ID);
    // 取不到的计数是 -1，库里记成“未知”，不是 0；没有播放数就不算互动率
    expect(image).toMatchObject({
      likeCount: 5,
      commentCount: null,
      repostCount: null,
      shareCount: null,
      saveCount: null,
      playCount: null,
      hotRank: null,
      score: null,
      engagementRate: null,
      sources: [],
    });
    expect(image?.publishedAt?.toISOString()).toBe(new Date(1780000000 * 1000).toISOString());
  });

  it("已下载的媒体按文件名挂到帖子上并复制进存储；两代文件名都认，不是媒体的文件不理会", async () => {
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n${exportedImagePost(', "video_width":0,"video_height":0,"original_width":0,"original_height":0')}\n`,
    });
    await hub.putMedia(VIDEO_FILE, "fake-mp4");
    await hub.putMedia(COVER_FILE, "fake-jpeg");
    await hub.putMedia(OLD_STYLE_IMAGE, "fake-jpeg-old");
    // instaHub 自己的哈希索引和说明文件不是媒体，不认。（只有下载文件的帖子见下面的用例。）
    await hub.putMedia(".hashes.json", "{}");
    await hub.putMedia("notes.txt", "x");

    const result = await core.viral.importFromInstaHub(systemActor(), {
      requestId: randomUUID(),
      dir: hub.dir,
    });

    expect(result).toMatchObject({ created: 2, mediaCopied: 3, hotWithoutVideo: 0 });
    const [video, image] = await allPosts();
    if (!video || !image) throw new Error("应已导入两条帖子");
    expect(video.media.map((item) => [item.kind, item.url, item.mimeType, item.width, item.height])).toEqual([
      [`image`, `/files/viral/${video.id}/${COVER_FILE}`, "image/jpeg", null, null],
      ["video", `/files/viral/${video.id}/${VIDEO_FILE}`, "video/mp4", 720, 1280],
    ]);
    expect(image.media.map((item) => item.url)).toEqual([`/files/viral/${image.id}/${OLD_STYLE_IMAGE}`]);
    // 采集工具给不出的尺寸写的是 0：按未知处理，不记成 0×0
    expect([image.width, image.height]).toEqual([null, null]);
    expect([...store.files.keys()].sort()).toEqual(
      [
        `viral/${video.id}/${COVER_FILE}`,
        `viral/${video.id}/${VIDEO_FILE}`,
        `viral/${image.id}/${OLD_STYLE_IMAGE}`,
      ].sort(),
    );
    const stored = await store.store.open(`viral/${video.id}/${VIDEO_FILE}`);
    if (!stored) throw new Error("视频应已复制进存储");
    // 存好以后可以按字节区间读出来（视频拖动进度条就是这么读的）
    expect(stored.size).toBe(8);
    expect(Buffer.from(await stored.read({ start: 0, end: 7 })).toString()).toBe("fake-mp4");
    expect(Buffer.from(await stored.read({ start: 5, end: 7 })).toString()).toBe("mp4");
  });

  it("重复导入不产生重复记录：互动数只增不减，新帖子和新下载的媒体补进来", async () => {
    await hub.write({ "out/posts.jsonl": `${exportedVideoPost()}\n` });
    await hub.putMedia(VIDEO_FILE, "fake-mp4");
    expect(await importSaved()).toMatchObject({ created: 1, updated: 0, mediaCopied: 1 });

    // instaHub 里点赞涨了，又采到一条帖子、多下载了一张封面
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost(', "like_count":130000')}\n${exportedImagePost()}\n`,
    });
    await hub.putMedia(COVER_FILE, "fake-jpeg");
    expect(await importSaved()).toMatchObject({ read: 2, created: 1, updated: 1, mediaCopied: 1 });

    // 原样再导一次：什么都不会变
    expect(await importSaved()).toMatchObject({ read: 2, created: 0, updated: 2, mediaCopied: 0 });

    // 导出里的数字变小了（手机上的数据清过后重新采到旧的）也不往下调
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost(', "like_count":50')}\n${exportedImagePost()}\n`,
    });
    await importSaved();
    const posts = await allPosts();
    expect(posts).toHaveLength(2);
    expect(posts.find((post) => post.externalId === VIDEO_POST_ID)?.likeCount).toBe(130000);
    expect(posts.find((post) => post.externalId === VIDEO_POST_ID)?.media).toHaveLength(2);
    // 两个媒体文件各写了一次，重复导入没有再写
    expect(store.putCount()).toBe(2);
  });

  it("同一个 requestId 重复提交返回同一批结果，不再读一遍文件", async () => {
    await hub.write({ "out/posts.jsonl": `${exportedVideoPost()}\n` });
    const input = { requestId: randomUUID(), dir: hub.dir };

    const first = await core.viral.importFromInstaHub(systemActor(), input);
    // 提交之后导出文件又变了：重试的这一次不处理新内容
    await hub.write({ "out/posts.jsonl": `${exportedVideoPost()}\n${exportedImagePost()}\n` });
    const again = await core.viral.importFromInstaHub(systemActor(), input);

    expect(again.batchId).toBe(first.batchId);
    expect(again.read).toBe(first.read);
    expect((await core.viral.listPosts(admin, { scope: "all" })).total).toBe(1);
    // 页面上“上一次导入”显示的就是这一批
    expect(await core.viral.lastImport()).toMatchObject({ batchId: first.batchId });
  });

  it("只在榜单里、还没进 posts.jsonl 的帖子也进库：榜单记录不带平台字段，照样按 Instagram 记；没有下载过媒体", async () => {
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n`,
      "out/rank.json": `[${rankItem(3)},${rankedItem(RANK_ONLY_POST_ID, 7, "syifa_in_switzerland", CAPTURED_LATE)}]`,
    });

    await importSaved();

    const only = (await allPosts()).find((post) => post.externalId === RANK_ONLY_POST_ID);
    expect(only).toMatchObject({
      platform: "instagram",
      hot: true,
      hotRank: 7,
      score: 987654.3,
      postType: "VIDEO",
      ownerUsername: "syifa_in_switzerland",
      permalink: "https://www.instagram.com/p/S4018509946461466647/",
      likeCount: 122485,
      playCount: 16113187,
      sparse: false,
      media: [],
    });
    // 榜单的作者同样进达人库
    expect((await core.creators.list(admin, { q: "syifa" })).total).toBe(1);
  });

  it("名次以最近的榜单为准：旧下载清单里的帖子仍是爆款，只是不带名次；这次两份榜单里都没有的不再算爆款", async () => {
    const second = `"${SECOND_POST_ID}"`;
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n`,
      // 下午下载过一批；晚上又采了一批、重新排了名，但还没有重新下载
      "out/hot_manifest.json": hotManifest("2026-12-07 17:54:10", [rankItem(1, CAPTURED_EARLY)]),
      "out/rank.json": `[${rankedItem(RANK_ONLY_POST_ID, 1, "syifa_in_switzerland", CAPTURED_LATE)},${rankedItem(second, 2, "hedoniaru", CAPTURED_LATE)}]`,
    });
    await importSaved();

    const latest = await core.viral.listPosts(admin, { scope: "hot" });
    expect(latest.counts.hot).toBe(3);
    // 旧清单上的视频帖还在爆款里（排在有名次的后面），但不再和新的第 1 名重名
    expect(latest.items.map((post) => [post.hotRank, post.externalId])).toEqual([
      [1, RANK_ONLY_POST_ID],
      [2, SECOND_POST_ID],
      [null, VIDEO_POST_ID],
    ]);
    expect(latest.items[2]).toMatchObject({ hot: true, hotRank: null, score: 987654.3 });

    // 只重新下载、没有重新排名时（榜单更旧），下载清单上的名次算数
    await hub.write({
      "out/rank.json": `[${rankedItem(second, 5, "hedoniaru", CAPTURED_EARLY)}]`,
      "out/hot_manifest.json": hotManifest("2026-12-08 09:00:00", [rankItem(1, CAPTURED_LATE)]),
    });
    // 导出里只剩两条帖子；上一版榜单上的另一条不在这次的榜单里，被清掉名次和总分
    expect(await importSaved()).toMatchObject({ created: 0, updated: 2, unranked: 1 });

    const redownloaded = await core.viral.listPosts(admin, { scope: "hot" });
    expect(redownloaded.items.map((post) => [post.hotRank, post.externalId])).toEqual([
      [1, VIDEO_POST_ID],
      [null, SECOND_POST_ID],
    ]);
    // 两份榜单里都没有的那一条：帖子还在“全部”里，只是不再是爆款
    const gone = (await allPosts()).find((post) => post.externalId === RANK_ONLY_POST_ID);
    expect(gone).toMatchObject({ hot: false, hotRank: null, score: null });
  });

  it("只有下载好的文件、榜单里已经没有资料的帖子（例如采集工具重置过数据）也进库：标成只有媒体，能看视频，不进达人库", async () => {
    await hub.write({ "out/posts.jsonl": `${exportedVideoPost()}\n` });
    await hub.putMedia(VIDEO_FILE, "fake-mp4");
    await hub.putMedia(ORPHAN_VIDEO, "fake-mp4");
    await hub.putMedia(ORPHAN_IMAGE, "fake-jpeg");

    expect(await importSaved()).toMatchObject({ created: 2, creatorsCreated: 1 });

    const post = (await allPosts()).find((item) => item.externalId === ORPHAN_POST_ID);
    expect(post).toMatchObject({
      mediaOnly: true,
      ownerUsername: "",
      creatorId: null,
      postType: "VIDEO",
      hot: false,
      sparse: true,
      caption: "",
      permalink: null,
    });
    expect(post?.media.map((item) => item.kind)).toEqual(["image", "video"]);
    expect(
      (await core.viral.listPosts(admin, { scope: "video" })).items.map((item) => item.externalId),
    ).toEqual([VIDEO_POST_ID, ORPHAN_POST_ID]);
    expect((await core.viral.getIdeaSeed(admin, post?.id ?? "")).text).toContain("已经没有它的资料");
    expect((await core.creators.list(admin, {})).total).toBe(1);
  });

  it("广告，以及没有作者也没有链接的“纯媒体桩”，不进爆款库", async () => {
    const ad = exportedImagePost(', "is_ad":true');
    const stub =
      `{"platform":"instagram","id":5550000000000000001,"video_url":"https://cdn.example/x.m3u8",` +
      `"image_urls":["https://cdn.example/x.jpg"],"caption":"","taken_at":"",` +
      `"like_count":-1,"comment_count":-1,"play_count":-1,"post_type":"VIDEO"}`;
    await hub.write({ "out/posts.jsonl": [exportedVideoPost(), ad, stub].join("\n") });

    expect(await importSaved()).toMatchObject({ read: 3, created: 1, skipped: 2, creatorsCreated: 1 });
    expect((await allPosts()).map((post) => post.externalId)).toEqual([VIDEO_POST_ID]);
  });

  it("还没配置目录、目录里没有导出文件、或文件损坏时，给出一句能照着做的提示", async () => {
    delete process.env.INSTAHUB_DIR;
    const unconfigured = await errorOf(core.viral.importFromInstaHub(admin, { requestId: randomUUID() }));
    expect(unconfigured).toMatchObject({
      code: "VALIDATION",
      message: expect.stringContaining("还没有配置"),
    });

    // 环境变量可以顶一阵；管理员在页面保存之后以页面的为准
    process.env.INSTAHUB_DIR = hub.dir;
    expect(await core.viral.getSource(admin)).toEqual({ dir: hub.dir, from: "env" });
    await core.viral.setSource(admin, { dir: hub.dir });
    expect(await core.viral.getSource(admin)).toEqual({ dir: hub.dir, from: "setting" });

    const missing = await errorOf(core.viral.importFromInstaHub(admin, { requestId: randomUUID() }));
    expect(missing).toMatchObject({
      code: "VALIDATION",
      message: expect.stringContaining("out/posts.jsonl"),
    });

    await hub.write({ "out/posts.jsonl": "not json at all\n" });
    expect((await errorOf(core.viral.importFromInstaHub(admin, { requestId: randomUUID() }))).code).toBe(
      "VALIDATION",
    );

    // 相对路径不收：网页进程的工作目录不固定，相对路径指到哪儿说不准
    expect((await errorOf(core.viral.setSource(admin, { dir: "instahub/pc" }))).code).toBe("VALIDATION");
  });

  it("导入、改数据来源目录和归档是受控操作：普通员工和默认范围的 bot 令牌做不了，但照常能看", async () => {
    await hub.write({ "out/posts.jsonl": `${exportedVideoPost()}\n` });
    const member = actorOf(await createEmployee(core, { username: "member" }));
    const bot = { userId: member.userId, via: "mcp" as const, scopes: DEFAULT_BOT_SCOPES };

    expect((await errorOf(core.viral.importFromInstaHub(member, { requestId: randomUUID() }))).code).toBe(
      "FORBIDDEN",
    );
    expect((await errorOf(core.viral.setSource(bot, { dir: hub.dir }))).code).toBe("FORBIDDEN");

    // 管理员也不能在请求里自带目录：页面和接口只读保存好的那一个
    const selfServed = await errorOf(
      core.viral.importFromInstaHub(admin, { requestId: randomUUID(), dir: hub.dir }),
    );
    expect(selfServed.code).toBe("VALIDATION");

    await core.viral.setSource(admin, { dir: hub.dir });
    await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });
    const [post] = await allPosts();
    if (!post) throw new Error("应已导入一条帖子");
    expect((await errorOf(core.viral.setArchived(member, post.id, { archived: true }))).code).toBe(
      "FORBIDDEN",
    );

    // 没有爆款库查看范围的身份连列表都读不了
    const outsider = { userId: member.userId, via: "api" as const, scopes: ["content:read" as const] };
    expect((await errorOf(core.viral.listPosts(outsider, { scope: "all" }))).code).toBe("FORBIDDEN");
    expect((await core.viral.listPosts(member, { scope: "all" })).total).toBe(1);
  });
});

describe("爆款库的查看与拆解", () => {
  let core: Core;
  let hub: InstaHubFixture;
  let admin: ReturnType<typeof actorOf>;
  let alice: ReturnType<typeof actorOf>;
  let bob: ReturnType<typeof actorOf>;

  beforeEach(async () => {
    hub = await makeInstaHubDir();
    const store = memoryStore();
    core = createCore({ llm: null, queue: null, assetStore: store.store as AssetStore });
    admin = actorOf(await createEmployee(core, { username: "admin", role: "admin" }));
    alice = actorOf(await createEmployee(core, { username: "alice" }));
    bob = actorOf(await createEmployee(core, { username: "bob" }));
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n${exportedImagePost()}\n`,
      "out/rank.json": `[${rankItem(3)}]`,
    });
    await hub.putMedia(VIDEO_FILE, "fake-mp4");
    await hub.putMedia(OLD_STYLE_IMAGE, "fake-jpeg-old");
    await core.viral.importFromInstaHub(systemActor(), { requestId: randomUUID(), dir: hub.dir });
  });

  afterEach(async () => {
    await hub.remove();
  });

  async function videoPost() {
    const post = (await core.viral.listPosts(admin, { scope: "all" })).items.find(
      (item) => item.externalId === VIDEO_POST_ID,
    );
    if (!post) throw new Error("应有视频帖");
    return post;
  }

  it("列表按范围筛选：爆款、含视频、全部、已归档；上了榜的排在前面", async () => {
    // 图片帖也在榜单上，而且名次更靠前
    const top =
      `{"rank":1,"id":${IMAGE_POST_ID},"via":["#travel"],"post_type":"IMAGE","owner_username":"nasa",` +
      `"permalink":"https://www.instagram.com/p/Cabc123/","taken_at":1780000000,"like_count":900,"comment_count":10,` +
      `"repost_count":-1,"share_count":-1,"save_count":-1,"play_count":-1,"engagement":930.0}`;
    await hub.write({ "out/rank.json": `[${top},${rankItem(3)}]` });
    await core.viral.importFromInstaHub(systemActor(), { requestId: randomUUID(), dir: hub.dir });

    const hot = await core.viral.listPosts(alice, { scope: "hot" });
    expect(hot.items.map((post) => post.externalId)).toEqual([IMAGE_POST_ID, VIDEO_POST_ID]);
    expect(hot).toMatchObject({ total: 2, nextCursor: null });
    expect(
      (await core.viral.listPosts(alice, { scope: "video" })).items.map((post) => post.externalId),
    ).toEqual([VIDEO_POST_ID]);
    expect((await core.viral.listPosts(alice, { scope: "all" })).total).toBe(2);
    expect(hot.counts).toEqual({ hot: 2, video: 1, all: 2, archived: 0, creators: 2 });
    // 计数卡不随筛选变化
    expect((await core.viral.listPosts(alice, { scope: "hot", type: "IMAGE" })).counts).toEqual(hot.counts);

    // 分页：一页一条，游标是已经看过的条数
    const page = await core.viral.listPosts(alice, { scope: "hot", limit: 1 });
    expect(page.items.map((post) => post.externalId)).toEqual([IMAGE_POST_ID]);
    expect(page.nextCursor).toBe(1);
    const next = await core.viral.listPosts(alice, { scope: "hot", limit: 1, cursor: 1 });
    expect(next.items.map((post) => post.externalId)).toEqual([VIDEO_POST_ID]);
    expect(next.nextCursor).toBeNull();

    // 归档后不再出现在默认范围里，管理员还能在“已归档”里找回来
    const video = await videoPost();
    const archived = await core.viral.setArchived(admin, video.id, { archived: true });
    expect(archived.archived).toBe(true);
    expect(await core.viral.listPosts(alice, { scope: "hot" })).toMatchObject({ total: 1, nextCursor: null });
    expect((await core.viral.listPosts(alice, { scope: "archived" })).items.map((post) => post.id)).toEqual([
      video.id,
    ]);
    expect((await core.viral.listPosts(alice, { scope: "all" })).counts).toEqual({
      hot: 1,
      video: 0,
      all: 1,
      archived: 1,
      creators: 2,
    });
    expect((await core.viral.setArchived(admin, video.id, { archived: false })).archived).toBe(false);
  });

  it("搜索看作者、文案和来源标签", async () => {
    for (const query of ["thegrace", "secret garden", "街拍"]) {
      const found = await core.viral.listPosts(alice, { scope: "all", q: query });
      expect(
        found.items.map((post) => post.externalId),
        query,
      ).toEqual([VIDEO_POST_ID]);
    }
    expect(
      (await core.viral.listPosts(alice, { scope: "all", q: "nasa" })).items.map((post) => post.externalId),
    ).toEqual([IMAGE_POST_ID]);
    // 百分号不当通配符用
    expect((await core.viral.listPosts(alice, { scope: "all", q: "%" })).total).toBe(0);
  });

  it("拆解每人一份：别人看不到；再保存是覆盖；全部留空等于清掉", async () => {
    const post = await videoPost();

    const saved = await core.viral.saveBreakdown(alice, post.id, {
      hook: "前三秒先亮成品",
      note: "结尾引导收藏",
    });
    expect(saved.breakdown).toMatchObject({ hook: "前三秒先亮成品", structure: "", note: "结尾引导收藏" });

    expect((await core.viral.getPost(bob, post.id)).breakdown).toBeNull();
    expect((await core.viral.listPosts(bob, { scope: "all" })).items[0]?.breakdown).toBeNull();

    await core.viral.saveBreakdown(alice, post.id, { hook: "改过的钩子" });
    expect((await core.viral.getPost(alice, post.id)).breakdown).toMatchObject({
      hook: "改过的钩子",
      note: "",
    });

    await core.viral.saveBreakdown(alice, post.id, {});
    expect((await core.viral.getPost(alice, post.id)).breakdown).toBeNull();

    const readOnly = { userId: bob.userId, via: "api" as const, scopes: ["viral:read" as const] };
    expect((await errorOf(core.viral.saveBreakdown(readOnly, post.id, { hook: "x" }))).code).toBe(
      "FORBIDDEN",
    );
    expect((await errorOf(core.viral.saveBreakdown(alice, randomUUID(), { hook: "x" }))).code).toBe(
      "NOT_FOUND",
    );
  });

  it("“参考它创作”的摘要不超过 300 个字符，带上作者和文案；拆解过的再带上开头钩子", async () => {
    const post = await videoPost();

    const plain = await core.viral.getIdeaSeed(bob, post.id);
    expect(plain.postId).toBe(post.id);
    expect(plain.text.length).toBeLessThanOrEqual(300);
    expect(plain.text).toContain("@thegracecoat");
    expect(plain.text).toContain("secret garden");
    expect(plain.text).not.toContain("前三秒");

    await core.viral.saveBreakdown(alice, post.id, { hook: "前三秒先亮成品", bgm: "轻爵士" });
    const seeded = await core.viral.getIdeaSeed(alice, post.id);
    expect(seeded.text).toContain("前三秒先亮成品");
    expect(seeded.text.length).toBeLessThanOrEqual(300);
    // 不存在的帖子按“不存在”处理
    expect((await errorOf(core.viral.getIdeaSeed(alice, randomUUID()))).code).toBe("NOT_FOUND");
  });

  it("帖子编号不是 UUID 时按输入有误返回，不当成服务故障", async () => {
    // 地址上随手拼的编号（比如 "abc"）带着去查库会被数据库拒绝，调用方看到的应该是“输入有误”
    expect((await errorOf(core.viral.getPost(alice, "abc"))).code).toBe("VALIDATION");
    expect((await errorOf(core.viral.saveBreakdown(alice, "1", { hook: "x" }))).code).toBe("VALIDATION");
    expect((await errorOf(core.viral.setArchived(admin, "1", { archived: true }))).code).toBe("VALIDATION");
    expect((await errorOf(core.viral.getIdeaSeed(alice, "../etc/passwd"))).code).toBe("VALIDATION");
  });

  it("读取媒体文件前先核对权限；键不存在返回 null", async () => {
    const post = await videoPost();
    const video = post.media.find((item) => item.kind === "video");
    if (!video) throw new Error("应有视频");

    const key = video.url.replace("/files/viral/", "");
    // 返回的是存储里的键（带 viral/ 子目录），网页拿它去存放处读文件
    expect(await core.viral.findReadableMedia(alice, key)).toEqual({
      mimeType: "video/mp4",
      storageKey: `viral/${post.id}/${VIDEO_FILE}`,
    });
    expect(await core.viral.findReadableMedia(alice, "viral/nothing/none.mp4")).toBeNull();
    // 授权素材库那边的键不归这里管
    expect(await core.viral.findReadableMedia(alice, "upload/abc.png")).toBeNull();
    const outsider = { userId: alice.userId, via: "api" as const, scopes: ["content:read" as const] };
    expect((await errorOf(core.viral.findReadableMedia(outsider, key))).code).toBe("FORBIDDEN");
  });
});
