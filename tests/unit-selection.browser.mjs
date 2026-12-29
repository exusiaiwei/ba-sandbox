// 由 planning.browser.mjs 在真实地图中运行，使用同一个临时本机文档。
import assert from "node:assert/strict";

export async function checkUnitSelection(page) {
  const pointer = page.mouse, key = page.keyboard;
  const selected = () => page.evaluate(() => sb.overlay.selectedIds.sort());
  const historySize = () => page.evaluate(() => sb.store.undo.undoStack.length);
  const remoteDelete = id => page.evaluate(async id => {
    const { removeFromPeer } = await import("/tests/unit-selection-peer.mjs");
    removeFromPeer(sb.store.doc, id);
  }, id);
  const marks = () => page.evaluate(() => sb.editor.planning.observe().marks);
  const center = async id => {
    const selector = '#labels [data-id="' + id + '"]';
    await page.waitForFunction(sel => document.querySelector(sel)?.style.transform, selector);
    const rect = await page.locator(selector + " .mini-hud").boundingBox();
    return [rect.x + rect.width / 2, rect.y + rect.height / 2];
  };
  const dragBox = async (ids, add = false, size = ids.length) => {
    const points = await Promise.all(ids.map(center));
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const cam = await page.evaluate(() => sb.view.getCam());
    await key.down("Shift");
    if (add) await key.down("Control");
    await pointer.move(Math.min(...xs) - 53, Math.min(...ys) - 42);
    await pointer.down();
    await pointer.move(Math.max(...xs) + 32, Math.max(...ys) + 36, { steps: 3 });
    assert.ok(await page.locator("#unitBox").isVisible(), "框选起点附近的图标 " + JSON.stringify(points));
    assert.equal(await page.locator("#labels .in-box").count(), size);
    await pointer.up();
    if (add) await key.up("Control");
    await key.up("Shift");
    assert.deepEqual(await page.evaluate(() => sb.view.getCam()), cam);
    assert.ok(await page.locator("#unitBox").isHidden());
  };
  await page.locator('#toolBtns [data-t="pan"]').click();
  // 同一栋楼里的四个班，其中一个连叠牌的背面都放不下。
  await pointer.move(175, 150);
  const squadIds = await page.evaluate(() => {
    const { editor, view } = sb;
    const infantry = editor.planning.observe().marks.find(m => m.unitId === 57);
    editor.clearMap(infantry.map);
    view.flyTo({ mode: "2d", t: infantry.pts[0], h: 900 }, true);
    return editor.addMany(Array.from({ length: 4 }, () => infantry)).map(m => m.id);
  });
  await page.waitForFunction(() => document.querySelectorAll("#labels .roof-stacked").length === 3);
  const lead = await page.locator("#labels .roof-lead").getAttribute("data-id");
  await dragBox([lead], false, 4);
  assert.deepEqual(await selected(), squadIds.sort());
  await key.press("Escape");
  console.log("整叠驻楼步兵框选通过");
  for (const mode of ["2d", "3d"]) {
    await page.evaluate(async mode => {
      const { editor, view } = sb;
      const map = view.hf.data.info.slug;
      editor.clearMap(map);
      sb.setMode(mode);
      view.flyTo({ mode, t: [4500, 3000], h: 1400, o: [0, 1550, 950] }, true);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const points = [[445, 330], [645, 330], [850, 330], [445, 550]];
      const marks = points.map(([x, y], i) => ({
        id: "abcd"[i], at: i + 1, type: "unit", unitId: 235, color: i === 2 ? "enemy" : "own",
        map, pts: [view.pick(x, y)], mods: undefined,
      }));
      editor.planning.execute({ type: "put", mark: marks[0] });
      const mod = editor.planning.query({ type: "unit", id: "a" }).mods[0];
      marks[3].mods = { [mod.id]: mod.opts.find(o => o.id !== mod.def).id };
      editor.planning.execute({ type: "putMany", marks: marks.slice(1) });
    }, mode);
    const original = await marks();
    await dragBox(["a", "b"]);
    assert.deepEqual(await selected(), ["a", "b"]);
    assert.equal(await page.locator("#stSelection").innerText(), "已选 2");
    assert.ok(await page.locator("#unitCard").isHidden());
    assert.equal(await page.locator("#labels .unit.sel").count(), 2);
    await dragBox(["c"], true);
    assert.deepEqual(await selected(), ["a", "b", "c"]);
    assert.equal(await page.locator("#stSelection").innerText(), "已选 3");
    await key.down("Shift");
    await pointer.click(...await center("c"));
    await key.up("Shift");
    assert.deepEqual(await selected(), ["a", "b"]);
    assert.equal(await page.locator("#stSelection").innerText(), "已选 2");
    await key.press("Escape");
    assert.deepEqual(await selected(), []);
    await pointer.dblclick(...await center("a"));
    assert.deepEqual(await selected(), ["a", "b"]);
    const [x, y] = await center("a");
    await pointer.move(x, y);
    await pointer.down();
    const element = await page.locator('#labels [data-id="a"]').elementHandle();
    await pointer.move(x + 2, y + 1);
    assert.equal(await page.evaluate(() => sb.overlay.motion.active), false);
    await pointer.move(x + 85, y + 100, { steps: 4 });
    await page.waitForFunction(x => document.querySelector('#labels [data-id="a"]').getBoundingClientRect().right > x + 60, x);
    await page.waitForFunction(() => sb.overlay.motion.lift("a") === 1);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#labels .piece-moving")].map(e => e.dataset.id).sort()), ["a", "b"]);
    assert.ok(await element.evaluate(el => {
      const box = el.querySelector(".ms").getBoundingClientRect();
      const icon = el.querySelector(".ms > *").getBoundingClientRect();
      const mini = sb.minis.minis.get("a");
      return Math.abs(box.y + box.height / 2 - icon.y - icon.height / 2 - 5) < .15 &&
        (sb.view.mode === "3d" ? mini.body.position.y > 0 : !mini.body.position.y);
    }));
    assert.deepEqual(await marks(), original, "预览期间不应写入共享方案");
    assert.ok(await element.evaluate(el => el.isConnected), "不反复挂载剪影");
    await key.press("Escape");
    await pointer.up();
    await page.waitForFunction(() => !document.querySelector("#labels .piece-moving"));
    assert.equal(await page.evaluate(() => sb.overlay.motion.active), false);
    assert.deepEqual(await marks(), original);
    // 从框选直接拖动。跨过常见的 500ms 撤销合并窗口，松手前不应产生任何写入。
    await key.press("Escape");
    await dragBox(["a", "b"]);
    const before = await historySize();
    await pointer.move(x, y);
    await pointer.down();
    await pointer.move(x + 40, y + 55, { steps: 3 });
    await page.waitForFunction(() => sb.overlay.dragMark("a") && sb.overlay.dragMark("b"));
    await page.waitForTimeout(600);
    assert.deepEqual(await marks(), original);
    assert.equal(await historySize(), before);
    await pointer.move(x + 85, y + 100, { steps: 4 });
    await pointer.up();
    const moved = await marks();
    assert.equal(await historySize(), before + 1);
    assert.deepEqual(await selected(), ["a", "b"]);
    await page.waitForFunction(() => !sb.overlay.motion.active);
    assert.equal(await page.locator("#labels .piece-moving").count(), 0);
    for (const i of [0, 1]) assert.notDeepEqual(moved[i].pts, original[i].pts);
    assert.deepEqual(moved.slice(2), original.slice(2));
    for (const axis of [0, 1]) {
      const gap = list => list[1].pts[0][axis] - list[0].pts[0][axis];
      assert.ok(Math.abs(gap(moved) - gap(original)) < 0.11);
    }
    await key.press("Control+z");
    assert.deepEqual(await marks(), original);
    await key.press("z");
    assert.ok((await marks()).slice(0, 2).every(m => m.yaw === Math.PI / 12));
    await key.press("Control+z");
    assert.deepEqual(await marks(), original);
    await key.press("Control+d");
    const copies = await selected();
    assert.deepEqual(copies, (await marks()).slice(4).map(m => m.id).sort());
    assert.equal(copies.length, 2);
    await key.press("Delete");
    assert.deepEqual(await marks(), original);
    assert.deepEqual(await selected(), []);
    await key.press("Control+z");
    assert.equal((await marks()).length, 6);
    await key.press("Control+z");
    assert.deepEqual(await marks(), original);
    await dragBox(["a", "b"]);
    await page.evaluate(() => { sb.store.status = "obsolete"; });
    await key.press("x");
    await key.press("Delete");
    assert.deepEqual(await marks(), original);
    await page.evaluate(() => { sb.store.status = "local"; });

    // 第一趟移动已提交，第二趟还在预览。队友删除 b 后，正在预览的整组失效；
    // 松手不写回旧坐标，撤销与重做也只能移动仍在队伍中的 a。
    await pointer.move(...await center("a"));
    await pointer.down();
    await pointer.move(x + 65, y + 75, { steps: 3 });
    await pointer.up();
    await page.waitForFunction(() => !sb.overlay.motion.active);
    const convoy = await marks();
    assert.notDeepEqual(convoy[0].pts, original[0].pts);
    assert.notDeepEqual(convoy[1].pts, original[1].pts);
    const committed = await historySize();
    await pointer.move(...await center("a"));
    await pointer.down();
    await pointer.move(x + 115, y + 135, { steps: 3 });
    await page.waitForFunction(() => sb.overlay.dragMark("a") && sb.overlay.dragMark("b"));
    await remoteDelete("b");
    assert.ok(await page.evaluate(() => !sb.overlay.dragMark("a") && !sb.overlay.dragMark("b") && !sb.overlay.motion.active));
    await pointer.move(x + 140, y + 145);
    await pointer.up();
    const survivors = list => list.filter(m => m.id !== "b");
    assert.deepEqual(await marks(), survivors(convoy));
    assert.equal(await historySize(), committed);
    await key.press("Control+z");
    assert.deepEqual(await marks(), survivors(original));
    await key.press("Control+y");
    assert.deepEqual(await marks(), survivors(convoy));
    await key.press("Control+z");
    assert.deepEqual(await marks(), survivors(original));
    assert.deepEqual(await selected(), ["a"]);
    assert.equal(await page.locator("#stSelection").textContent(), "");
    assert.ok(await page.locator("#unitCard").isVisible());
    await key.press("Escape");
    assert.deepEqual(await selected(), []);
    const idleFrame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await idleFrame();
    await pointer.move(...await center("a"));
    await pointer.down();
    await pointer.move(x + 95, y + 120, { steps: 3 });
    await idleFrame();
    assert.ok(await page.evaluate(() => !!sb.overlay.dragMark("a") && !sb.overlay.motion.active));
    await key.press("Escape");
    await pointer.up();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await idleFrame();
    await pointer.move(...await center("a"));
    await pointer.down();
    await pointer.move(x + 60, y + 100, { steps: 3 });
    await page.waitForFunction(() => sb.overlay.motion.lift("a") === 1, undefined, { timeout: 5000 });
    // 协作时另一端在拖动期间删掉该单位。无需等到下一次鼠标移动才清预览。
    await remoteDelete("a");
    assert.ok(await page.evaluate(() => !sb.overlay.dragMark("a") && !sb.overlay.motion.active));
    await pointer.up();
    assert.deepEqual(await selected(), []);
    console.log(mode, "框选、追加、双击、编组拖动、转向、复制删除、撤销、只读与选区失效通过");
  }
}
