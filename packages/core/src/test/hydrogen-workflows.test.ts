// Hydrogen 多模态工作流与 9:16 授权图短视频合成测试：
// 1. 爆款视频+图片多模态拆解、我方产品改编建议、个人拆解隔离与推荐切入角度带入创作；
// 2. 编辑器内 Hydrogen 稿件诊断建议、跨人访问保护与一键采用润色方案；
// 3. 看授权视频/图片自动写稿（独立建稿模式与现有稿件候选预览采用模式）；
// 4. 短视频分镜脚本 + 真实 FFmpeg 9:16 1080x1920 MP4 合成、授权期限严格继承与 requestId 幂等。
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { assetTable, brandTable, getDb } from "@geo-platform/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matchesVideoMime } from "../images.ts";
import { defaultVideoSynthesizer } from "../index.ts";
import {
  actorOf,
  CONTENT_ADVICE_OUTPUT,
  confirmInput,
  createEmployee,
  createTestCore,
  errorOf,
  scriptedGateway,
  seedCatalogForTest,
  VIDEO_DRAFT_OUTPUT,
  VIRAL_BREAKDOWN_OUTPUT,
  VIRAL_COMMENT_INSIGHT_OUTPUT,
} from "./helpers.ts";
import {
  COVER_FILE,
  exportedVideoPost,
  type InstaHubFixture,
  makeInstaHubDir,
  memoryStore,
  rankItem,
  VIDEO_FILE,
  VIDEO_POST_ID,
} from "./instahub-fixture.ts";

/** 最小合法 MP4 文件头（ftyp isom），用于快速业务规则测试；另有一条用例专门验证真实 FFmpeg 合成 1080x1920 MP4。 */
const FAKE_MP4_BYTES = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73,
  0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
]);

describe("Hydrogen 多模态拆解、诊断改稿、看片写稿与 9:16 短视频合成", () => {
  let hub: InstaHubFixture;

  beforeEach(async () => {
    await seedCatalogForTest();
    hub = await makeInstaHubDir();
  });

  afterEach(async () => {
    await hub.remove();
  });

  it("Hydrogen 多模态拆解爆款视频与封面：传递媒体字节、沉淀改编建议与 3 个切入点，且每人拆解严格隔离", async () => {
    const llm = scriptedGateway();
    llm.model = "gemini-4-hydrogen-medium";
    const store = memoryStore();
    const { core } = createTestCore(llm, { assetStore: store.store });

    const admin = actorOf(await createEmployee(core, { username: "hy_admin", role: "admin" }));
    const alice = actorOf(
      await createEmployee(core, { username: "hy_alice", role: "member", postingEligible: true }),
    );
    const bob = actorOf(await createEmployee(core, { username: "hy_bob", role: "member" }));

    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n`,
      "out/rank.json": `[${rankItem(1)}]`,
      "out/comments.jsonl": `${JSON.stringify({
        platform: "instagram",
        endpoint: `i.instagram.com/api/v1/media/${VIDEO_POST_ID}/stream_comments/`,
        media_id: VIDEO_POST_ID,
        comment_id: "1890001",
        user_id: "7701",
        username: "commuter_alex",
        text: "Does this pendant work hands-free with iPhone and how much is it?",
        created_at: 1781455000,
        reply_count: 2,
        like_count: 35,
      })}\n`,
    });
    await hub.putMedia(VIDEO_FILE, "fake-viral-video-bytes");
    await hub.putMedia(COVER_FILE, "fake-viral-cover-bytes");

    await core.viral.setSource(admin, { dir: hub.dir });
    await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });

    const posts = (await core.viral.listPosts(alice, { scope: "all" })).items;
    const viralPost = posts[0];
    expect(viralPost).toBeDefined();
    if (!viralPost) return;

    const reqId = randomUUID();
    const job = await core.generation.requestViralBreakdown(alice, {
      requestId: reqId,
      postId: viralPost.id,
      focusNote: "重点拆解前 3 秒钩子与通勤卖点结合",
    });
    // 幂等：同一个 requestId 重复请求返回同一任务，不重复扣额度
    const replayed = await core.generation.requestViralBreakdown(alice, {
      requestId: reqId,
      postId: viralPost.id,
    });
    expect(replayed.id).toBe(job.id);

    await core.generation.runJob(job.id);

    // 验证多模态附件（1 段视频 + 1 张封面图）与高赞强相关评论洞察一并送入了 Hydrogen 网关
    expect(llm.mediaCalls[0]).toHaveLength(2);
    expect(llm.mediaCalls[0]?.map((m) => m.kind)).toEqual(["video", "image"]);
    expect(llm.prompts[0]).toContain("<<<AUDIENCE_COMMENTS");
    expect(llm.prompts[0]).toContain("commuter_alex");

    const alicePost = await core.viral.getPost(alice, viralPost.id);
    expect(alicePost.breakdown).toMatchObject({
      hook: VIRAL_BREAKDOWN_OUTPUT.hook,
      suggestion: VIRAL_BREAKDOWN_OUTPUT.suggestion,
      suggestedAngles: VIRAL_BREAKDOWN_OUTPUT.suggestedAngles,
      analyzedByModel: "gemini-4-hydrogen-medium",
    });

    // 个人记录隔离：Bob 看不见 Alice 的 Hydrogen 拆解
    const bobPost = await core.viral.getPost(bob, viralPost.id);
    expect(bobPost.breakdown).toBeNull();

    // 选择第 1 个推荐切入角度带入创作，视频帖默认推荐 short_video 模式
    const seed = await core.viral.getIdeaSeed(alice, viralPost.id, { angleIndex: 0 });
    expect(seed.recommendedFormat).toBe("short_video");
    expect(seed.text).toContain("选定切入角度：");
    expect(seed.text).toContain(VIRAL_BREAKDOWN_OUTPUT.suggestedAngles[0] ?? "");
  });

  it("编辑器内 Hydrogen 诊断当前稿件并一键采用润色文案与分镜：生成待确认新版本且严格校验归属", async () => {
    const llm = scriptedGateway();
    const store = memoryStore();
    const { core } = createTestCore(llm, { assetStore: store.store });
    const db = getDb();

    const alice = actorOf(
      await createEmployee(core, { username: "adv_alice", role: "member", postingEligible: true }),
    );
    const bob = actorOf(await createEmployee(core, { username: "adv_bob", role: "member" }));

    const [brand] = await db.select({ id: brandTable.id }).from(brandTable).limit(1);
    if (!brand) throw new Error("missing brand");
    await store.store.put("upload/prod.png", new Uint8Array([137, 80, 78, 71]), "image/png");
    const [asset] = await db
      .insert(assetTable)
      .values({
        brandId: brand.id,
        ownerId: alice.userId,
        kind: "image",
        storageKey: "upload/prod.png",
        url: "/files/assets/upload/prod.png",
        mimeType: "image/png",
        bytes: 4,
        licenseSource: "品牌实拍图",
        licenseType: "long_term",
        createdBy: alice.userId,
      })
      .returning({ id: assetTable.id });
    if (!asset) throw new Error("missing asset");

    const draft = await core.content.saveDraft(alice, {
      requestId: randomUUID(),
      title: "Initial manual title",
      body: "Initial manual body about our pendant.",
      assetIds: [asset.id],
    });
    const v1 = draft.currentVersion;
    expect(v1?.versionNo).toBe(1);
    if (!v1) return;

    // 他人请求诊断报 NOT_FOUND，不泄露稿件存在
    const forbidden = await errorOf(
      core.generation.requestContentAdvice(bob, {
        requestId: randomUUID(),
        contentId: draft.id,
      }),
    );
    expect(forbidden.code).toBe("NOT_FOUND");

    const adviceJob = await core.generation.requestContentAdvice(alice, {
      requestId: randomUUID(),
      contentId: draft.id,
      targetPlacement: "reels",
      focusNote: "适合 Reels 竖屏发布",
    });
    await core.generation.runJob(adviceJob.id);

    // 诊断本身不破坏原版本草稿状态，只把建议挂到该版本上
    const diagnosed = await core.content.getContentDetail(alice, draft.id);
    expect(diagnosed.currentVersion?.versionNo).toBe(1);
    expect(diagnosed.currentVersion?.status).toBe("draft");
    expect(diagnosed.currentVersion?.aiAdvice?.overallSummary).toBe(CONTENT_ADVICE_OUTPUT.overallSummary);

    // 一键采用润色方案：新建 v2 待确认版本，保留已选素材并带上优化后分镜
    const adopted = await core.generation.adoptContentAdvice(alice, {
      contentId: draft.id,
      baseVersionId: v1.id,
    });
    expect(adopted.currentVersion?.versionNo).toBe(2);
    expect(adopted.currentVersion?.status).toBe("pending_confirmation");
    expect(adopted.currentVersion?.sourceType).toBe("ai");
    expect(adopted.currentVersion?.title).toBe(CONTENT_ADVICE_OUTPUT.rewrittenTitle);
    expect(adopted.currentVersion?.body).toBe(CONTENT_ADVICE_OUTPUT.rewrittenBody);
    expect(adopted.currentVersion?.contentFormat).toBe("short_video");
    expect(adopted.currentVersion?.videoScript?.hookLine).toBe(VIDEO_DRAFT_OUTPUT.videoScript.hookLine);
    expect(adopted.currentVersion?.assets.map((a) => a.id)).toEqual([asset.id]);
  });

  it("Hydrogen 看已上传视频素材自动写稿：支持直接新建待确认短视频稿件，也支持作为现有稿件候选采用", async () => {
    const llm = scriptedGateway();
    const store = memoryStore();
    const { core } = createTestCore(llm, { assetStore: store.store });
    const db = getDb();

    const alice = actorOf(await createEmployee(core, { username: "asset_alice", role: "member" }));
    const [brand] = await db.select({ id: brandTable.id }).from(brandTable).limit(1);
    if (!brand) throw new Error("missing brand");

    await store.store.put("upload/clip.mp4", FAKE_MP4_BYTES, "video/mp4");
    const [videoAsset] = await db
      .insert(assetTable)
      .values({
        brandId: brand.id,
        ownerId: alice.userId,
        kind: "video",
        storageKey: "upload/clip.mp4",
        url: "/files/assets/upload/clip.mp4",
        mimeType: "video/mp4",
        bytes: FAKE_MP4_BYTES.byteLength,
        licenseSource: "内部拍摄成片",
        licenseType: "long_term",
        createdBy: alice.userId,
      })
      .returning({ id: assetTable.id });
    if (!videoAsset) throw new Error("missing videoAsset");

    // 1. 新建模式（/contents/new 选好视频后一键出稿）
    const directJob = await core.generation.requestAssetDraft(alice, {
      requestId: randomUUID(),
      assetIds: [videoAsset.id],
      contentFormat: "short_video",
      hint: "通勤佩戴实拍",
    });
    await core.generation.runJob(directJob.id);

    const finishedJob = await core.generation.getJob(alice, directJob.id);
    expect(finishedJob.status).toBe("succeeded");
    expect(finishedJob.contentId).toBeTruthy();
    if (!finishedJob.contentId) return;

    const createdContent = await core.content.getContentDetail(alice, finishedJob.contentId);
    expect(createdContent.currentVersion?.status).toBe("pending_confirmation");
    expect(createdContent.currentVersion?.contentFormat).toBe("short_video");
    expect(createdContent.currentVersion?.videoScript?.scenes).toHaveLength(2);
    expect(createdContent.currentVersion?.assets.map((a) => a.id)).toEqual([videoAsset.id]);

    // 2. 现有稿件候选模式（预览后再采用）
    const baseVersionId = createdContent.currentVersion?.id ?? "";
    const candidateJob = await core.generation.requestAssetDraft(alice, {
      requestId: randomUUID(),
      contentId: createdContent.id,
      assetIds: [videoAsset.id],
      hint: "换成旅行开箱角度",
    });
    await core.generation.runJob(candidateJob.id);

    const previewed = await core.generation.getJob(alice, candidateJob.id);
    expect(previewed.preview?.title).toBe(VIDEO_DRAFT_OUTPUT.title);

    const adopted = await core.generation.adoptIdeaCandidate(alice, {
      contentId: createdContent.id,
      jobId: candidateJob.id,
      baseVersionId,
    });
    expect(adopted.currentVersion?.versionNo).toBe(2);
    expect(adopted.currentVersion?.status).toBe("pending_confirmation");
  });

  it("短视频合成严格继承源授权图片最短有效期、按 requestId 幂等，并能通过本机 FFmpeg 真实产出 1080x1920 MP4", async () => {
    const store = memoryStore();
    let synthCalls = 0;
    const { core } = createTestCore(scriptedGateway(), {
      assetStore: store.store,
      videoSynthesizer: async () => {
        synthCalls += 1;
        return { data: FAKE_MP4_BYTES, width: 1080, height: 1920, durationSec: 7 };
      },
    });
    const db = getDb();
    const alice = actorOf(
      await createEmployee(core, { username: "synth_alice", role: "member", postingEligible: true }),
    );

    const [brand] = await db.select({ id: brandTable.id }).from(brandTable).limit(1);
    if (!brand) throw new Error("missing brand");

    const demoPngPath = path.resolve(
      import.meta.dirname,
      "../../../../apps/web/public/assets/demo/pendant-warm.png",
    );
    const realPngBytes = new Uint8Array(await readFile(demoPngPath));
    await store.store.put("upload/dated-img.png", realPngBytes, "image/png");

    const validUntil = new Date("2027-06-30T15:59:59.999Z");
    const [datedImage] = await db
      .insert(assetTable)
      .values({
        brandId: brand.id,
        ownerId: alice.userId,
        kind: "image",
        storageKey: "upload/dated-img.png",
        url: "/files/assets/upload/dated-img.png",
        mimeType: "image/png",
        bytes: realPngBytes.byteLength,
        width: 1080,
        height: 1080,
        licenseSource: "供应商阶段授权图",
        licenseType: "dated",
        licenseValidUntil: validUntil,
        createdBy: alice.userId,
      })
      .returning({ id: assetTable.id });
    if (!datedImage) throw new Error("missing datedImage");

    const draft = await core.content.saveDraft(alice, {
      requestId: randomUUID(),
      title: "Travel Light with AIGUTTA",
      body: "Hands-free everyday pendant compatible with mainstream smartphones.",
      contentFormat: "short_video",
      videoScript: VIDEO_DRAFT_OUTPUT.videoScript,
      assetIds: [datedImage.id],
    });
    const v1Id = draft.currentVersion?.id ?? "";

    const synthReqId = randomUUID();
    const first = await core.generation.synthesizeVideo(alice, {
      requestId: synthReqId,
      contentId: draft.id,
      baseVersionId: v1Id,
      imageAssetIds: [datedImage.id],
    });
    // 幂等重放：不重复跑合成器，也不重复建新版本
    const second = await core.generation.synthesizeVideo(alice, {
      requestId: synthReqId,
      contentId: draft.id,
      baseVersionId: v1Id,
      imageAssetIds: [datedImage.id],
    });

    expect(synthCalls).toBe(1);
    expect(second.videoAsset.id).toBe(first.videoAsset.id);
    expect(first.videoAsset.kind).toBe("video");
    expect(first.videoAsset.mimeType).toBe("video/mp4");
    expect(first.videoAsset.width).toBe(1080);
    expect(first.videoAsset.height).toBe(1920);
    // 关键合规红线：源图片有期限时，合成成片必须继承相同到期时间，绝不放大成长期授权
    expect(first.videoAsset.licenseType).toBe("dated");
    expect(first.videoAsset.licenseValidUntil?.toISOString()).toBe(validUntil.toISOString());
    expect(first.content.currentVersion?.versionNo).toBe(2);
    expect(first.content.currentVersion?.status).toBe("pending_confirmation");
    expect(first.content.currentVersion?.assets[0]?.id).toBe(first.videoAsset.id);

    // 真实调用本机 FFmpeg + 高清透明排版图层合成一段 9:16 1080x1920 H.264 MP4，验证二进制容器合法
    const realMp4 = await defaultVideoSynthesizer({
      brandName: "AIGUTTA",
      productName: "AIGUTTA Pendant",
      title: "Hands-Free Everyday",
      script: {
        hookLine: "Hands-free capture in 3s",
        bgmStyle: "轻快节拍",
        ctaLine: "Tap link to download",
        scenes: [
          {
            index: 1,
            durationSec: 2,
            shotDescription: "产品特写",
            overlayText: "Lightweight everyday pendant",
            voiceover: "Meet AIGUTTA Pendant.",
          },
          {
            index: 2,
            durationSec: 2,
            shotDescription: "结尾引导",
            overlayText: "Tap the link to explore",
            voiceover: "Works with your smartphone.",
          },
        ],
      },
      images: [{ mimeType: "image/png", data: realPngBytes }],
    });
    expect(realMp4.width).toBe(1080);
    expect(realMp4.height).toBe(1920);
    expect(realMp4.durationSec).toBe(4);
    expect(realMp4.data.byteLength).toBeGreaterThan(4_000);
    expect(matchesVideoMime(realMp4.data, "video/mp4")).toBe(true);
  }, 30_000);

  it("无评论爆款帖闭环：输出手机直达码与采评命令 → 手机回传后普通运营只读同步单帖评论 → 按运营指令让 Hydrogen 深度看评论并转入创作", async () => {
    const llm = scriptedGateway();
    llm.model = "gemini-4-hydrogen-medium";
    const store = memoryStore();
    const { core } = createTestCore(llm, { assetStore: store.store });

    const admin = actorOf(await createEmployee(core, { username: "ci_admin", role: "admin" }));
    const alice = actorOf(
      await createEmployee(core, { username: "ci_alice", role: "member", postingEligible: true }),
    );
    const bob = actorOf(await createEmployee(core, { username: "ci_bob", role: "member" }));

    // 初次导入时只有帖子、没有点开过评论区（importedCommentCount === 0）
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n`,
      "out/rank.json": `[${rankItem(1)}]`,
    });
    await core.viral.setSource(admin, { dir: hub.dir });
    const fullImport = await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });

    const initialList = await core.viral.listPosts(alice, { scope: "all" });
    const post = initialList.items[0];
    expect(post).toBeDefined();
    if (!post) return;
    expect(post.importedCommentCount).toBe(0);
    expect(post.phoneDirect.qrTargetUrl).toContain("https://www.instagram.com/p/");
    expect(post.phoneDirect.instaHubCommand).toContain("python3 instahub.py browse --platform instagram");
    expect(post.phoneDirect.instaHubCommand).toContain("--open-comments && python3 instahub.py export");

    // 未回传评论时拒绝直接消耗 AI 配额发起评论分析
    const emptyErr = await errorOf(
      core.generation.requestViralCommentInsight(alice, {
        requestId: randomUUID(),
        postId: post.id,
        instruction: "看大家对续航和价格都在问什么",
      }),
    );
    expect(emptyErr.code).toBe("VALIDATION");

    // 模拟运营在手机打开评论区并执行 instaHub sync & export 回传到电脑后，out/comments.jsonl 新增真实评论与被动正文回声
    await hub.write({
      "out/comments.jsonl": [
        JSON.stringify({
          platform: "instagram",
          endpoint: "pando/media/caption",
          media_id: VIDEO_POST_ID,
          comment_id: `${VIDEO_POST_ID}_caption`,
          user_id: "9001",
          username: "creator_a",
          text: post.caption,
          created_at: 1781450000,
          reply_count: -1,
          like_count: -1,
        }),
        JSON.stringify({
          platform: "instagram",
          endpoint: `i.instagram.com/api/v1/media/${VIDEO_POST_ID}/stream_comments/`,
          media_id: VIDEO_POST_ID,
          comment_id: "1891001",
          user_id: "7801",
          username: "traveler_mia",
          text: "How long does the battery last on a full commute day and where can I buy this pendant?",
          created_at: 1781456000,
          reply_count: 1,
          like_count: 48,
        }),
        JSON.stringify({
          platform: "instagram",
          endpoint: `i.instagram.com/api/v1/media/${VIDEO_POST_ID}/stream_comments/`,
          media_id: VIDEO_POST_ID,
          comment_id: "1891002",
          parent_comment_id: "1891001",
          user_id: "9001",
          username: post.ownerUsername,
          text: "Lasts all day for my daily clips!",
          created_at: 1781456200,
          reply_count: 0,
          like_count: 12,
        }),
      ].join("\n"),
    });

    // 普通运营（member，含 viral:write，无需 admin）即可只读同步该帖已回传评论，且按 requestId 幂等、不污染管理员全量导入摘要
    const syncReqId = randomUUID();
    const sync1 = await core.viral.syncPostComments(alice, post.id, { requestId: syncReqId });
    const sync2 = await core.viral.syncPostComments(alice, post.id, { requestId: syncReqId });
    expect(sync1.totalComments).toBe(2);
    expect(sync2.totalComments).toBe(2);
    expect(sync1.post.featuredComments[0]?.authorUsername).toBe("traveler_mia");
    expect(sync1.post.featuredComments[0]?.badges).toEqual(
      expect.arrayContaining(["top_liked", "buying_intent"]),
    );

    const lastFullImport = await core.viral.lastImport();
    expect(lastFullImport?.batchId).toBe(fullImport.batchId);

    // 运营下达自定义指令让 Hydrogen 深度分析该帖评论区
    const insightReqId = randomUUID();
    const insightJob = await core.generation.requestViralCommentInsight(alice, {
      requestId: insightReqId,
      postId: post.id,
      instruction: "重点看大家对续航、指示灯和价格购买渠道的顾虑",
    });
    const replayedJob = await core.generation.requestViralCommentInsight(alice, {
      requestId: insightReqId,
      postId: post.id,
      instruction: "重点看大家对续航、指示灯和价格购买渠道的顾虑",
    });
    expect(replayedJob.id).toBe(insightJob.id);

    await core.generation.runJob(insightJob.id);

    expect(llm.prompts[0]).toContain("重点看大家对续航、指示灯和价格购买渠道的顾虑");
    expect(llm.prompts[0]).toContain("<<<VIEWER_COMMENTS");
    expect(llm.prompts[0]).toContain("traveler_mia");

    const alicePost = await core.viral.getPost(alice, post.id);
    expect(alicePost.commentInsight).toMatchObject({
      instruction: "重点看大家对续航、指示灯和价格购买渠道的顾虑",
      answer: VIRAL_COMMENT_INSIGHT_OUTPUT.answer,
      painPoints: VIRAL_COMMENT_INSIGHT_OUTPUT.painPoints,
      buyingSignals: VIRAL_COMMENT_INSIGHT_OUTPUT.buyingSignals,
      contentIdeas: VIRAL_COMMENT_INSIGHT_OUTPUT.contentIdeas,
      model: "gemini-4-hydrogen-medium",
    });

    // 个人记录隔离：Bob 看不到 Alice 的评论洞察，但能看到全公司共享的已同步评论
    const bobPost = await core.viral.getPost(bob, post.id);
    expect(bobPost.importedCommentCount).toBe(2);
    expect(bobPost.commentInsight).toBeNull();

    // 清空手工拆解字段时保留已生成的评论洞察
    await core.viral.saveBreakdown(alice, post.id, { hook: "先记一笔钩子" });
    const afterClearBreakdown = await core.viral.saveBreakdown(alice, post.id, {});
    expect(afterClearBreakdown.breakdown).toBeNull();
    expect(afterClearBreakdown.commentInsight?.answer).toBe(VIRAL_COMMENT_INSIGHT_OUTPUT.answer);

    // 点击评论洞察衍生选题一键带入创作种子
    const seedFromInsight = await core.viral.getIdeaSeed(alice, post.id, {
      insightIdeaIndex: 0,
      format: "short_video",
    });
    expect(seedFromInsight.recommendedFormat).toBe("short_video");
    expect(seedFromInsight.text).toContain("评论洞察回应选题：");
    expect(seedFromInsight.text).toContain(VIRAL_COMMENT_INSIGHT_OUTPUT.contentIdeas[0] ?? "");
  });

  it("instaHub 真机单帖一键采评与真机发帖：页面一键驱动手机采评入库，且确认发布任务后可推手机确认页或一键直发回填回执", async () => {
    const store = memoryStore();
    let collectCalls = 0;
    const publishCalls: Array<{
      mode: string;
      platform: string;
      caption: string;
      hashtags: string[];
      hasMedia: boolean;
    }> = [];

    const { core } = createTestCore(scriptedGateway(), {
      assetStore: store.store,
      viralPhoneCollector: async (req) => {
        collectCalls += 1;
        await hub.write({
          "out/comments.jsonl": `${JSON.stringify({
            platform: req.platform,
            endpoint: `i.instagram.com/api/v1/media/${req.externalId}/stream_comments/`,
            media_id: req.externalId,
            comment_id: "1990001",
            user_id: "8801",
            username: "live_phone_viewer",
            text: "Can I order this lightweight pendant in the US right now? Price?",
            created_at: 1781460000,
            reply_count: 0,
            like_count: 66,
          })}\n`,
        });
        return {
          openedTarget: req.permalink ?? "",
          commentSheetOpened: true,
          newDeviceComments: 1,
          summary: "手机已打开原帖并采集评论区（本次手机新增回传记录 1 条）",
        };
      },
      phonePublisher: async (req) => {
        publishCalls.push({
          mode: req.mode,
          platform: req.platform,
          caption: req.caption,
          hashtags: req.hashtags,
          hasMedia: req.media !== null && req.media.bytes.byteLength > 0,
        });
        if (req.mode === "dry_run_stay") {
          return {
            instaHubTaskId: "dry12345",
            state: "dry_run",
            detail: "文案已填好并停在发布确认页",
            permalink: null,
            screenshotPath: "/tmp/dry12345-caption.png",
          };
        }
        return {
          instaHubTaskId: "pub67890",
          state: "published",
          detail: "Instagram 已成功发布",
          permalink: "https://www.instagram.com/p/CphonePub999/",
          screenshotPath: "/tmp/pub67890-caption.png",
        };
      },
    });

    const db = getDb();
    const admin = actorOf(await createEmployee(core, { username: "ph_admin", role: "admin" }));
    const ops = actorOf(
      await createEmployee(core, { username: "ph_ops", role: "member", postingEligible: true }),
    );
    const noPostOps = actorOf(
      await createEmployee(core, { username: "ph_viewer", role: "member", postingEligible: false }),
    );

    // 1. 页面点一下直接在手机打开原帖采集评论并入库（无需敲终端命令，按 requestId 幂等）
    await hub.write({
      "out/posts.jsonl": `${exportedVideoPost()}\n`,
      "out/rank.json": `[${rankItem(1)}]`,
    });
    await core.viral.setSource(admin, { dir: hub.dir });
    await core.viral.importFromInstaHub(admin, { requestId: randomUUID() });

    const viralPost = (await core.viral.listPosts(ops, { scope: "all" })).items[0];
    expect(viralPost?.importedCommentCount).toBe(0);
    if (!viralPost) return;

    const collectReqId = randomUUID();
    const collected1 = await core.viral.collectPostCommentsOnPhone(ops, viralPost.id, {
      requestId: collectReqId,
      screens: 3,
    });
    const collected2 = await core.viral.collectPostCommentsOnPhone(ops, viralPost.id, {
      requestId: collectReqId,
      screens: 3,
    });
    expect(collectCalls).toBe(1);
    expect(collected1.commentSheetOpened).toBe(true);
    expect(collected1.totalComments).toBe(1);
    expect(collected2.totalComments).toBe(1);
    expect(collected1.post.featuredComments[0]?.authorUsername).toBe("live_phone_viewer");

    // 2. 确认发布任务后经 instaHub 推送手机确认页（--stay）与一键直发回填回执（--publish）
    const [brand] = await db.select({ id: brandTable.id }).from(brandTable).limit(1);
    if (!brand) throw new Error("missing brand");
    await store.store.put("upload/phone- clip.mp4", FAKE_MP4_BYTES, "video/mp4");
    const [videoAsset] = await db
      .insert(assetTable)
      .values({
        brandId: brand.id,
        ownerId: ops.userId,
        kind: "video",
        storageKey: "upload/phone- clip.mp4",
        url: "/files/assets/upload/phone- clip.mp4",
        mimeType: "video/mp4",
        bytes: FAKE_MP4_BYTES.byteLength,
        licenseSource: "品牌授权成片",
        licenseType: "long_term",
        createdBy: ops.userId,
      })
      .returning({ id: assetTable.id });
    if (!videoAsset) throw new Error("missing videoAsset");

    await core.promotion.setConfig(admin, {
      appName: "AIGUTTA App",
      campaignCode: "CAMP-PHONE-1",
      landingUrl: "https://aigutta.com/download",
      iosStoreUrl: "https://apps.apple.com/us/app/aigutta/id6740000001",
      androidStoreUrl: "https://play.google.com/store/apps/details?id=com.aigutta.app",
      shortLinkDomain: "go.aigutta.com",
      integrationStatus: "verified",
      note: "真机发帖短链核验",
    });

    const draft = await core.content.saveDraft(ops, {
      requestId: randomUUID(),
      title: "Hands-Free Everyday Pendant",
      body: "Lightweight everyday pendant built for commuters.",
      hashtags: ["#AIGUTTA", "#SmartPendant"],
      contentFormat: "short_video",
      videoScript: VIDEO_DRAFT_OUTPUT.videoScript,
      assetIds: [videoAsset.id],
    });
    await core.promotion.ensureMasterLink(ops, {
      requestId: randomUUID(),
      contentId: draft.id,
      entryType: "post",
      mode: "direct",
    });

    const confirmed = await core.publishing.confirm(ops, confirmInput(draft.currentVersion?.id ?? ""));

    // 无发帖资格员工（或无 publish:confirm 的默认 Bot 令牌）绝不能调用真机发帖
    const noScopeErr = await errorOf(
      core.publishing.publishOnPhone(noPostOps, confirmed.id, {
        requestId: randomUUID(),
        mode: "dry_run_stay",
      }),
    );
    expect(noScopeErr.code).toBe("FORBIDDEN");

    // 2a. 推到手机停在确认页（dry_run_stay）：自动拼接本平台 ?src=instagram&pub=PUB-... 专属短链，任务转入待对账
    const stayReqId = randomUUID();
    const stayRes = await core.publishing.publishOnPhone(ops, confirmed.id, {
      requestId: stayReqId,
      mode: "dry_run_stay",
    });
    const stayReplay = await core.publishing.publishOnPhone(ops, confirmed.id, {
      requestId: stayReqId,
      mode: "dry_run_stay",
    });
    expect(publishCalls).toHaveLength(1);
    expect(stayRes.status).toBe("reconciling");
    expect(stayReplay.instaHubTaskId).toBe("dry12345");
    expect(publishCalls[0]?.hasMedia).toBe(true);
    expect(publishCalls[0]?.caption).toContain("src=instagram");
    expect(publishCalls[0]?.caption).toContain(`pub=${confirmed.code}`);

    // 2b. 一键真机直发（publish）：拿到真实 permalink 后自动写入有效回执并将任务标为 succeeded
    const liveRes = await core.publishing.publishOnPhone(ops, confirmed.id, {
      requestId: randomUUID(),
      mode: "publish",
    });
    expect(publishCalls).toHaveLength(2);
    expect(liveRes.status).toBe("succeeded");
    expect(liveRes.receipt?.postUrl).toBe("https://www.instagram.com/p/CphonePub999");
  });
});
