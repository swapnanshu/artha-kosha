import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // `bun run build` is part of the verification gate and the owner keeps a dev
  // server open. Sharing one build directory leaves dev serving chunks the
  // production build has already replaced, which renders every page unstyled.
  distDir: process.env.NODE_ENV === "development" ? ".next-dev" : ".next",
  experimental: {
    // Server Actions are public HTTP endpoints; the body cap keeps a stray
    // large POST from being an easy way to burn a function's memory.
    serverActions: { bodySizeLimit: "1mb" },
  },
};

export default nextConfig;
