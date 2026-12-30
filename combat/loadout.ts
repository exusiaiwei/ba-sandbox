import type { Card, Team, Unit } from "./engine/engagement.ts";
import { unitIcon } from "../src/icons";
import { cardDetails, type RefitEditor, type CardShop } from "./refit";
import { capacity } from "./transport.ts";
import type { Sandbox } from "./live";
import type { Purchase } from "./reinforcements";

const esc = (name:string) => name.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");

export const infantryFilter = `<div class="cargo-filter">
  <input type="search" placeholder="搜索步兵班组…" aria-label="搜索步兵班组">
  <select aria-label="班组阵营"><option value="">全部</option><option value="us">美国</option><option value="ru">俄罗斯</option></select>
</div>`;

// Both pickers keep their filter, scroll position and row heights while the
// manifest changes. A starting vehicle has a hard limit. Reserves can walk.
export function infantryList(world:CardShop, root:HTMLElement, team:Team, country:string,
  add:(card:Card)=>void, remove:(id:number)=>void) {
  const list=root.querySelector<HTMLElement>(".cargo-list")!;
  const filter=root.querySelector<HTMLInputElement>(".cargo-filter input")!;
  const nation=root.querySelector<HTMLSelectElement>(".cargo-filter select")!;
  nation.value=country;
  const available=[...world.cards.values()].filter(c=>{
    const d=world.environment.catalog.unitDef(c.id);
    return d && !d.hidden && c.roster?.length;
  });
  let maximum=0, remaining=0, auto=false;
  function render() {
    const q=filter.value.trim().toLowerCase();
    const candidates=available.filter(c=>c.roster!.length<=maximum &&
      (!nation.value || world.environment.catalog.unitDef(c.id)?.nation===nation.value) && c.name.toLowerCase().includes(q));
    const y=list.scrollTop;
    list.innerHTML=candidates.map(c=>{
      const size=c.roster!.length, full=size>remaining;
      const icon=unitIcon(world.environment.catalog.unitDef(c.id)!,team==="A"?"own":"enemy",16);
      return `<button class="uitem" data-add="${c.id}" ${full&&!auto?"disabled":""}>
        <span class="g">${icon}</span><span>${esc(c.name)}<small>${size} 人${full?(auto?" · 步行":" · 座位不足"):""}</small></span><span class="c">${c.cost}</span></button>`;
    }).join("") || '<div class="cargo-empty">没有符合条件的步兵</div>';
    list.scrollTop=y;
  }
  filter.oninput=nation.onchange=render;
  list.onclick=e=>{
    const b=(e.target as Element).closest<HTMLButtonElement>("[data-add]");
    if (b && !b.disabled) add(world.cards.get(Number(b.dataset.add))!);
  };
  list.oncontextmenu=e=>{
    const id=(e.target as Element).closest<HTMLElement>("[data-add]")?.dataset.add;
    if (id) { e.preventDefault(); remove(Number(id)); }
  };
  return (total:number, free:number, allowFoot=false)=>{
    maximum=total; remaining=free; auto=allowFoot;
    render();
  };
}

// Editing an existing deployment is local to that one vehicle.
export function loadoutPanel(world:Sandbox, signal:AbortSignal, editor:RefitEditor,
  onConfirm:(order:Purchase, existing:Unit)=>void, onBack:()=>void) {
  const { canModify, effectiveUnit } = cardDetails(world.environment.catalog);
  const panel = document.getElementById("unitPanel")!;
  const sheet = document.createElement("section");
  sheet.id = "battle-loadout";
  sheet.hidden = true;
  panel.append(sheet);
  let refreshIcons: (() => void) | undefined;
  function close() {
    refreshIcons = undefined;
    sheet.hidden = true;
    sheet.replaceChildren();
    panel.classList.remove("loading-cargo");
    sheet.onclick = null;
  }
  signal.addEventListener("abort",()=>{ close(); sheet.remove(); });

  function open(existing:Unit) {
    const { card,team }=existing;
    const manifest=world.session.transport.passengers(existing).map(u=>u.card);
    const freight=card.freightCapacity ?? 0;
    const carrier=!!card.seats;
    function icon(c:Card) { return unitIcon(effectiveUnit(c),team==="A"?"own":"enemy",16); }
    panel.classList.add("loading-cargo");
    sheet.hidden = false;
    sheet.innerHTML = `<div class="uhead">
      <div class="utitle"><b>开局配载</b><button type="button" class="icon" data-back title="返回（Esc）">×</button></div>
      <div class="cargo-carrier"><span>${icon(card)}</span><strong>${esc(card.name)}</strong><b></b></div>
      <div class="cargo-slots" ${carrier?"":"hidden"}></div>
      <div class="cargo-crew" ${carrier?"":"hidden"}></div>
      <label class="cargo-fill" ${freight?"":"hidden"}><input type="checkbox" ${existing.freight?"checked":""}>装满剩余载重<small></small></label>
      ${carrier?infantryFilter:""}
    </div>
    <div class="cargo-list" ${carrier?"":"hidden"}></div>
    <div class="cargo-footer"><button data-crew-mod>班组改装</button><button data-back>取消</button><button class="cargo-commit" data-confirm>确认配载</button></div>`;
    const get = <T extends HTMLElement=HTMLElement>(css:string) => sheet.querySelector<T>(css)!;
    const crew = get(".cargo-crew");
    const fill = get<HTMLInputElement>(".cargo-fill input");
    const stock = () => fill.checked ? capacity(card,manifest).freight : 0;
    const show = carrier ? infantryList(world,sheet,team,world.environment.catalog.unitDef(card.id)?.nation??"",
      c=>{manifest.push(c);render();}, id=>{
        const i=manifest.map(c=>c.id).lastIndexOf(id);
        if (i>=0) {manifest.splice(i,1);render();}
      }) : undefined;
    function render() {
      const {total,used,remaining} = capacity(card,manifest);
      get(".cargo-carrier b").textContent = carrier ? used+" / "+total+" 人" : "";
      get(".cargo-slots").innerHTML = Array.from({length:total},(_,i)=>`<i class="${i<used?"taken":""}"></i>`).join("");
      crew.innerHTML = manifest.length ? manifest.map((c,i)=>
        `<button data-remove="${i}" title="移出班组">${icon(c)}<span>${esc(c.name)}</span><small>${c.roster!.length} 人</small>×</button>`).join("")
        : "<small>空载 · 从下方选择步兵</small>";
      get("[data-crew-mod]").hidden=!manifest.some(canModify);
      get(".cargo-fill small").textContent = stock()+" / "+freight+" kg";
      show?.(total,remaining);
    }
    refreshIcons=()=>{
      get(".cargo-carrier span").innerHTML=icon(card);
      render();
    };
    fill.onchange=render;
    sheet.onclick = e=>{
      const b = (e.target as Element).closest("button");
      if (!b || b.disabled) return;
      const d = b.dataset;
      if ("back" in d) { close(); onBack(); }
      if ("crewMod" in d) editor.open(manifest,team,next=>{
        if(capacity(card,next).remaining<0) throw Error("班组改装后超过载员上限");
        manifest.splice(0,manifest.length,...next);
        render();
      });
      if ("confirm" in d) onConfirm({card,passengers:[...manifest],freight:stock()},existing);
      if ("remove" in d) {manifest.splice(Number(d.remove),1);render();}
    };
    render();
  }
  return { open, close, refreshIcons:()=>refreshIcons?.(), get active(){return !sheet.hidden;},
    back(){sheet.querySelector<HTMLButtonElement>("[data-back]")?.click();} };
}
