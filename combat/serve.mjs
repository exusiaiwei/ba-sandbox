// Optional local labels are served only during development.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "vite";
const root=process.cwd();
const port = Number(process.env.COMBAT_PORT ?? 5197);
const host = "127.0.0.1";
const origin = `http://${host}:${port}`;
const labels = process.env.COMBAT_LABELS || join(root,"public/game/labels");
const server = await createServer({
  root, configFile: false, define: { __DATA_VERSIONS__: "{}" },
  server: { host, port, strictPort: true, cors: false },
  plugins: [{
    name: "local-combat",
    transformIndexHtml() {
      return [{
        tag: "script", attrs: { type: "module", src: "/combat/start.ts" }, injectTo: "body",
      }];
    },
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        if (req.headers.host !== `${host}:${port}` || (req.headers.origin && req.headers.origin !== origin)) {
          res.writeHead(403).end();
          return;
        }
        const file = /^\/game\/labels\/(index\.json|[\w.-]+\.png)$/.exec(req.url)?.[1];
        if (file && req.method === "GET" && existsSync(join(labels, file))) {
          res.writeHead(200, { "Content-Type": file === "index.json" ? "application/json" : "image/png" })
            .end(readFileSync(join(labels, file)));
          return;
        }
        next();
      });
    },
  }],
});
await server.listen();
server.printUrls();
console.log(`步车遭遇战  ${origin}/?combat=mixed#baltiisk-peninsula/3d`);
