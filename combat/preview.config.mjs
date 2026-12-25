import { cpSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { defineConfig } from "vite";
import sandbox from "../vite.config.ts";

const output="dist-combat-preview";
export default defineConfig(async env => {
  if (env.mode!=="combat-preview") throw Error("请使用 npm run build:preview 或 npm run preview:combat");
  const config=await sandbox(env);
  return {
    ...config,
    publicDir:false,
    server:{ host:"127.0.0.1" },
    build:{ ...config.build, outDir:output },
    plugins:[{
      name:"standalone-combat-preview",
      buildStart() {
        const {sha256}=JSON.parse(readFileSync("combat/data/cards.json","utf8"));
        if (sha256!==createHash("sha256").update(readFileSync("public/units.json")).digest("hex"))
          this.error("单位目录与推演配置表不一致，已中止预览构建");
      },
      transformIndexHtml:{
        order:"pre",
        handler(html) {
          return html.replace("</title>"," · 战斗预览</title>")
            .replace("</body>",'<script type="module" src="/combat/start.ts"></script></body>');
        },
      },
      writeBundle() {
        for (const file of ["LICENSE","CREDITS.md"]) cpSync(file,join(output,file));
        // Only the ordinary sandbox data belongs here. Never copy public/game.
        for (const asset of ["units.json","maps","models"])
          cpSync(join("public",asset),join(output,asset),{recursive:true});
      },
    }],
  };
});
