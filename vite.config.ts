import { defineConfig } from "vite";

// base 用相对路径，GitHub Pages 子路径和自己的服务器都能直接放
export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  server: { port: 5180 },
});
