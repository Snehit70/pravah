import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const svgStubId = "\0pravah-mobile-svg-stub";

export default defineConfig({
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      react: path.resolve(__dirname, "../../node_modules/react"),
      "react-dom": path.resolve(__dirname, "../../node_modules/react-dom"),
      "react-native": path.resolve(__dirname, "src/test/mocks/react-native.tsx"),
      "react-native-svg": path.resolve(__dirname, "src/test/mocks/react-native-svg.tsx"),
      "react-native-draggable-flatlist": path.resolve(
        __dirname,
        "src/test/mocks/react-native-draggable-flatlist.tsx",
      ),
    },
  },
  plugins: [
    {
      name: "pravah-mobile-test-svg-stub",
      enforce: "pre",
      resolveId(source: string) {
        if (source.endsWith(".svg")) return svgStubId;
        return null;
      },
      load(id: string) {
        if (id !== svgStubId) return null;
        return 'import React from "react"; export default function SvgAsset(props) { return React.createElement("svg", props); }';
      },
    },
  ],
  test: {
    globals: true,
    environment: "node",
    pool: "threads",
    include: ["src/test/**/*.test.{ts,tsx}", "src/test/**/*.spec.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts"],
  },
});
