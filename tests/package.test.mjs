import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = file => readFileSync(file, "utf8");

test("离线包和直接部署只携带同步服务容器所需的构建输入", () => {
  const sources = [...read("server/Dockerfile").matchAll(/^COPY (.+) \.\/$/gm)]
    .flatMap(m => m[1].split(/\s+/));
  const files = read("scripts/server-files.sh").match(/server\/[\w.-]+/g);
  assert.deepEqual(files.sort(), ["Dockerfile", ".dockerignore", ...sources].map(name => "server/" + name).sort());
  for (const source of sources.filter(name => name.endsWith(".mjs"))) {
    for (const [, file] of read("server/" + source).matchAll(/from ["']\.\/([^"']+\.mjs)["']/g)) {
      assert.ok(sources.includes(file), source + " 缺少本机模块 " + file);
    }
  }
  for (const script of ["scripts/package.sh", "scripts/deploy.sh"]) {
    assert.match(read(script), /source scripts\/server-files\.sh/);
    assert.ok(read(script).includes('"${server_files[@]}"'));
  }
});
