import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // tools/cloud/dev-cloud.mjs runs a second copy of the site next to the usual one: it needs its own build folder.
  distDir: process.env.ALGOTRED_DIST_DIR ?? ".next",
};

export default nextConfig;
