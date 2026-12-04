import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  experimental: { agentUpgrade: "security" },
};
export default config;
