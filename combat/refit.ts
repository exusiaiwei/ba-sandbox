import { bindModFields, modFields } from "../src/mod-editor";
import { type UnitCatalog, unitModSummary } from "../src/units";
import { unitIcon } from "../src/icons";
import type { Card, Team } from "./engine/engagement";
import { configuredCard } from "./catalog";
// Shared picker data. Room guests never need a local simulation or the opposing roster.
export type CardShop = {
  cards: Map<number, Card>;
  environment: { catalog: UnitCatalog };
  readonly freeAir?: boolean;
};

export function cardDetails(catalog: UnitCatalog) {
  return {
    canModify: (c: Card) => !!catalog.unitDef(c.id)?.mods?.some(m => m.opts.length > 1),
    effectiveUnit: (c: Card) => catalog.resolve(c.id, c.mods)!,
    modTitle: (c: Card) => unitModSummary(catalog.unitDef(c.id)!, c.mods)
      .map(m => m.slot + " · " + m.name).join(" / "),
  };
}
export type CardDetails = ReturnType<typeof cardDetails>;
export type RefitEditor=ReturnType<typeof refitEditor>;

// A private draft for each individual purchase, including passengers.
// Apply is atomic, cancel never touches the queue, the simulation or the board.
export function refitEditor(world:CardShop, signal:AbortSignal) {
  const { canModify, effectiveUnit } = cardDetails(world.environment.catalog);
  const panel=document.createElement("dialog");
  panel.id="combat-refit";
  panel.className="instrument shell-rim";
  panel.setAttribute("aria-label","改装配置");
  document.body.append(panel);
  signal.addEventListener("abort",()=>panel.remove());
  function open(cards:Card[], team:Team, apply:(cards:Card[])=>void | Promise<void>, at=0) {
    if (panel.open || !cards.some(canModify)) return;
    const draft=[...cards];
    let index=canModify(cards[at]) ? at : cards.findIndex(canModify);
    panel.innerHTML=`<header><strong>单位改装</strong><button type="button" class="icon" data-back aria-label="取消改装">×</button></header>
      <select aria-label="改装对象" class="refit-unit"></select>
      <div class="refit-title"><i></i><b></b><small></small></div>
      <div class="refit-fields"></div>
      <div class="refit-detail"></div><div class="refit-alert" role="status"></div>
      <footer><button data-cancel>取消</button><button data-apply>应用改装</button></footer>`;
    const get=(q:string)=>panel.querySelector<HTMLElement>(q)!;
    const select=panel.querySelector("select")!;
    const fields=get(".refit-fields");
    const error=get(".refit-alert");
    for (const [i,c] of cards.entries()) {
      if (canModify(c)) select.add(new Option((i+1)+" · "+c.name,String(i)));
    }
    select.hidden=select.options.length<2;
    select.value=String(index);
    select.onchange=()=>{ index=Number(select.value); render(); };
    get("[data-cancel]").onclick=get("[data-back]").onclick=()=>panel.close();
    const commit = get("[data-apply]") as HTMLButtonElement;
    panel.oncancel = e => { if (commit.disabled) e.preventDefault(); };
    commit.onclick = async () => {
      try {
        const pending = apply(draft);
        if (pending) {
          commit.disabled = true;
          for (const control of panel.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("button,select"))
            control.disabled = true;
          await pending;
        }
        panel.close();
      } catch (e) {
        for (const control of panel.querySelectorAll<HTMLButtonElement | HTMLSelectElement>("button,select"))
          control.disabled = false;
        error.textContent = (e as Error).message;
      }
    };
    function render() {
      const active=panel.querySelector<HTMLSelectElement>("select[data-mod]:focus")?.dataset.mod;
      const c=draft[index], base=world.environment.catalog.unitDef(c.id)!;
      const option=Array.from(select.options).find(o=>o.value===String(index))!;
      option.textContent=(index+1)+" · "+c.name+(c.mods?" · 已改装":"");
      get(".refit-title i").innerHTML=unitIcon(effectiveUnit(c),team==="A"?"own":"enemy",20);
      get(".refit-title b").textContent=c.name;
      get(".refit-title small").textContent=world.freeAir && c.wing ? "免费" : c.cost+" 点";
      const stats=[c.hp+" HP"];
      if(c.roster) stats.push(c.roster.length+" 人");
      if(c.seats) stats.push(c.seats+" 座");
      if(c.wing) stats.push("续航 "+c.wing.endurance+" 秒");
      else stats.push(c.speed[0]+" km/h");
      if(c.aps) stats.push("APS ×"+c.aps.count);
      if(c.designator) stats.push("激光指示");
      get(".refit-detail").textContent=stats.join("  ·  ")+(c.guns.length?"\n"+
        c.guns.map(g=>g.ammo+" ×"+g.quantity).join("  ·  "):"");
      error.textContent=c.unsupported?.length ? "暂未模拟的弹药 · "+c.unsupported.join("、") :
        c.wing&&!c.guns.length ? "此挂载仅模拟飞行" : "";
      fields.innerHTML=modFields(base,c.mods);
      if (active) fields.querySelector<HTMLSelectElement>(`select[data-mod="${active}"]`)?.focus();
      bindModFields(fields,base,c.mods,mods=>{
        const next=configuredCard(world.cards.get(c.id)!,mods);
        if (!next) {render();error.textContent="无法解析该配置，已保留原选择";return;}
        draft[index]=next;
        render();
      });
    }
    render();
    panel.showModal();
  }
  return {open, get active(){return panel.open;}};
}
