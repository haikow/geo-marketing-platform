import * as authSchema from "./auth.ts";
import * as catalogSchema from "./catalog.ts";
import * as contentSchema from "./content.ts";
import * as geoSchema from "./geo.ts";
import * as opsSchema from "./ops.ts";
import * as promotionSchema from "./promotion.ts";
import * as publishingSchema from "./publishing.ts";
import * as shootingSchema from "./shooting.ts";
import * as viralSchema from "./viral.ts";

export const schema = {
  ...authSchema,
  ...catalogSchema,
  ...contentSchema,
  ...geoSchema,
  ...opsSchema,
  ...promotionSchema,
  ...publishingSchema,
  ...shootingSchema,
  ...viralSchema,
};

/**
 * Better Auth 按模型名（user、session、account、verification）在 schema 里找表。
 * 表名可以自定义，键必须是这四个。
 */
export const authSchemaMap = {
  user: authSchema.authUser,
  session: authSchema.authSession,
  account: authSchema.authAccount,
  verification: authSchema.authVerification,
};

export * from "./auth.ts";
export * from "./catalog.ts";
export * from "./content.ts";
export * from "./geo.ts";
export * from "./ops.ts";
export * from "./promotion.ts";
export * from "./publishing.ts";
export * from "./shooting.ts";
export * from "./viral.ts";
