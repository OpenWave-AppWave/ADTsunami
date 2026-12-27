import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  // Server Action arguments include passwords: never print them in development logs.
  logging: { serverFunctions: false },
  // The proxy keeps request bodies in memory before anybody is asked who they are: what takes more skips it (src/proxy.ts).
  experimental: { proxyClientMaxBodySize: "1mb" },
  poweredByHeader: false,
  // No page uses next/image: the optimizer would decode images for anybody who asks, also without a session.
  images: { unoptimized: true },
  // Next.js brings the library of that optimizer all the same, 19 MB of the image.
  outputFileTracingExcludes: { "**": ["node_modules/.pnpm/sharp@*/**", "node_modules/.pnpm/@img+*/**"] },
  async redirects() {
    return [
      // The former publish wizard is the fourth step of an ad (feature 024).
      { source: "/generator/:id/publish", destination: "/generator/:id?step=place", permanent: false },
      // "To confirm" is gone (feature 034); assistants gave its address to people.
      { source: "/approvals", destination: "/", permanent: false },
    ];
  },
  async headers() {
    return [
      // Pages get their full policy from src/proxy.ts (it replaces this one); this covers what the proxy skips.
      { source: "/((?!api/).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        // API answers are data (JSON, CSV, media): nothing served here may run code. A route's own header would lose to this one.
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'; sandbox" }],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
