import type { Card, Team } from "./engine/engagement.ts";
import { unitIcon } from "../src/icons";
import type { Point } from "../src/route";
import type { Purchase } from "./reinforcements";
import type { UI } from "./input";
import { infantryFilter, infantryList } from "./loadout";
import { arrange, type Choice } from "./manifest.ts";
import { cardDetails, type RefitEditor, type CardShop } from "./refit";
import { SUPPLY_PRICE } from "./logistics.ts";

type Shop = CardShop & {
  maxBatch?: number;
  reinforceBatchAt(team: Team, point: Point, orders: Purchase[], signal: AbortSignal): Promise<unknown>;
};

export function reserveQueue(world:Shop, ui:Pick<UI, "mode" | "reinforcement">, signal:AbortSignal, editor:RefitEditor,
  close:()=>void, update:()=>void, notify:(text:string)=>void) {
  const { canModify, effectiveUnit, modTitle } = cardDetails(world.environment.catalog);
  const hint = document.getElementById("unitHint")!;
  const strip = document.createElement("section");
  strip.id = "reserve-queue";
  strip.className = "instrument shell-rim";
  strip.hidden = true;
  strip.innerHTML = `<header><b></b><small></small><button type="button" data-refit>改装</button><button type="button" data-clear>清空</button></header>
    <div class="reserve-units"></div>
    <div class="reserve-warning" role="status"></div>
    <section class="reserve-loadout" hidden>
      <div class="uhead">
        <div class="utitle"><b>自动配载</b><span></span><button class="icon" title="收起（Esc）">×</button></div>
        <div class="reserve-riders"></div>
        <label class="cargo-fill" hidden><input type="checkbox">装满剩余载重<small></small></label>
        ${infantryFilter}
      </div>
      <div class="cargo-list"></div>
    </section>`;
  document.body.append(strip);
  const items = strip.querySelector<HTMLElement>(".reserve-units")!;
  const sheet = strip.querySelector<HTMLElement>(".reserve-loadout")!;
  const riders = sheet.querySelector<HTMLElement>(".reserve-riders")!;
  const fill = sheet.querySelector("input")!;
  for (const row of [items,riders]) row.addEventListener("wheel",e=>{
    if (e.deltaX || !e.deltaY || e.ctrlKey || row.scrollWidth<=row.clientWidth) return;
    row.scrollLeft+=e.deltaY;
    e.preventDefault();
  },{passive:false,signal});
  const picks:Choice[] = [];
  let rows:ReturnType<typeof arrange> = [];
  let team:Team = "A", active:Choice|undefined;
  let showInfantry:ReturnType<typeof infantryList>|undefined;
  let sending:AbortController|undefined;
  signal.addEventListener("abort",()=>{ sending?.abort(); strip.remove(); });
  const icon = (card:Card) => unitIcon(effectiveUnit(card),team==="A"?"own":"enemy",16);

  const modify=strip.querySelector<HTMLButtonElement>("[data-refit]")!;
  function refit(at=0) {
    if (sending) return;
    editor.open(picks.map(p=>p.card),team,cards=>{
      if(sending || picks.length!==cards.length) throw Error("增援队列已变化");
      for (const [i,pick] of picks.entries()) pick.card=cards[i];
      if (active && !active.card.seats && !active.card.freightCapacity) active=undefined;
      render();
      update();
    },at);
  }
  modify.onclick=()=>refit(active ? picks.indexOf(active) : 0);

  function renderLoadout() {
    sheet.hidden = !active;
    if (!active) return;
    const carriers = rows.filter(r=>r.total);
    const total = carriers.reduce((n,r)=>n+r.total,0);
    const free = carriers.reduce((n,r)=>n+r.space,0);
    const foot = rows.filter(r=>r.order.card.roster?.length).length;
    sheet.querySelector("b")!.textContent=total ? "自动配载" : active.card.name;
    sheet.querySelector(".utitle span")!.textContent=total ?
      (total-free)+" / "+total+" 人"+(foot?" · 步行 "+foot+" 队":"") : "";
    const current=rows.find(r=>r.source===active)!;
    fill.parentElement!.hidden=!active.card.freightCapacity;
    fill.checked=!!active.fill;
    fill.parentElement!.querySelector("small")!.textContent=current.order.freight+" kg";
    riders.hidden=!total;
    sheet.querySelector<HTMLElement>(".cargo-filter")!.hidden=!total;
    sheet.querySelector<HTMLElement>(".cargo-list")!.hidden=!total;
    if (!total) return;

    const groups = new Map<Card,number>();
    for (const {card} of picks) if (card.roster?.length) groups.set(card,(groups.get(card)??0)+1);
    const x=riders.scrollLeft;
    riders.replaceChildren(...Array.from(groups,([card,n])=>{
      const b=document.createElement("button");
      b.title=[card.name,modTitle(card),"减少一队"].filter(Boolean).join(" · ");
      b.innerHTML=icon(card);
      b.append("×"+n);
      b.onclick=()=>{ const pick=[...picks].reverse().find(p=>p.card===card); if(pick) remove(pick); };
      return b;
    }));
    if (!groups.size) riders.textContent="每次一队，按顺序轮流上车";
    riders.scrollLeft=x;
    showInfantry ??= infantryList(world,sheet,team,world.environment.catalog.unitDef(carriers[0].order.card.id)?.nation??"",add,subtract);
    showInfantry(Math.max(...carriers.map(r=>r.total)),Math.max(...carriers.map(r=>r.space)),true);
  }
  function render() {
    rows=arrange(picks);
    strip.hidden = !rows.length;
    modify.disabled=!!sending;
    strip.querySelector<HTMLButtonElement>("[data-clear]")!.disabled=!!sending;
    modify.hidden=!picks.some(p=>canModify(p.card));
    hint.textContent = sending ? "正在规划增援路线…" : rows.length ?
      "左键地图派出整批 · 右键单位减一" : "点单位加入队列 · 步兵自动配载";
    if (!rows.length) {
      items.replaceChildren();
      sheet.hidden=true;
      if (ui.mode==="reinforce") ui.mode = undefined;
      ui.reinforcement = undefined;
      return;
    }
    ui.mode = "reinforce";
    ui.reinforcement = { place, cancel:clear };
    const unavailable=[...new Set(picks.flatMap(p=>p.card.unsupported??[]))];
    const warning=strip.querySelector<HTMLElement>(".reserve-warning")!;
    warning.textContent=warning.title=unavailable.length ? "未模拟 · "+unavailable.join("、") : "";
    const x = items.scrollLeft;
    let cost = 0;
    items.replaceChildren(...rows.map(({source,order},i)=>{
      const {card,passengers,freight} = order;
      cost += (world.freeAir && card.wing ? 0 : card.cost) + passengers.reduce((sum,c)=>sum+c.cost,0) + freight*SUPPLY_PRICE;
      const item = document.createElement("div");
      item.className = "reserve-item";
      item.classList.toggle("editing",active===source && !!card.freightCapacity);
      const edit = document.createElement("button");
      edit.type = "button";
      edit.title = [card.name,modTitle(card),card.unsupported?.length?"未模拟 "+card.unsupported.join("、"):"",...passengers.map(c=>[c.name,modTitle(c)].filter(Boolean).join(" · ")),freight?freight+" kg":"",card.roster?.length?"步行":""].filter(Boolean).join(" · ");
      edit.disabled = !!sending || !card.seats && !card.freightCapacity && !canModify(card);
      item.classList.toggle("modified",!!card.mods || passengers.some(c=>c.mods));
      edit.innerHTML = icon(card);
      const label = document.createElement("small");
      label.textContent = card.name;
      edit.setAttribute("aria-label","第 "+(i+1)+" 个 · "+edit.title);
      edit.append(label);
      if (passengers.length || freight || card.roster?.length) {
        const payload = document.createElement("span");
        payload.className = "payload-count";
        payload.textContent = passengers.length ? "+"+passengers.length : freight ? "补" : "步";
        edit.append(payload);
      }
      edit.onclick = ()=>{ if(!card.seats && !card.freightCapacity) refit(picks.indexOf(source)); else { active=source;render(); } };
      const del = document.createElement("button");
      del.type = "button";
      del.disabled = !!sending;
      del.title = "移除 "+card.name;
      del.textContent = "×";
      del.onclick = ()=>remove(source);
      item.append(edit,del);
      item.oncontextmenu = e=>{e.preventDefault(); remove(source);};
      return item;
    }));
    items.scrollLeft = x;
    strip.querySelector("b")!.textContent = "待派出 "+rows.length;
    strip.querySelector("small")!.textContent = world.freeAir && rows.every(r=>r.order.card.wing)
      ? "免费 · 同时出动" : Number(cost.toFixed(2))+" 点";
    renderLoadout();
  }
  function remove(source:Choice) {
    if (sending) return;
    const i=picks.indexOf(source);
    if (i<0) return;
    picks.splice(i,1);
    if (active===source) active=picks.find(p=>p.card.seats || p.card.freightCapacity);
    render();
    update();
  }
  function subtract(id:number) {
    const i=picks.map(p=>p.card.id).lastIndexOf(id);
    if (i>=0) remove(picks[i]);
  }
  function add(card:Card) {
    if (sending) return;
    if (world.maxBatch && picks.length >= world.maxBatch) return notify("每批最多 " + world.maxBatch + " 个单位，含载员");
    const choice={card};
    picks.push(choice);
    if (card.seats || card.freightCapacity) active=choice;
    const size=rows.length;
    render();
    if (rows.length>size) items.scrollLeft=items.scrollWidth;
    update();
  }
  function back() {
    if (!active) return false;
    active=undefined;
    render();
    return true;
  }
  function clear() {
    sending?.abort();
    sending = undefined;
    picks.length = 0;
    active=undefined;
    showInfantry=undefined;
    sheet.querySelector<HTMLInputElement>(".cargo-filter input")!.value="";
    render();
  }
  async function place(point:Point, repeat:boolean) {
    if (sending || !rows.length) return;
    const job = sending = new AbortController();
    active=undefined;
    render();
    try {
      const count = rows.length;
      await world.reinforceBatchAt(team,point,rows.map(r=>r.order),job.signal);
      if (job.signal.aborted) return;
      if (!repeat) { sending=undefined; close(); }
      notify((team==="A"?"蓝方":"红方")+" · 已下达 "+count+" 个增援指令");
    } catch (e) {
      if (!job.signal.aborted) throw e;
    } finally {
      if (sending===job && !signal.aborted) {
        sending=undefined;
        render();
      }
    }
  }
  fill.onchange=()=>{ if (active) {active.fill=fill.checked;render();} };
  sheet.querySelector("button")!.onclick=back;
  strip.querySelector<HTMLButtonElement>("[data-clear]")!.onclick = ()=>{clear();update();};
  document.getElementById("unitList")!.addEventListener("contextmenu",e=>{
    if (!picks.length) return;
    const id = (e.target as Element).closest<HTMLElement>(".uitem")?.dataset.id;
    if (!id) return;
    e.preventDefault();
    subtract(Number(id));
  },{signal});
  return { clear, render, get sending() { return !!sending; }, open(side:Team) { team=side; render(); }, back, add };
}
