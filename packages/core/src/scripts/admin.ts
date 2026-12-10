// 受控后台的命令行入口。P0 不建系统管理界面（PRD 第 5 节「后台边界」），
// 员工开通与停用、重设密码、发帖资格、bot 令牌、调用限额都在这里办理，全部经 core 执行并留痕。
//
//   pnpm admin <命令> [参数]        （在仓库根目录；不要加 --，pnpm 不会吞掉它）
//
// 参数形式为 --名称 值 或 --名称=值；输出一律为 JSON，便于脚本和 AI 客户端读取。
// 只在服务端或运维机上运行，不要部署到公网。
import { randomBytes, randomUUID } from "node:crypto";
import { closeDb } from "@geo-platform/db";
import { ALL_SCOPES, DEFAULT_BOT_SCOPES, isDomainError } from "@geo-platform/shared";
import { getCore, systemActor } from "../index.ts";

const HELP = `受控后台命令（输出 JSON）：

  user-create   --username 登录名 --name 姓名 [--password 密码] [--admin] [--posting-eligible]
  user-list
  user-disable  --username 登录名 --reason 原因
  user-enable   --username 登录名
  user-reset-password --username 登录名 [--password 密码]
  user-posting  --username 登录名 --on        不带 --on 表示取消发帖资格
  token-create  --username 登录名 --name 令牌名称 [--scopes a,b] [--expires-days 天数]
  token-list    --username 登录名
  token-revoke  --token-id 令牌ID
  limit-get
  limit-set     --per-owner 每人每日次数
  llm-get                                  模型接入的当前配置（不含密钥明文）
  llm-set       [--base-url 地址] [--model 模型] [--api-key 密钥 | --clear-api-key]
                [--timeout-seconds 秒] [--reasoning none|low|medium|high|default]
  llm-ping                                 用当前生效的配置检查接口连通
  app-promotion-get                        App 推广的接入配置（App、活动、落地页、双店地址、自有短链域名）
  app-promotion-set --app-name 名称 --campaign-code 活动编号
                [--project-id 项目ID] [--app-id 应用ID]
                [--ios-store-url 地址] [--ios-app-id ID] [--ios-provider-token pt]
                [--ios-fallback-mode campaign|plain_store_clicks_only]
                [--android-store-url 地址] [--android-package 包名] [--landing-url 地址]
                [--short-link-domain 自有短链域名] [--allowed-store-hosts 域名a,域名b]
                [--integration-status verified|pending|not_connected] [--note 说明]
                                              没带的地址按“没有接入”保存
  platform-list                            列出全平台推广字典（含已停用平台）
  platform-add  --name 平台名称 --code 唯一渠道标识
  platform-update --id 平台ID [--name 新名称] [--enable | --disable]
  promotion-mappings [--csv]               查询或导出全平台推广映射表（带 --csv 输出 CSV）
  viral-source-get                        爆款库读取的数据来源目录（instaHub 的 pc 目录）
  viral-source-set --dir 绝对路径          保存数据来源目录；页面上“从 instaHub 导入”读的就是它
                导入本身用 pnpm viral:import [--dir 路径]：要复制媒体文件，所以在网页工程里执行

bot 令牌默认范围：${DEFAULT_BOT_SCOPES.join(", ")}（不含确认发布）
可选范围：${ALL_SCOPES.join(", ")}
未提供密码时自动生成，密码与令牌明文只显示这一次。`;

class CliError extends Error {}

interface ParsedArgs {
  command: string;
  flags: Map<string, string | true>;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] ?? "";
    if (!token.startsWith("--")) continue;
    const equals = token.indexOf("=");
    if (equals > 0) {
      flags.set(token.slice(2, equals), token.slice(equals + 1));
      continue;
    }
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(token.slice(2), next);
      i++;
    } else {
      flags.set(token.slice(2), true);
    }
  }
  return { command, flags };
}

function flag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === "string" ? value : undefined;
}

function requiredFlag(args: ParsedArgs, name: string): string {
  const value = flag(args, name)?.trim();
  if (!value) throw new CliError(`缺少参数 --${name}`);
  return value;
}

function randomSecret(): string {
  return randomBytes(12).toString("base64url");
}

async function main(): Promise<unknown> {
  const argv = process.argv.slice(2);
  // 很多人习惯写 “pnpm admin -- help”，而 pnpm 会把这个分隔符原样传进来；忽略它，两种写法都能用。
  if (argv[0] === "--") argv.shift();
  const args = parseArgs(argv);
  if (args.command === "help" || args.command === "--help") return HELP;

  const core = getCore();
  const actor = systemActor();

  const employeeByUsername = async (): Promise<{ id: string; username: string }> => {
    const employee = await core.identity.findEmployeeByUsername(requiredFlag(args, "username"));
    if (!employee) throw new CliError("员工不存在");
    return employee;
  };

  switch (args.command) {
    case "user-create": {
      const password = flag(args, "password") ?? randomSecret();
      const user = await core.identity.createEmployee(
        {
          username: requiredFlag(args, "username"),
          name: requiredFlag(args, "name"),
          password,
          role: args.flags.has("admin") ? "admin" : "member",
          postingEligible: args.flags.has("posting-eligible"),
        },
        actor,
      );
      return { ...user, password };
    }
    case "user-list":
      return core.identity.listEmployees();
    case "user-disable":
      return core.identity.disableEmployee(
        (await employeeByUsername()).id,
        requiredFlag(args, "reason"),
        actor,
      );
    case "user-enable":
      await core.identity.enableEmployee((await employeeByUsername()).id, actor);
      return { ok: true };
    case "user-reset-password": {
      const employee = await employeeByUsername();
      const password = flag(args, "password") ?? randomSecret();
      await core.identity.resetPassword(employee.id, password, actor);
      return { id: employee.id, username: employee.username, password };
    }
    case "user-posting":
      return core.identity.setPostingEligible((await employeeByUsername()).id, args.flags.has("on"), actor);
    case "token-create": {
      const employee = await employeeByUsername();
      const scopes = (flag(args, "scopes") ?? DEFAULT_BOT_SCOPES.join(","))
        .split(",")
        .map((scope) => scope.trim())
        .filter((scope) => scope.length > 0);
      for (const scope of scopes) {
        if (!(ALL_SCOPES as readonly string[]).includes(scope)) {
          throw new CliError(`未知的权限范围：${scope}`);
        }
      }
      const days = Number(flag(args, "expires-days") ?? 0);
      if (!Number.isInteger(days) || days < 0) throw new CliError("--expires-days 必须是不小于 0 的整数");
      const created = await core.identity.createBotToken({
        ownerId: employee.id,
        name: requiredFlag(args, "name"),
        scopes,
        expiresAt: days > 0 ? new Date(Date.now() + days * 86_400_000) : null,
        createdBy: "admin-cli",
      });
      return { ...created.view, token: created.token };
    }
    case "token-list":
      return core.identity.listBotTokens(actor, (await employeeByUsername()).id);
    case "token-revoke":
      await core.identity.revokeBotToken(actor, requiredFlag(args, "token-id"));
      return { ok: true };
    case "limit-get":
      return { perOwner: await core.settings.getDailyLimit() };
    case "limit-set": {
      const perOwner = Number(requiredFlag(args, "per-owner"));
      if (!Number.isInteger(perOwner) || perOwner < 0) {
        throw new CliError("--per-owner 必须是不小于 0 的整数");
      }
      await core.settings.setDailyLimit(perOwner, actor);
      return { perOwner };
    }
    case "llm-get":
      return core.settings.getLlm(actor);
    case "llm-set": {
      const timeoutSeconds = flag(args, "timeout-seconds");
      const timeoutMs = timeoutSeconds === undefined ? undefined : Number(timeoutSeconds) * 1000;
      if (timeoutMs !== undefined && !Number.isInteger(timeoutMs)) {
        throw new CliError("--timeout-seconds 必须是整数");
      }
      if (args.flags.has("api-key") && args.flags.has("clear-api-key")) {
        throw new CliError("--api-key 与 --clear-api-key 不能同时使用");
      }
      const apiKey = flag(args, "api-key") ?? (args.flags.has("clear-api-key") ? "" : undefined);
      // 与页面共用一份契约：undefined 表示“不改”，空字符串表示清除。
      const input: Record<string, unknown> = {};
      const baseUrl = flag(args, "base-url");
      if (baseUrl !== undefined) input.baseUrl = baseUrl;
      const model = flag(args, "model");
      if (model !== undefined) input.model = model;
      if (apiKey !== undefined) input.apiKey = apiKey;
      if (timeoutMs !== undefined) input.timeoutMs = timeoutMs;
      const reasoningEffort = flag(args, "reasoning");
      if (reasoningEffort !== undefined) input.reasoningEffort = reasoningEffort;
      return core.settings.updateLlm(input, actor);
    }
    case "llm-ping":
      return core.settings.pingLlm();
    case "app-promotion-get":
      return core.promotion.getConfig();
    case "app-promotion-set": {
      // 与页面共用一份契约：没带的地址按“没有接入”保存，不能把没接入的链路标成可用。
      const optionalUrl = (name: string) => flag(args, name) ?? "";
      const rawHosts = flag(args, "allowed-store-hosts");
      const allowedStoreHosts = rawHosts
        ? rawHosts
            .split(",")
            .map((h) => h.trim())
            .filter(Boolean)
        : undefined;
      return core.promotion.setConfig(actor, {
        ...(flag(args, "project-id") ? { projectId: flag(args, "project-id") } : {}),
        ...(flag(args, "app-id") ? { appId: flag(args, "app-id") } : {}),
        appName: requiredFlag(args, "app-name"),
        campaignCode: requiredFlag(args, "campaign-code"),
        iosAppId: flag(args, "ios-app-id") ?? "",
        iosProviderToken: flag(args, "ios-provider-token") ?? "",
        iosStoreUrl: optionalUrl("ios-store-url"),
        iosFallbackMode: flag(args, "ios-fallback-mode") ?? "campaign",
        androidPackage: flag(args, "android-package") ?? "",
        androidStoreUrl: optionalUrl("android-store-url"),
        landingUrl: optionalUrl("landing-url"),
        shortLinkDomain: flag(args, "short-link-domain") ?? "",
        ...(allowedStoreHosts ? { allowedStoreHosts } : {}),
        integrationStatus: flag(args, "integration-status") ?? "not_connected",
        note: flag(args, "note") ?? "",
      });
    }
    case "platform-list":
      return core.promotion.listPlatforms(true);
    case "platform-add":
      return core.promotion.createPlatform(actor, {
        requestId: flag(args, "request-id") ?? randomUUID(),
        displayName: requiredFlag(args, "name"),
        sourceCode: requiredFlag(args, "code"),
      });
    case "platform-update": {
      if (args.flags.has("enable") && args.flags.has("disable")) {
        throw new CliError("--enable 与 --disable 不能同时使用");
      }
      const enabled = args.flags.has("enable") ? true : args.flags.has("disable") ? false : undefined;
      return core.promotion.updatePlatform(actor, {
        platformId: requiredFlag(args, "id"),
        ...(flag(args, "name") !== undefined ? { displayName: flag(args, "name") } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      });
    }
    case "promotion-mappings": {
      const rows = await core.promotion.listMappings(actor);
      return args.flags.has("csv") ? core.promotion.serializeMappingsCsv(rows) : rows;
    }
    case "viral-source-get":
      return core.viral.getSource(actor);
    case "viral-source-set":
      return core.viral.setSource(actor, { dir: requiredFlag(args, "dir") });
    default:
      throw new CliError(`未知命令：${args.command}\n\n${HELP}`);
  }
}

try {
  const result = await main();
  console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
} catch (error) {
  if (error instanceof CliError) {
    console.error(error.message);
  } else if (isDomainError(error)) {
    console.error(JSON.stringify({ error: { code: error.code, message: error.message } }));
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
} finally {
  await closeDb();
}
