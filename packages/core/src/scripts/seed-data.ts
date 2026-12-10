// 种子数据的实际内容：脚本与测试共用。可重复执行，已存在的记录会跳过。

import { appConfig } from "@geo-platform/config";
import {
  assetTable,
  brandTable,
  channelAccountTable,
  factVersionTable,
  getDb,
  keywordTable,
  knowledgeTable,
  productTable,
} from "@geo-platform/db";
import { DomainError } from "@geo-platform/shared";
import { and, eq } from "drizzle-orm";
import type { Core } from "../context.ts";

/** 产品资料全部是演示数据：PRD 没有给出真实规格，上线前由运营在受控后台替换。 */
const DEMO_FACTS = [
  "Product: AIGUTTA Pendant, a wearable pendant (DEMO DATA - replace before launch)",
  "Compatibility: works with mainstream smartphones (DEMO DATA - replace with the verified spec page)",
  "Wearing style: lightweight pendant for everyday wear (DEMO DATA)",
];

const DEMO_KEYWORDS = [
  { text: "wearable pendant", intent: "non_brand_selection", usage: "topic" },
  { text: "hands-free wearable", intent: "scenario", usage: "topic" },
  { text: "smart necklace", intent: "non_brand_selection", usage: "topic" },
  { text: "gift for travelers", intent: "scenario", usage: "topic" },
];

const DEMO_KNOWLEDGE = [
  {
    kind: "site" as const,
    title: "官网",
    content: "演示数据：上线前配置真实官网地址",
    url: "https://example.com",
    sortOrder: 0,
  },
  {
    kind: "faq" as const,
    title: "常见问题",
    content: "演示数据：上线前补充英文 FAQ",
    url: null,
    sortOrder: 1,
  },
];

/** 素材库预置的占位图：脚本生成的渐变图，不是产品图。文件在 apps/web/public/assets/demo。 */
const DEMO_ASSETS = [
  { storageKey: "demo/pendant-warm.png", url: "/assets/demo/pendant-warm.png", bytes: 9734 },
  { storageKey: "demo/pendant-cool.png", url: "/assets/demo/pendant-cool.png", bytes: 10483 },
  { storageKey: "demo/pendant-sage.png", url: "/assets/demo/pendant-sage.png", bytes: 10009 },
];
const DEMO_ASSET_LICENSE = "演示占位图：脚本生成的渐变图，上线前替换为已授权的产品图";

async function returningOne<T>(rows: readonly T[], what: string): Promise<T> {
  const row = rows[0];
  if (!row) throw new DomainError("INTERNAL", `${what}写入失败`);
  return row;
}

export async function seedCatalog(): Promise<void> {
  await getDb().transaction(async (tx) => {
    const brand = await returningOne(
      await tx
        .insert(brandTable)
        .values({ code: "AIGUTTA", name: "AIGUTTA" })
        .onConflictDoUpdate({ target: brandTable.code, set: { name: "AIGUTTA" } })
        .returning({ id: brandTable.id }),
      "品牌",
    );

    const existingProduct = (
      await tx
        .select()
        .from(productTable)
        .where(and(eq(productTable.brandId, brand.id), eq(productTable.model, "Pendant")))
    )[0];
    const product =
      existingProduct ??
      (await returningOne(
        await tx
          .insert(productTable)
          .values({
            brandId: brand.id,
            model: "Pendant",
            name: "AIGUTTA 吊坠",
            market: "US",
            language: "en-US",
          })
          .returning(),
        "产品",
      ));

    if (!product.currentFactVersionId) {
      const version = await returningOne(
        await tx
          .insert(factVersionTable)
          .values({
            productId: product.id,
            versionNo: 1,
            facts: DEMO_FACTS,
            sourceUrl: "https://example.com/aigutta-pendant",
            sourceNote: "演示数据：上线前由运营替换为已核验的规格页与真实事实",
            status: "effective",
            effectiveAt: new Date(),
            createdBy: "seed",
          })
          .returning({ id: factVersionTable.id }),
        "产品事实版本",
      );
      await tx
        .update(productTable)
        .set({ currentFactVersionId: version.id })
        .where(eq(productTable.id, product.id));
    }

    for (const keyword of DEMO_KEYWORDS) {
      const existing = (
        await tx
          .select({ id: keywordTable.id })
          .from(keywordTable)
          .where(and(eq(keywordTable.productId, product.id), eq(keywordTable.text, keyword.text)))
      )[0];
      if (!existing) {
        await tx.insert(keywordTable).values({ productId: product.id, ...keyword });
      }
    }

    for (const row of DEMO_KNOWLEDGE) {
      const existing = (
        await tx
          .select({ id: knowledgeTable.id })
          .from(knowledgeTable)
          .where(and(eq(knowledgeTable.productId, product.id), eq(knowledgeTable.title, row.title)))
      )[0];
      if (!existing) {
        await tx.insert(knowledgeTable).values({ productId: product.id, ...row });
      }
    }

    const defaultAccounts = [
      {
        platform: "instagram",
        handle: "@aigutta.demo",
        displayName: "Instagram Business（演示账号）",
      },
      {
        platform: "facebook",
        handle: "aigutta.page",
        displayName: "Facebook Page（演示主页）",
      },
      {
        platform: "x",
        handle: "@aigutta_us",
        displayName: "X 官方账号（演示账号）",
      },
    ];
    for (const acc of defaultAccounts) {
      const existingAcc = (
        await tx
          .select({ id: channelAccountTable.id })
          .from(channelAccountTable)
          .where(
            and(eq(channelAccountTable.platform, acc.platform), eq(channelAccountTable.handle, acc.handle)),
          )
      )[0];
      if (!existingAcc) {
        // 官方 API 准入结论未出：默认待准入，只开放人工发帖与 Story 半自动办理。
        await tx.insert(channelAccountTable).values({
          ...acc,
          apiStatus: "pending",
          manualEnabled: true,
        });
      }
    }

    // 确认发布要求至少带一张图：演示与试用流程靠这几张占位图走通。
    for (const asset of DEMO_ASSETS) {
      const existing = (
        await tx
          .select({ id: assetTable.id })
          .from(assetTable)
          .where(eq(assetTable.storageKey, asset.storageKey))
      )[0];
      if (!existing) {
        await tx.insert(assetTable).values({
          brandId: brand.id,
          productId: product.id,
          kind: "image",
          mimeType: "image/png",
          width: 1080,
          height: 1080,
          licenseSource: DEMO_ASSET_LICENSE,
          licenseType: "long_term",
          createdBy: "seed",
          ...asset,
        });
      }
    }
  });
}

export async function seedEmployees(core: Core): Promise<void> {
  const production = appConfig().APP_ENV === "production";
  const provided = process.env.SEED_PASSWORD;
  if (production && !provided) {
    throw new DomainError("VALIDATION", "生产环境必须通过 SEED_PASSWORD 提供初始密码，不使用默认值");
  }
  const password = provided ?? "geo-dev-pass";

  const accounts = [
    { username: "admin", name: "管理员", role: "admin" as const, postingEligible: false },
    { username: "ops_a", name: "员工 A", role: "member" as const, postingEligible: true },
    { username: "ops_b", name: "员工 B", role: "member" as const, postingEligible: false },
  ];
  for (const account of accounts) {
    if (await core.identity.findEmployeeByUsername(account.username)) {
      console.log(`· 账号 ${account.username} 已存在，跳过`);
      continue;
    }
    const created = await core.identity.createEmployee({ ...account, password });
    console.log(
      `✓ 账号 ${created.username}（${created.role}${created.postingEligible ? "，有发帖资格" : ""}）`,
    );
  }
  if (!provided && !production) {
    console.log(`  开发环境默认密码：${password}（仅限本地，生产必须用 SEED_PASSWORD）`);
  }
}
