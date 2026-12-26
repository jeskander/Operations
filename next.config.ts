import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep Tesseract's WASM and worker out of the bundle, and ship them with the file reading route.
  serverExternalPackages: ["tesseract.js", "tesseract.js-core"],
  outputFileTracingIncludes: {
    "/api/read": ["./node_modules/tesseract.js/**/*", "./node_modules/tesseract.js-core/**/*"],
  },
};

export default nextConfig;
