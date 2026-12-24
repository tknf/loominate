import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: [
    {
      entry: ["src/index.ts"],
      tsconfig: "src/tsconfig.json",
      dts: {
        generator: "tsrs",
      },
      exports: true,
    },
    {
      entry: { cli: "cli/main.ts" },
      tsconfig: "cli/tsconfig.json",
      platform: "node",
      dts: false,
    },
  ],
  test: {
    coverage: {
      // The CLI runs in child processes in its tests, so only the engine and checker are measured.
      include: ["src/**"],
      thresholds: { lines: 95, branches: 85, functions: 95 },
    },
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: ["docs/**"],
  },
});
