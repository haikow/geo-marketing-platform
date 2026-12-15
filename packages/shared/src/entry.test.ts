import { describe, expect, it } from "vitest";
import { entryRedirect, safeNextPath } from "./entry.ts";

describe("页面入口的乐观跳转", () => {
  it("没有会话 Cookie 的页面请求先去登录页，并记下原地址（含查询参数）", () => {
    expect(entryRedirect({ pathname: "/tasks", search: "", hasSessionCookie: false })).toBe(
      "/login?next=%2Ftasks",
    );
    expect(entryRedirect({ pathname: "/tasks", search: "?tab=abnormal", hasSessionCookie: false })).toBe(
      "/login?next=%2Ftasks%3Ftab%3Dabnormal",
    );
  });

  it("有 Cookie 就放行：这里不判断 Cookie 是否有效，真正的校验在页面里", () => {
    expect(entryRedirect({ pathname: "/tasks", search: "", hasSessionCookie: true })).toBeNull();
  });

  it("登录页永远不跳转：带着失效 Cookie 的访客被弹回首页后，会被首页再弹回来，来回不停", () => {
    expect(entryRedirect({ pathname: "/login", search: "", hasSessionCookie: false })).toBeNull();
    expect(entryRedirect({ pathname: "/login", search: "?next=%2F", hasSessionCookie: true })).toBeNull();
  });

  it("接口不跳转：由接口自己返回 401，页面和程序调用方都能正确处理", () => {
    expect(entryRedirect({ pathname: "/api/v1/me", search: "", hasSessionCookie: false })).toBeNull();
    expect(entryRedirect({ pathname: "/api/mcp", search: "", hasSessionCookie: false })).toBeNull();
  });

  it("公开推广短链与双店选择落地页不跳转：未登录的外部访客必须直接触发分流跳转", () => {
    expect(
      entryRedirect({ pathname: "/r/aigutta-app", search: "?src=instagram", hasSessionCookie: false }),
    ).toBeNull();
    expect(entryRedirect({ pathname: "/promo/TRK-1001", search: "", hasSessionCookie: false })).toBeNull();
    expect(
      entryRedirect({
        pathname: "/promo/TRK-1001/go",
        search: "?store=ios&src=instagram",
        hasSessionCookie: false,
      }),
    ).toBeNull();
  });

  it("原地址只接受站内路径，防止被利用做成跳转到外站", () => {
    expect(entryRedirect({ pathname: "//evil.example.com", search: "", hasSessionCookie: false })).toBe(
      "/login?next=%2F",
    );
    expect(
      entryRedirect({ pathname: "https://evil.example.com/", search: "", hasSessionCookie: false }),
    ).toBe("/login?next=%2F");
  });
});

describe("登录后要回去的地址", () => {
  it("站内路径原样保留；外站地址、协议相对地址和空值回到首页", () => {
    expect(safeNextPath("/tasks")).toBe("/tasks");
    expect(safeNextPath("/contents/abc?tab=published")).toBe("/contents/abc?tab=published");
    expect(safeNextPath("//evil.example.com")).toBe("/");
    expect(safeNextPath("https://evil.example.com/")).toBe("/");
    expect(safeNextPath(undefined)).toBe("/");
  });
});
