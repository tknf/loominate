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
