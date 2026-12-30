// 本机三人推演。三个独立浏览器上下文和独立同步服务，不访问线上房间。
// node combat/room-match.browser.mjs [Playwright 的 index.mjs 绝对路径]
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { combined } from "./engine/drill-example.ts";

const { chromium } = await import(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sandbox-hosted-"));
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: dir },
  stdio: ["ignore", "pipe", "inherit"],
});
const errors = [];
let vite, browser;
const wait = (p, fn, arg) => p.waitForFunction(fn, arg, { polling: 100, timeout: 60000 });
const sync = p => wait(p, () => sb.store.roomProvider?.synced && sb.store.table?.battle.supported &&
  sb.store.table.activity?.map && sb.editor.writable);
async function client(url, name) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 848 }, deviceScaleFactor: 1 });
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { console.error(d.message()); errors.push(d.message()); await d.dismiss(); });
  page.setDefaultTimeout(45000);
  if (!process.env.TEST_WEBGL) await page.addInitScript(() => {
    for (const k of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"])
      WebGL2RenderingContext.prototype[k] = () => {};
  });
  await page.addInitScript(name => {
    localStorage.setItem("ba-sandbox:prefs", JSON.stringify({ peer: { name, color: "#739acb" },
      layers: { shadows: false, trees: true, buildings: true },
    }));
  },name);
  console.log("加载", name);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await wait(page, () => !!window.sb?.view.renderer);
  if (!process.env.TEST_WEBGL) await page.evaluate(() => { sb.view.renderer.render = () => {}; });
  await wait(page, () => sb.view.hf && document.querySelector("#loading").hidden);
  return page;
}

const plan = p => p.evaluate(() => sb.editor.planning.observe().marks);
const room = p => p.evaluate(() => sb.store.table.battle.state);
const play = '#battle-play [data-key="Space"]';
const snapshot = p => p.evaluate(() => {
  const { sim, houses, running } = sb.combat.current.session;
  return { time: sim.time, running, smoke: houses.smoke.length,
    units: sim.units.map(u => ({ id: u.id, team: u.team, card: u.card.id, pos: u.pos, hp: u.hp,
      order: u.order?.kind, smokeLeft: u.smokeLeft })) };
});

async function deploy(A, B, deployment) {
  await A.evaluate(deployment => {
    sb.editor.planning.execute({ type: "clear" });
    for (const [team, unitId, x, y] of deployment)
      sb.editor.add({ map: "baltiisk-peninsula", type: "unit", color: team === "A" ? "own" : "enemy",
        unitId, pts: [[x,y]], garrison: false, yaw: team === "A" ? -Math.PI/2 : Math.PI/2 });
  }, deployment);
  await wait(B, n => sb.editor.planning.observe().marks.length === n, deployment.length);
}

async function seated(p, control, count) {
  try {
    await p.waitForFunction(({ control, count }) => sb.combat?.current?.session.sim.units.length === count &&
      document.querySelector("#drillControl:enabled")?.value === control && !!document.querySelector("#battle-hud"),
      { control, count }, {polling:100,timeout:20000});
  } catch (e) {
    console.error("房间推演未就绪", await p.evaluate(() => ({
      role:sb.store.table?.battle.state?.control, streaming:sb.store.table?.battle.streaming,
      count:sb.combat?.current?.session.sim.units.length, time:sb.combat?.current?.session.sim.time,
      status:document.querySelector("#battle-message")?.textContent,
      error:document.querySelector("#planImportResult")?.textContent,
      select:document.querySelector("#drillControl")?.outerHTML,
    })));
    throw e;
  }
  assert.equal((await room(p)).control, control);
  assert.equal(await p.evaluate(() => sb.editor.writable), false);
}

async function start(A, B, count) {
  await A.click("#combatEntry");
  await Promise.all([seated(A, "all", count), seated(B, "watch", count)]);
  assert.equal((await room(A)).id, (await room(B)).id);
}

async function stop(A, ...others) {
  await A.click("#battle-exit");
  for (const p of [A, ...others]) {
    await wait(p, () => !sb.combat?.current && sb.editor.writable && !sb.store.table.battle.state &&
      !document.querySelector(".battle-layer, #battle-hud"));
    assert.ok(await p.isVisible("#hudActions #chatBtn"));
    assert.equal(await p.locator("#combat-refit, #reserve-queue").count(), 0);
  }
}

async function control(p, role) {
  await p.selectOption("#drillControl", role);
  await wait(p, role => sb.store.table.battle.state.control === role &&
    document.querySelector("#drillControl").value === role, role);
}

async function focus(p) {
  await p.evaluate(() => {
    sb.setMode("3d");
    sb.view.flyTo({ mode:"3d", t:[4005,3960], o:[0,482,320] }, true);
  });
}

async function clickUnit(p, id) {
  const icon = p.locator('.battle-unit[data-unit="' + id + '"] .ms');
  await icon.waitFor({state:"visible"});
  const rect = await icon.boundingBox();
  await p.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
}

async function panels(A, B) {
  for (const p of [A,B]) {
    assert.ok(await p.isVisible("#memberBtn"));
    assert.ok(await p.isVisible("#chatBtn"));
    if (process.env.ROOM_SCREEN) await p.screenshot({path: process.env.ROOM_SCREEN + (p === A ? "-A.png" : "-B.png")});
    for (const [width, height] of [[1440,900],[1360,848],[1151,780],[1040,750],[891,660],[812,420],[390,810]]) {
      await p.setViewportSize({width,height});
      await wait(p, w => innerWidth === w, width);
      const issues = await p.evaluate(() => {
        const rect = id => document.querySelector(id).getBoundingClientRect();
        const hud = rect("#battle-hud"), nav = rect("#hudNav"), seats = rect("#memberBtn");
        return { overlap: hud.left < nav.right - 1 && hud.top < nav.bottom - 1 && nav.top < hud.bottom - 1,
          cut: hud.left < 0 || hud.right > innerWidth, hidden: seats.top < hud.bottom - 1 };
      });
      if (Object.values(issues).some(Boolean)) {
        const problem = width + " 房间栏布局 " + JSON.stringify(issues);
        console.error(problem);
        errors.push(problem);
        if (process.env.ROOM_SCREEN) await p.screenshot({path: process.env.ROOM_SCREEN + "-" + width + ".png"});
      }
    }
    await p.setViewportSize({width:1360,height:848});
  }
  await B.click("#memberBtn");
  await B.waitForSelector('#memberList [data-seat="A"]');
  await B.waitForSelector('#memberList [data-seat="B"]');
  await B.keyboard.press("e");
  assert.ok(await B.isVisible("#memberPanel"));
  await B.keyboard.press("Escape");
  await B.waitForSelector("#memberPanel", {state:"hidden"});
  await A.click("#memberBtn");
  await A.keyboard.press("Space");
  assert.equal((await snapshot(A)).running, false);
  assert.ok(await A.isVisible("#memberPanel"));
  await A.keyboard.press("Escape");
  await A.click("#chatBtn");
  await A.locator("#chatInput").pressSequentially("Q E 12");
  assert.equal(await A.inputValue("#chatInput"),"Q E 12");
  assert.equal((await snapshot(A)).time, 0);
  await A.press("#chatInput","Enter");
  await wait(B, () => document.querySelector("#chatLog").textContent.includes("Q E 12"));
  await A.press("#chatInput","Escape");
  await A.waitForSelector("#chatPanel", { state: "hidden" });
  console.log("成员面板、聊天与推演按键隔离通过");
}

async function checkpoints(A,B,C,paused) {
  async function saveAction(p, key) {
    await p.click("#battle-play [data-key=menu]");
    await p.click("#battle-saves [data-key=" + key + "]");
  }
  async function agree(snapshotAt) {
    for (const p of [A,B,C]) {
      await wait(p, time => !sb.combat.current.session.running && sb.combat.current.session.sim.time === time, snapshotAt.time);
      assert.deepEqual(await snapshot(p), snapshotAt);
    }
  }
  await saveAction(B,"KeyJ");
  for (const p of [A,B]) await wait(p, () => !document.querySelector("#battle-saves [data-key=load]").disabled);
  await B.click("#battle-play [data-key=step]");
  await wait(A, time => sb.combat.current.session.sim.time > time + 0.9, paused.time);
  const later = await snapshot(A);
  await agree(later);
  await saveAction(B,"load");
  await agree(paused);
  await saveAction(A,"undo");
  await agree(later);
  await saveAction(A,"load");
  await agree(paused);
  console.log("远端保存、单步推进、回退和托管端撤销均同步全房");
}

async function exercise() {
  const url = vite.resolvedUrls.local[0] + "#baltiisk-peninsula/3d";
  const [A,B,C] = await Promise.all(["甲","乙","丙"].map(name => client(url,name)));
  const key = await A.evaluate(() => sb.room.create(false));
  await sync(A);
  await B.evaluate(key => sb.room.join(key), key);
  await sync(B);
  await start(A,B,0);
  await stop(A,B);
  await deploy(A,B,combined.slice(0,1));
  await start(A,B,1);
  await stop(A,B);
  console.log("空桌及单侧部署均可全房推演");
  await deploy(A,B,combined);
  const original = await plan(A);
  await start(A,B,combined.length);
  await control(A,"A");
  await control(B,"A");
  await wait(A, () => document.querySelectorAll('#memberList [data-seat="A"]').length === 2);
  await control(B,"B");
  await panels(A,B);
  await Promise.all([focus(A),focus(B)]);
  const initial = await snapshot(B);
  assert.deepEqual(initial, await snapshot(A));
  const own = initial.units.find(u => u.card === 425);
  const opponent = initial.units.find(u => u.team === "A");
  assert.equal(await B.evaluate(() => sb.player.observe().side), "B");
  assert.equal(await B.evaluate(async id => (await sb.player.issue({kind:"stop",ids:[id]})).ok,opponent.id),false);
  await clickUnit(B, own.id);
  await B.waitForSelector("#baUnitDock:not([hidden])");
  await B.click("#baCmdDeck [data-code=X]");
  for (const p of [A,B]) await wait(p, () => sb.combat.current.session.houses.smoke.length === 1);
  assert.equal((await snapshot(A)).units.find(u => u.id === own.id).smokeLeft, own.smokeLeft - 1);
  await B.click("#baCmdDeck [data-code=R]");
  const point = await B.evaluate(() => sb.view.project(4270,3853));
  await B.mouse.click(point.x,point.y);
  for (const p of [A,B]) await wait(p, id => sb.combat.current.session.sim.units.find(u => u.id === id)?.order?.kind === "reverse", own.id);
  assert.equal((await snapshot(A)).time, 0);
  assert.deepEqual(await plan(B),original);
  if (process.env.ROOM_SCREEN) await B.screenshot({path: process.env.ROOM_SCREEN + "-selected.png"});
  console.log("同侧接管、红方指令面板打烟和倒车、暂停时同步通过");
  await A.click(play);
  await wait(B, () => sb.combat.current.session.running && sb.combat.current.session.sim.time > 0.3);
  await C.evaluate(key => sb.room.join(key), key);
  await seated(C, "watch", combined.length);
  await wait(C, () => sb.combat.current.session.running && sb.combat.current.session.sim.time > 0.3);
  assert.equal((await room(C)).id, (await room(A)).id);
  await wait(A, () => sb.combat.current.session.sim.time > 1.5);
  await A.click(play);
  const paused = await snapshot(A);
  assert.equal(paused.running,false);
  assert.notDeepEqual(paused.units.find(u => u.id === own.id).pos, own.pos);
  for (const p of [B,C]) {
    await wait(p, time => !sb.combat.current.session.running && sb.combat.current.session.sim.time === time, paused.time);
    assert.deepEqual(await snapshot(p),paused);
  }
  await focus(C);
  await clickUnit(C,own.id);
  assert.ok(await C.isDisabled(play));
  assert.equal(await C.evaluate(async id => (await sb.player.issue({kind:"stop",ids:[id]})).ok,own.id),false);
  assert.ok(await C.isHidden("#baCmdDeck"), "旁观者不能操作单位");
  console.log("中途加入即旁观推演，时间、位置、生命、烟幕和命令与托管端一致");
  await checkpoints(A,B,C,paused);
  await C.evaluate(() => sb.store.roomProvider.disconnect());
  await wait(C, () => !sb.store.table.battle.state);
  await C.evaluate(() => sb.store.roomProvider.connect());
  await seated(C, "watch", combined.length);
  await wait(C, t => sb.combat.current.session.sim.time === t, paused.time);
  assert.deepEqual(await snapshot(C),paused);
  await control(C,"B");
  await C.click("#battle-exit");
  await wait(C, () => !sb.store.room && !sb.combat?.current && sb.editor.writable);
  await wait(A, () => document.querySelector("#memberCount").textContent === "推演中 · 2 人");
  assert.deepEqual(await snapshot(B), paused);
  await C.close();
  // 新浏览器经邀请链接直接冷启动，不能依赖已打开的房间或已有的地图缓存。
  const newcomer = await client(await A.evaluate(() => sb.room.shareLink()), "新成员");
  await seated(newcomer,"watch",combined.length);
  assert.deepEqual(await snapshot(newcomer),paused);
  await stop(A,B,newcomer);
  for (const p of [A,B,newcomer]) assert.deepEqual(await plan(p),original);
  assert.deepEqual(errors,[]);
  console.log("暂停中重连、成员离开、邀请链接冷启动、结束后全员回到原部署通过");
}

try {
  const [line] = await once(service.stdout, "data");
  const target = "http://127.0.0.1:" + /端口 (\d+)/.exec(String(line))[1];
  vite = await createServer({ root, logLevel: "silent", cacheDir: join(dir,"vite"),
    server:{ host:"127.0.0.1",port:0,hmr:false,watch:null,proxy:{ "/ws":{ target,ws:true } } } });
  await vite.listen();
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:["--enable-unsafe-swiftshader","--use-angle=swiftshader","--disable-background-timer-throttling","--disable-renderer-backgrounding"]});
  await exercise();
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) {
    const exit = once(service,"exit");
    service.kill();
    await exit;
  }
  await vite?.close();
  rmSync(dir,{recursive:true,force:true});
}
