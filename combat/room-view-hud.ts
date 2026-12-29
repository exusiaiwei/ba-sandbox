import { CRIT_ICON_SPECS, orderIconSvg } from "../src/game-icons";
import { unitIcon } from "../src/icons";
import type { UnitCatalog } from "../src/units";
import { unpackCrit } from "../src/unit-status";
import type { Side, UnitFrame } from "./room-contract";
import { orderDestination } from "./room-view-state.ts";

type Actions = { aim(): void; stop(): void; choose(id: string, remove: boolean): void };

function panel(id: string, label: string) {
  const el = document.createElement("section");
  el.id = id;
  el.setAttribute("aria-label", label);
  el.className = "instrument shell-rim";
  el.hidden = true;
  document.body.append(el);
  return el;
}

function status(unit: UnitFrame, visible: ReadonlyMap<string, UnitFrame>) {
  const order = unit.order;
  if (order?.kind === "attack") return orderDestination(unit, unit.team, visible) ? "集火" : "目标丢失";
  if (order?.kind === "attackMove") return "攻击移动";
  if (order?.kind === "move") return "移动中";
  return unit.roof ? "驻楼" : "待命";
}

const track = '<div class="ud-track"><div class="ud-fill"></div></div>';
function meter(el: HTMLElement, value: number, stress = false) {
  const n = Math.round(Math.min(100, Math.max(0, value)));
  el.style.width = n + "%";
  el.style.background = stress ? n >= 80 ? "#ff3b30" : n >= 50 ? "#ffad2e" : "#77b7e5"
    : n > 60 ? "#7ee5a5" : n > 30 ? "#f4d42a" : "#ff5a47";
}

// 使用本机战斗的单位卡与指令格。选择没有变化时保留按钮、键盘焦点和滚动位置。
export function roomHud(catalog: UnitCatalog, side: Side, actions: Actions) {
  const dock = panel("baUnitDock", "己方单位");
  const deck = panel("baCmdDeck", "战斗指令");
  deck.classList.add("hosted-orders");
  deck.innerHTML = '<div class="cmd-float-tip"></div><div class="cmd-grid"></div>';
  const grid = deck.querySelector(".cmd-grid")!;
  const tip = deck.querySelector<HTMLElement>(".cmd-float-tip")!;
  let armed = false;
  function hint(key = "") {
    if (!key && armed) key = "Q";
    tip.classList.toggle("show", !!key);
    tip.textContent = key === "Q" ? "点地攻击移动，点敌集火" : key === "E" ? "停止并清空指令" : "";
  }
  function button(key: "Q" | "E") {
    const el = document.createElement("button");
    const q = key === "Q";
    el.type = "button";
    el.className = "cmd-tile";
    el.dataset.code = key;
    el.dataset.key = "Key" + key;
    el.dataset.action = q ? "attackMove" : "stop";
    el.setAttribute("aria-label", q ? "攻击移动 (Q)" : "停止 (E)");
    el.innerHTML = "<kbd>" + key + "</kbd>" + orderIconSvg(q ? "attack" : "stop", 18);
    el.onpointerenter = el.onfocus = () => hint(key);
    el.onpointerleave = el.onblur = () => hint();
    el.onclick = e => {
      // 鼠标操作后把快捷键还给地图，键盘聚焦时仍可用 Tab 巡览指令。
      if (e.detail) el.blur();
      if (q) actions.aim(); else actions.stop();
    };
    grid.append(el);
    return el;
  }
  const attack = button("Q");
  button("E");
  dock.onclick = e => {
    const id = (e.target as Element).closest<HTMLElement>("[data-unit]")?.dataset.unit;
    if (id) actions.choose(id, e.shiftKey);
  };

  let last: UnitFrame[] = [];
  let update: ((unit: UnitFrame, visible: ReadonlyMap<string, UnitFrame>) => void)[] = [];
  function cards(units: UnitFrame[]) {
    const multi = units.length > 1;
    dock.innerHTML = multi
      ? '<div class="ud-head"><div class="ud-title-wrap"><div class="ud-title-row"><span class="ud-name">已选 ' +
        units.length + ' 个单位</span><span class="ud-state-pill">Tab 循环子选</span></div></div></div>' +
        '<div class="ud-multi-grid"></div>'
      : '<div class="ud-head"><div class="ud-sil"></div><div class="ud-title-wrap">' +
        '<div class="ud-title-row"><span class="ud-name"></span><span class="ud-state-pill"></span></div>' +
        '<div class="ud-chips"></div></div></div><div class="ud-vitals">' +
        '<div><div class="ud-meter-hd">生命<b></b></div>' + track + '</div>' +
        '<div><div class="ud-meter-hd">压力<b></b></div>' + track + '</div></div>';
    const list = dock.querySelector(".ud-multi-grid");
    update = units.map(unit => {
      const def = catalog.resolve(unit.unitId, unit.mods)!;
      const icon = unitIcon(def, side === "A" ? "own" : "enemy", 16);
      let card: HTMLElement = dock;
      if (list) {
        const el = document.createElement("button");
        el.className = "ud-mini-card";
        el.dataset.unit = unit.id;
        el.type = "button";
        el.innerHTML = '<span class="ud-mini-top"><i>' + icon + '</i><b></b></span>' + track + track;
        el.querySelector("b")!.textContent = def.name;
        list.append(el);
        card = el;
      } else {
        card.querySelector(".ud-sil")!.innerHTML = icon;
        card.querySelector(".ud-name")!.textContent = def.name;
      }
      const [hp, stress] = card.querySelectorAll<HTMLElement>(".ud-fill");
      const [health, pressure] = card.querySelectorAll(".ud-meter-hd b");
      let previous = "";
      return (u: UnitFrame, visible: ReadonlyMap<string, UnitFrame>) => {
        const state = status(u, visible);
        const key = [state, u.hp, u.maxHp, u.stressPct, u.crit, u.order?.queued, u.roof].join("/");
        if (key === previous) return;
        previous = key;
        const life = +u.hp.toFixed(1) + " / " + u.maxHp;
        meter(hp, u.hp / u.maxHp * 100);
        stress.parentElement!.hidden = u.stressPct === undefined;
        if (u.stressPct !== undefined) meter(stress, u.stressPct, true);
        if (multi) {
          card.title = def.name + " · " + life + " · " + state + " · Shift 点击移出";
          return;
        }
        health.textContent = life;
        pressure.parentElement!.parentElement!.hidden = u.stressPct === undefined;
        pressure.textContent = Math.round(u.stressPct ?? 0) + "%";
        card.querySelector(".ud-state-pill")!.textContent = state;
        const chips = card.querySelector(".ud-chips")!;
        chips.replaceChildren();
        const chip = (text: string, kind: string) => {
          const el = document.createElement("span");
          el.className = "ud-chip " + kind;
          el.textContent = text;
          chips.append(el);
        };
        if (u.roof && state !== "驻楼") chip("驻楼", "info");
        if (u.order?.queued) chip("后续 " + u.order.queued, "info");
        unpackCrit(u.crit ?? 0).forEach((level, i) => {
          if (level) chip(CRIT_ICON_SPECS[i].name + (level === 2 ? "重伤" : "受损"), level === 2 ? "danger" : "warn");
        });
      };
    });
  }

  return {
    render(selected: ReadonlySet<string>, visible: ReadonlyMap<string, UnitFrame>, aim: boolean, refresh = false) {
      const units: UnitFrame[] = [];
      for (const id of selected) {
        const unit = visible.get(id);
        if (unit?.team === side && unit.hp > 0) units.push(unit);
      }
      dock.hidden = deck.hidden = !units.length;
      if (armed !== aim || !last.length) {
        armed = aim;
        attack.classList.toggle("on", armed);
        attack.setAttribute("aria-pressed", String(armed));
        hint();
      }
      if (!units.length) {
        if (last.length) { dock.replaceChildren(); update = []; last = []; }
        return;
      }
      if (refresh || last.length !== units.length || units.some((u, i) => u.id !== last[i].id ||
          u.unitId !== last[i].unitId || JSON.stringify(u.mods) !== JSON.stringify(last[i].mods))) cards(units);
      last = units;
      units.forEach((unit, i) => update[i](unit, visible));
    },
    close() { dock.remove(); deck.remove(); },
  };
}
