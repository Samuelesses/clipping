/** @type {import('next').NextConfig} */
export default {
  eslint: { ignoreDuringBuilds: true },
  serverExternalPackages: ["playwright-core", "opentype.js"],
  outputFileTracingRoot: import.meta.dirname,
};
