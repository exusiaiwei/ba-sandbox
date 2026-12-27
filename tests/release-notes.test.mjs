import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import test from "node:test";

const read = file => JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
const releases = read("src/releases.json");

test("站内更新日志、包版本和发版文案一致，错版标签不能借用另一版说明", () => {
  const { version } = read("package.json");
  assert.equal(releases[0].version, version);
  assert.equal(read("package-lock.json").packages[""].version, version);
  assert.equal(new Set(releases.map(r => r.version)).size, releases.length);
  for (const release of releases) {
    assert.match(release.version, /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/);
    assert.ok(release.title && release.changes.length);
    assert.ok(release.cover.every(Number.isInteger));
    assert.ok(release.changes.some(c => !c.requires));
    for (const change of release.changes) {
      assert.ok(change.title && change.text);
      assert.ok(!change.requires || change.requires === "enamel");
    }
  }
  const render = tag => execFileSync(process.execPath, ["scripts/release-notes.mjs", tag], { encoding: "utf8", stdio: "pipe" });
  const md = render("v" + version);
  assert.ok(md.startsWith("## " + releases[0].title));
  for (const change of releases[0].changes) assert.ok(md.includes(change.text));
  assert.throws(() => render("v999.999.999"));
});
