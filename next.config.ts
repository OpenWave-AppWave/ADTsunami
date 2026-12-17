import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  // Server Action arguments include passwords: never print them in development logs.
  logging: { serverFunctions: false },
  // The proxy buffers request bodies (10 MB by default): a 10 MB reference image plus multipart framing must fit.
  experimental: { proxyClientMaxBodySize: "11mb" },
  async headers() {
    return [
      // Pages get their full policy from src/proxy.ts (it replaces this one); route handlers that serve content set
      // their own (media: default-src 'none'), which a header here would overwrite.
      { source: "/((?!api/).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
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
