/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  agentRules: false, // do not write AGENTS.md / CLAUDE.md when `next dev` runs
  reactStrictMode: true,
  async headers() {
    return [{ source: "/(.*)", headers: [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
      // 'unsafe-eval' is only needed by the Next.js dev server; scripts are
      // limited to this origin instead of any https: host.
      { key: "Content-Security-Policy", value: `default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'"}; connect-src 'self' https:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` },
    ] }];
  },
  transpilePackages: ["star-io10-web"],
  webpack(config) {
    config.module.rules.push({
      test: /star-io10-web[\\/].*\.ts$/,
      use: { loader: "babel-loader", options: { presets: ["@babel/preset-typescript"] } },
    });
    return config;
  },
};

export default nextConfig;
