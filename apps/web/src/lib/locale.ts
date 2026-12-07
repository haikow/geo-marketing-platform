// 市场和语言的中文说法，用在页面说明里（例：US + en-US → 美国英语）。
// 用浏览器和 Node 都自带的地名库来翻译，遇到不认识的代码就原样显示。

function displayName(type: "region" | "language", code: string): string | null {
  try {
    return new Intl.DisplayNames("zh-CN", { type }).of(code) ?? null;
  } catch {
    return null;
  }
}

/** 市场 + 语言的中文名。语言名里已经带了地区时（如“美国英语”）不再重复写市场。 */
export function languageLabel(market: string, language: string): string {
  const name = displayName("language", language);
  if (!name) return [market, language].filter(Boolean).join(" / ");
  const region = market ? (displayName("region", market) ?? market) : "";
  return region && !name.includes(region) ? `${region}${name}` : name;
}
