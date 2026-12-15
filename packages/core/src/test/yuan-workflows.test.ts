// 猿叔 AI 内容与达人工作流 5 大模块全链路测试：
// 1. 低粉爆款识别（播粉比/赞粉比/藏赞比）+ 带货求购转化钩子识别 + 单帖链接秒抓无水印入库（幂等）；
// 2. 达人极速审核台：近 12 帖中位数波动柱状图、低流异常预警、垂类场景标签、个性化破冰草稿、A/D/S 分流与跨人隐私隔离；
// 3. 剪同款拍摄单 + 单镜头切片素材库：双语词元/二元组余弦相似度自动推荐、镜头绑定状态流转与剪映专业版草稿导出；
// 4. 双版零 Token 短视频合成（1:1 原款节奏复刻版 + Remix 混剪变体版）：真实 FFmpeg 1080×1920 H.264 MP4 产出与最短授权期限继承；
// 5. 渠道与采集词入池转化漏斗报告及零产出低效词自动预警。

import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchesVideoMime } from "../images.ts";
import { defaultDualVideoSynthesizer, detectViralUrlTarget } from "../index.ts";
import { actorOf, createEmployee, createTestCore, errorOf, seedCatalogForTest } from "./helpers.ts";
import {
  COVER_FILE,
  exportedVideoPost,
  type InstaHubFixture,
  makeInstaHubDir,
  memoryStore,
  VIDEO_FILE,
} from "./instahub-fixture.ts";

const FAKE_MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73,
  0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);

function makeSolidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crc32 = (buf: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i] ?? 0;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const idx = rowStart + 1 + x * 4;
      raw[idx] = rgb[0];
      raw[idx + 1] = rgb[1];
      raw[idx + 2] = rgb[2];
      raw[idx + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

describe("猿叔 5 大模块：低粉爆款/单链秒抓、达人极速审核台、剪同款拍摄单/切片库、FFmpeg 双版合成与采集漏斗", () => {
  let hub: InstaHubFixture;

  beforeEach(async () => {
    await seedCatalogForTest();
    hub = await makeInstaHubDir();
  });

  afterEach(async () => {
    await hub.remove();
  });

  it("模块 1 & 5：单链识别、单链秒抓无水印入库（幂等）、低粉爆款与转化钩子快筛及零产出低效词漏斗预警", async () => {
    expect(detectViralUrlTarget("https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789")).toEqual({
      platform: "xiaohongshu",
      targetSpec: "note:67a1b2c3d4e5f60123456789",
      externalIdHint: "67a1b2c3d4e5f60123456789",
    });
    expect(detectViralUrlTarget("https://www.youtube.com/shorts/abcDEF12345")).toEqual({
      platform: "youtube",
      targetSpec: "watch:abcDEF12345",
      externalIdHint: "abcDEF12345",
    });
    expect(
      detectViralUrlTarget("https://www.kickstarter.com/projects/aigutta/pendant-recorder"),
    ).toMatchObject({
      platform: "kickstarter",
      externalIdHint: "pendant-recorder",
    });

    const store = memoryStore();
    let ingestCalls = 0;
    const { core } = createTestCore(undefined, {
      assetStore: store.store,
      viralUrlIngestor: async (req) => {
        ingestCalls += 1;
        const xhsId = "67a1b2c3d4e5f60123456789";
        await hub.write({
          "out/posts.jsonl": `${JSON.stringify({
            platform: "xiaohongshu",
            schema_v: 1,
            captured_at: "2026-12-15 01:00:00",
            source: "passive",
            via: ["search:AI录音"],
            id: xhsId,
            permalink: req.url,
            owner_id: "u_xhs_1",
            owner_username: "tech_reviewer_amy",
            caption: "开会不用手记纪要了！评论区扣 666 发你同款链接 #AI录音",
            taken_at: 1781449754,
            post_type: "VIDEO",
            like_count: 860,
            save_count: 490,
            comment_count: 95,
            play_count: 28000,
          })}\n`,
          "out/comments.jsonl": `${JSON.stringify({
            platform: "xiaohongshu",
            media_id: xhsId,
            comment_id: "c1",
            author_username: "buyer_tom",
            text: "请问这个录音卡多少钱？哪里买？求链接！",
            like_count: 15,
            captured_at: "2026-12-15 01:01:00",
          })}\n`,
        });
        await writeFile(path.join(hub.dir, "media", `${xhsId}_vid0_abcd123456.mp4`), FAKE_MP4_BYTES);
        await writeFile(
          path.join(hub.dir, "media", `${xhsId}_img0_abcd123456.jpg`),
          new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        );
        return {
          platform: req.platform,
          openedTarget: req.targetSpec,
          externalIdHint: req.externalIdHint,
          summary: "已抓取小红书单帖原片与评论",
        };
      },
    });

    const admin = actorOf(await createEmployee(core, { username: "m1_admin", role: "admin" }));
    const ops = actorOf(await createEmployee(core, { username: "m1_ops", role: "member" }));
    await core.viral.setSource(admin, { dir: hub.dir });

    const reqId = randomUUID();
    const first = await core.viral.ingestUrl(ops, {
      requestId: reqId,
      url: "https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789",
    });
    const duplicate = await core.viral.ingestUrl(ops, {
      requestId: reqId,
      url: "https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789",
    });
    expect(ingestCalls).toBe(1);
    expect(duplicate.post.id).toBe(first.post.id);
    expect(first.created).toBe(true);
    expect(first.mediaCopied).toBe(2);
    expect(first.commentsImported).toBe(1);
    expect(first.post.isLowFollowerViral).toBe(true);
    expect(first.post.hasCommerceCta).toBe(true);
    expect(first.post.commerceCtaSignals).toEqual(expect.arrayContaining(["评论关键词导流", "求购问价×1"]));

    const noisePosts = [1, 2, 3]
      .map((n) =>
        JSON.stringify({
          platform: "instagram",
          schema_v: 1,
          captured_at: "2026-12-15 01:10:00",
          source: "passive",
          via: ["#noise_tag"],
          id: `90000000000000000${n}`,
          shortcode: `NOISE${n}`,
          permalink: `https://www.instagram.com/p/NOISE${n}/`,
          owner_username: `big_celeb_${n}`,
          caption: "Sunny Sunday afternoon walk",
          taken_at: 1781449754,
          post_type: "IMAGE",
          like_count: 12,
          comment_count: 0,
        }),
      )
      .join("\n");
    const xhsLine = JSON.stringify({
      platform: "xiaohongshu",
      schema_v: 1,
      captured_at: "2026-12-15 01:00:00",
      source: "passive",
      via: ["search:AI录音"],
      id: "67a1b2c3d4e5f60123456789",
      permalink: "https://www.xiaohongshu.com/explore/67a1b2c3d4e5f60123456789",
      owner_id: "u_xhs_1",
      owner_username: "tech_reviewer_amy",
      caption: "开会不用手记纪要了！评论区扣 666 发你同款链接 #AI录音",
      taken_at: 1781449754,
      post_type: "VIDEO",
      like_count: 860,
      save_count: 490,
      comment_count: 95,
      play_count: 28000,
    });
    await hub.write({ "out/posts.jsonl": `${xhsLine}\n${noisePosts}\n` });
    await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });

    const lowViralOnly = await core.viral.listPosts(ops, {
      scope: "all",
      lowFollowerViral: true,
      hasCommerceCta: true,
      sortBy: "low_follower_ratio",
    });
    expect(lowViralOnly.total).toBe(1);
    expect(lowViralOnly.items[0]?.ownerUsername).toBe("tech_reviewer_amy");

    const funnel = await core.viral.getFunnelReport(ops);
    expect(funnel.totalActivePosts).toBe(4);
    expect(funnel.lowFollowerViralPosts).toBe(1);
    expect(funnel.zeroYieldSources.map((s) => s.key)).toContain("instagram:#noise_tag");
  });

  it("模块 2：达人审核台中位数波动柱状图、低流预警、个性化破冰草稿、A/D/S 幂等分流与跨人隐私隔离", async () => {
    const store = memoryStore();
    const { core } = createTestCore(undefined, { assetStore: store.store });
    const admin = actorOf(await createEmployee(core, { username: "m2_admin", role: "admin" }));
    const alice = actorOf(await createEmployee(core, { username: "m2_alice", role: "member" }));
    const bob = actorOf(await createEmployee(core, { username: "m2_bob", role: "member" }));

    const creatorPosts = [
      { id: "81001", plays: 18000, likes: 920, cap: "Desk setup & AI meeting voice recorder workflow" },
      { id: "81002", plays: 14000, likes: 710, cap: "Everyday carry pendant for hands-free lecture notes" },
      { id: "81003", plays: 420, likes: 12, cap: "Random blurry test clip" },
      { id: "81004", plays: 22000, likes: 1350, cap: "Commute wearable tech unboxing review" },
    ]
      .map((p, i) =>
        JSON.stringify({
          platform: "tiktok",
          schema_v: 1,
          captured_at: `2026-12-15 02:0${i}:00`,
          source: "passive",
          via: ["search:ai voice recorder"],
          id: p.id,
          permalink: `https://www.tiktok.com/@edc_jason/video/${p.id}`,
          owner_username: "edc_jason",
          caption: p.cap,
          taken_at: 1781400000 + i * 3600,
          post_type: "VIDEO",
          like_count: p.likes,
          play_count: p.plays,
        }),
      )
      .join("\n");

    const brandPost = JSON.stringify({
      platform: "tiktok",
      schema_v: 1,
      captured_at: "2026-12-15 02:09:00",
      source: "passive",
      via: ["search:plaud"],
      id: "82001",
      permalink: "https://www.tiktok.com/@competitor_official_store/video/82001",
      owner_username: "competitor_official_store",
      caption: "Official store launch",
      taken_at: 1781410000,
      post_type: "VIDEO",
      like_count: 50,
      play_count: 600,
    });

    await hub.write({ "out/posts.jsonl": `${creatorPosts}\n${brandPost}\n` });
    await core.viral.setSource(admin, { dir: hub.dir });
    await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });

    const list = await core.creators.list(alice, { limit: 20 });
    const jason = list.items.find((c) => c.username === "edc_jason");
    const brandAcc = list.items.find((c) => c.username === "competitor_official_store");
    if (!jason || !brandAcc) throw new Error("预期达人已沉淀入库");

    expect(brandAcc.isLikelyBrandAccount).toBe(true);
    expect(jason.preScreenScore > brandAcc.preScreenScore).toBe(true);
    expect(jason.medianPlayCount).toBe(16000);
    expect(jason.lowTrafficPostCount).toBe(1);
    expect(jason.recentPostMetrics).toHaveLength(4);
    expect(jason.visualSceneTags.length).toBeGreaterThanOrEqual(2);
    expect(jason.suggestedIcebreaker).toContain("AIGUTTA");

    const approveReqId = randomUUID();
    const triaged = await core.creators.triage(alice, jason.id, {
      requestId: approveReqId,
      decision: "approve",
      contact: "jason.collab@creator.io",
      outreachDraft: jason.suggestedIcebreaker,
    });
    const triagedDup = await core.creators.triage(alice, jason.id, {
      requestId: approveReqId,
      decision: "approve",
      contact: "jason.collab@creator.io",
    });
    expect(triagedDup.creator.id).toBe(jason.id);
    expect(triaged.creator.ownerId).toBe(alice.userId);
    expect(triaged.gmailComposeUrl).toContain("mail.google.com");
    expect(triaged.mailtoUrl).toContain("mailto:jason.collab%40creator.io");

    const bobView = await core.creators.get(bob, jason.id);
    expect(bobView.contact).toBeNull();
    expect(bobView.outreachDraft).toBeNull();
    await expect(
      core.creators.triage(bob, jason.id, {
        requestId: randomUUID(),
        decision: "decline",
        rejectionReason: "other",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const declined = await core.creators.triage(bob, brandAcc.id, {
      requestId: randomUUID(),
      decision: "decline",
      rejectionReason: "brand_account",
    });
    expect(declined.creator.status).toBe("declined");
    expect(declined.creator.rejectionReason).toBe("brand_account");
  });

  it("模块 3 & 4：剪同款拍摄单、切片相似度自动匹配、真实 FFmpeg 双版零 Token 合成（1:1 复刻 + Remix）、授权有效期继承与剪映草稿导出", async () => {
    const store = memoryStore();
    const { core } = createTestCore(undefined, {
      assetStore: store.store,
      dualVideoSynthesizer: defaultDualVideoSynthesizer,
    });

    const admin = actorOf(await createEmployee(core, { username: "m3_admin", role: "admin" }));
    const creator = actorOf(
      await createEmployee(core, { username: "m3_creator", role: "member", postingEligible: true }),
    );

    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost(',"video_duration":8.4')}\n`,
    });
    await writeFile(path.join(hub.dir, "media", VIDEO_FILE), FAKE_MP4_BYTES);
    await writeFile(path.join(hub.dir, "media", COVER_FILE), new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));

    await core.viral.setSource(admin, { dir: hub.dir });
    await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });
    const viralPost = (await core.viral.listPosts(creator, { scope: "all" })).items[0];
    if (!viralPost) throw new Error("预期爆款参考视频帖已入库");

    const png1 = makeSolidPng(320, 480, [24, 68, 132]);
    const png2 = makeSolidPng(320, 480, [32, 110, 88]);
    const png3 = makeSolidPng(320, 480, [88, 52, 128]);

    const assetHook = await core.catalog.uploadAsset(creator, {
      requestId: randomUUID(),
      fileName: "hook-pendant.png",
      mimeType: "image/png",
      dataBase64: png1.toString("base64"),
      licenseSource: "我方摄影棚实拍 A",
      longTerm: true,
    });
    const assetDated = await core.catalog.uploadAsset(creator, {
      requestId: randomUUID(),
      fileName: "demo-smartphone.png",
      mimeType: "image/png",
      dataBase64: png2.toString("base64"),
      licenseSource: "签约模特限时授权 B",
      longTerm: false,
      licenseValidUntil: "2027-06-30",
    });
    const assetCta = await core.catalog.uploadAsset(creator, {
      requestId: randomUUID(),
      fileName: "cta-closeup.png",
      mimeType: "image/png",
      dataBase64: png3.toString("base64"),
      licenseSource: "我方摄影棚实拍 C",
      longTerm: true,
    });

    const clipHook = await core.shooting.createClip(creator, {
      requestId: randomUUID(),
      assetId: assetHook.id,
      title: "通勤第一视角轻触胸前 AIGUTTA 吊坠开场钩子",
      sceneDesc: "第一视角双手占满顺手轻触胸前吊坠 Hands-free capture",
      role: "hook",
      tags: ["第一视角", "佩戴", "通勤"],
      startSec: 0,
      endSec: 3.5,
    });
    const clipCta = await core.shooting.createClip(creator, {
      requestId: randomUUID(),
      assetId: assetCta.id,
      title: "结尾手托 AIGUTTA 吊坠微笑定格引导点击链接",
      sceneDesc: "佩戴定格留出底部行动引导字幕安全区 Tap link",
      role: "cta",
      tags: ["定格", "CTA"],
      startSec: 0,
      endSec: 3.2,
    });

    const order = await core.shooting.createOrder(creator, {
      requestId: randomUUID(),
      viralPostId: viralPost.id,
      focusNote: "突出通勤解放双手",
    });
    expect(order.shots.length).toBe(3);
    expect(order.status).toBe("draft");
    expect(order.propsChecklist.length).toBeGreaterThanOrEqual(3);
    expect(order.shots[0]?.recommendedClips[0]?.clipId).toBe(clipHook.id);
    expect(order.shots[0]?.recommendedClips[0]?.similarity).toBeGreaterThan(0.45);

    const prematureErr = await errorOf(
      core.shooting.synthesizeOrder(creator, order.id, { requestId: randomUUID() }),
    );
    expect(prematureErr.code).toBe("VALIDATION");

    const [shot1, shot2, shot3] = order.shots;
    if (!shot1 || !shot2 || !shot3) throw new Error("预期 3 个分镜槽位齐全");

    let updated = await core.shooting.updateShot(creator, order.id, shot1.id, {
      boundClipId: clipHook.id,
    });
    expect(updated.status).toBe("shooting");
    expect(updated.filledShotCount).toBe(1);

    updated = await core.shooting.updateShot(creator, order.id, shot2.id, {
      boundAssetId: assetDated.id,
    });
    updated = await core.shooting.updateShot(creator, order.id, shot3.id, {
      boundClipId: clipCta.id,
    });
    expect(updated.status).toBe("ready");
    expect(updated.filledShotCount).toBe(3);

    const jyDraft = await core.shooting.exportJianYingDraft(creator, order.id);
    expect(jyDraft.filename).toContain("jianying_draft.json");
    expect((jyDraft.draftContent.tracks as unknown[]).length).toBe(2);

    const synthReqId = randomUUID();
    const synthesized = await core.shooting.synthesizeOrder(creator, order.id, {
      requestId: synthReqId,
      createContentDraft: true,
    });
    expect(synthesized.status).toBe("synthesized");
    if (!synthesized.originalAsset || !synthesized.remixAsset || !synthesized.contentId) {
      throw new Error("预期双版成片与关联稿件均已生成");
    }
    expect(synthesized.originalAsset.id).not.toBe(synthesized.remixAsset.id);
    expect(synthesized.originalAsset.width).toBe(1080);
    expect(synthesized.originalAsset.height).toBe(1920);
    expect(synthesized.originalAsset.licenseType).toBe("dated");
    expect(synthesized.remixAsset.licenseType).toBe("dated");

    const origBytes = store.files.get(`generated/${synthesized.originalAsset.url.split("/").pop()}`);
    const remixBytes = store.files.get(`generated/${synthesized.remixAsset.url.split("/").pop()}`);
    if (!origBytes || !remixBytes) throw new Error("预期双版 MP4 字节已写入 AssetStore");
    expect(matchesVideoMime(origBytes, "video/mp4")).toBe(true);
    expect(matchesVideoMime(remixBytes, "video/mp4")).toBe(true);
    expect(origBytes.byteLength).toBeGreaterThan(2000);
    expect(remixBytes.byteLength).toBeGreaterThan(2000);

    const draftDetail = await core.content.getContentDetail(creator, synthesized.contentId);
    if (!draftDetail.currentVersion) throw new Error("预期新建稿件拥有当前版本");
    expect(draftDetail.currentVersion.status).toBe("draft");
    expect(draftDetail.currentVersion.contentFormat).toBe("short_video");
    expect(draftDetail.currentVersion.assets[0]?.id).toBe(synthesized.originalAsset.id);
  });
});
