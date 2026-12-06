import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

// The macOS 12 system WebKit that WKWebView uses is Safari 15.6, which cannot
// parse newer syntax some dependencies ship (e.g. Radix's class static blocks).
// Every esbuild pass — dep pre-bundling, dev transform, and production build —
// is pinned to that floor so the Tauri webview always gets parseable output.
const WEBVIEW_TARGET = "safari15";

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],

  resolve: {
    alias: {
      // @ts-expect-error type error without @types/node package
      "@": path.resolve(process.cwd(), "src"),
    },
  },

  // Dev-mode dependency pre-bundling (what `tauri dev` actually serves).
  optimizeDeps: {
    rolldownOptions: { transform: { target: WEBVIEW_TARGET } },
  },
  build: {
    target: WEBVIEW_TARGET,
    cssTarget: WEBVIEW_TARGET,
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    allowedHosts: [".ts.net"],
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
