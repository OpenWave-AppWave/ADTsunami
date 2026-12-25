import { expect, test } from "@playwright/test";

const PROTECTED_PAGES = ["/", "/team", "/account", "/new-password", "/integrations", "/accounts", "/accounts/1001", "/analysis", "/analysis/details"];

test("every application page redirects to sign-in without a session", async ({ request }) => {
  for (const path of PROTECTED_PAGES) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
    expect(response.headers().location, path).toMatch(/^\/sign-in/);
  }
});

test("the Zernio return and long actions refuse requests without a session", async ({ request }) => {
  expect((await request.get(`/api/zernio/callback?state=${"A".repeat(32)}`, { maxRedirects: 0 })).status()).toBe(401);
  expect((await request.post("/api/run/saveNativeConnection", { data: [{}], maxRedirects: 0 })).status()).toBe(401);
});

test("server actions are unreachable without a session", async ({ request }) => {
  const response = await request.post("/team", { headers: { "Next-Action": "0".repeat(42) }, data: "[]", maxRedirects: 0 });
  expect(response.status()).toBe(307);
});

test("a forged session cookie is rejected by the server-side check", async ({ request }) => {
  const response = await request.get("/team", { headers: { cookie: "better-auth.session_token=forged.value" }, maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toMatch(/^\/sign-in/);
});

test("public routes stay reachable", async ({ request }) => {
  for (const path of ["/sign-in", "/invite/not-a-real-token", "/api/health", "/robots.txt"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(200);
  }
});

test("better-auth endpoints that bypass the app's rules are not served", async ({ request }) => {
  for (const path of ["/api/auth/change-password", "/api/auth/update-user", "/api/auth/list-sessions", "/api/auth/request-password-reset"]) {
    expect((await request.post(path, { data: {} })).status(), path).toBe(404);
  }
});

test("pages cannot be framed", async ({ request }) => {
  const response = await request.get("/sign-in");
  expect(response.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(response.headers()["x-frame-options"]).toBe("DENY");
});

test("public sign-up is disabled", async ({ request }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    data: { email: "intruder@example.com", password: "a-long-enough-password", name: "Intruder" },
  });
  expect(response.ok()).toBe(false);
});
