import path, { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export const __dirname = dirname(fileURLToPath(import.meta.url));
const globalSetupPath = path.resolve(__dirname, "./test-globals.js");
const setupFilesPath = path.resolve(__dirname, "./test/setup-mocks.ts");

export default defineConfig({
  test: {
    // 多架构镜像构建时 arm64 通过 QEMU 模拟运行，I/O 和大文件相关用例会明显变慢
    testTimeout: 30000,
    // beforeAll 中有动态 import 大型模块，QEMU 下可能超过默认 10s
    hookTimeout: 120000,
    typecheck: {
      tsconfig: "tsconfig.vitest.json",
    },
    globalSetup: globalSetupPath,
    setupFiles: [setupFilesPath],
    globals: true,
  },
});
