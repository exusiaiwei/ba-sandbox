import { defineConfig } from "vite";

// base 用相对路径，GitHub Pages 子路径和自己的服务器都能直接放
export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
  // 开发时 /ws 转给本机的同步服务（cd server && npm start），同时支持 HTTP（/ws/lobby、/ws/replays）与 WebSocket
  server: { port: 5180, proxy: { "/ws": { target: "http://127.0.0.1:1234", ws: true } } },
});
