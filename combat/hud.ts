import { orderIconSvg, statIconSvg, type StatIconKey } from "../src/game-icons";
import { FOREST } from "../src/heightfield";
import { unitIcon } from "../src/icons";
import { cardDetails, type CardDetails } from "./refit";
import type { UnitCatalog } from "../src/units";
import { enabled, type Unit } from "./engine/engagement.ts";
import type { Issue } from "./drill-orders.ts";
import { faults } from "./engine/drill-damage.ts";
import type { UI } from "./input";
import type { Session } from "./session";
import { spotted } from "./perspective.ts";
import { matches, available } from "./strike.ts";
import { commandTiles, payloads, shells } from "./controls.ts";

const esc=(text:string)=>text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const percent = (v:number,max:number)=>Math.min(100,Math.max(0,Math.round(v*100/(max||1))));
const track = (n:number,stress=false)=>{
  const color=stress ? n>=80?"#ff3b30":n>=50?"#ffad2e":"#77b7e5" : n>60?"#7ee5a5":n>30?"#f4d42a":"#ff5a47";
  return `<div class="ud-track"><div class="ud-fill" style="width:${n}%;background:${color}"></div></div>`;
};
const icon=(u:Unit, details:CardDetails)=>unitIcon(details.effectiveUnit(u.card),u.team==="A"?"own":"enemy",16);
function label(u:Unit,s:Session) {
  const exit=s.houses.exitProgress(u), order=u.order;
  if(exit!==undefined) return "出楼 "+Math.round(exit*100)+"%";
  if(s.sim.infantry.contested(u)) return "楼内争夺";
  if(u.routing) return "寻路中";
  if(order?.embark) return "登车中";
  if(order?.approach) return "前往阵地";
  if(order?.strike) {
    const r=order.strike;
    if(r.mode==="precision") return r.aiming && r.aiming>s.sim.time ?
      "瞄准 "+(r.aiming-s.sim.time).toFixed(1)+"s" : r.egress ? "重新进场" : "精确打击 ×"+r.remaining;
    if(r.mode==="strafe") return r.progress!==undefined ? "扫射中" : "进入扫射航线";
    return (r.low?"低空":"高空")+"投弹 ×"+r.remaining;
  }
  if(order?.force?.mission) {
    const site=order.force, aim=site.pending?.[0];
    const g=aim && u.card.guns[aim.gun];
    const rounds=g?.artillery?.[site.mission!.duration];
    if(aim && aim.ready>s.sim.time) return "瞄准 "+Math.ceil(aim.ready-s.sim.time)+"s";
    return "炮击"+(rounds ? " "+(aim?.fired??0)+"/"+rounds : "");
  }
  if(order?.force) return "强制射击";
  if(u.designation) return "激光照射";
  if(order?.onArrival==="withdraw") return u.air ? "返航中" : "回撤中";
  if(u.lock) return u.lock.ready>s.sim.time ? "瞄准中":"交火中";
  if(u.flight) {
    if(u.waiting==="目标在射界外") return u.waiting;
    if(!u.weaponsOff && !u.card.optics && !u.flight.target &&
       u.card.guns.some((g,i)=>g.strafe && enabled(u,g) && u.ammo[i]) &&
       !s.sim.units.some(v=>v.hp && !v.carrierId && !v.air && v.team!==u.team && spotted(s,v))) return "对地需友军视野";
    return u.flight.target?"截击中":order?"飞行中":"盘旋中";
  }
  if(s.houses.destination(u)) return "前往驻楼";
  if(s.houses.current(u)) return "驻楼";
  if(order?.onArrival==="unloadAll") return "前往卸载";
  if(order) return {move:"移动中",attack:"攻击移动",fast:"快速移动",reverse:"倒车"}[order.kind];
  return u.waiting || "待命";
}
function chip(text:string, color:string, key?:StatIconKey) {
  return `<span class="ud-chip ${color}">${key?statIconSvg(key,11):""}${esc(text)}</span>`;
}
function card(u:Unit,s:Session,details:CardDetails) {
  const { canModify, modTitle } = details;
  const {card:c}=u, b=s.houses.current(u), now=s.sim.time;
  const hp=percent(u.hp,c.hp), stress=percent(u.pressure,c.maxStress);
  const cqc=s.sim.infantry.contested(u);
  const top=now-u.lastHit<2 && s.sim.events.some(e=>e.to===u.id&&e.time===u.lastHit&&e.face===3);
  const chips:string[]=[];
  if(!b&&!u.air&&s.houses.terrain.cover(...u.pos)===FOREST) chips.push(chip("林中隐蔽","ok","stealth"));
  if(b) chips.push(chip("驻楼 "+s.houses.count(s.sim.units,b,u.team)+"/"+b.cap,"info","house"));
  if(cqc) chips.push(chip("近战交火","danger","cqc"));
  if(top && !u.flight) chips.push(chip("顶甲受击","danger","topAttack"));
  if(u.air) chips.push(chip((u.air.mode==="high"?"高飞":"低飞")+" "+Math.round(u.air.height)+" m","info"));
  if(u.flight) {
    chips.push(chip((u.flight.boost?"加力 ":"")+Math.round(u.flight.speed*3.6)+" km/h","info"));
    if (!c.guns.length) chips.push(chip("仅飞行","warn"));
    chips.push(s.sim.freeAir ? chip("自由空战","ok") :
      chip("油量 "+Math.ceil(u.flight.fuel*100)+"%",u.flight.fuel<.2?"danger":"info"));
  }
  if(s.logistics.active.has(u.id)) chips.push(chip("补给中","ok","cargoSup"));
  if(u.designation && label(u,s)!=="激光照射") chips.push(chip("激光指示","ok","laser"));
  if(c.seats) chips.push(chip("载员 "+s.transport.space(u).used+"/"+c.seats,"info","cargoInf"));
  if(c.support) chips.push(chip("补给 "+Math.ceil(u.supply)+"/"+c.support.points,u.supply?"ok":"danger","cargoSup"));
  if(c.freightCapacity) chips.push(chip("载货 "+Math.floor(u.freight),"info","cargoSup"));
  if(u.aps) chips.push(chip("APS "+u.aps.count+(u.aps.ready>now?" · "+Math.ceil(u.aps.ready-now)+"s":""),u.aps.count?"info":"danger","aps"));
  if(u.radar) chips.push(chip("雷达开启","ok","radar"));
  else if(u.radarReady>now) chips.push(chip((u.radarPending?"雷达启动 ":"雷达冷却 ")+(u.radarReady-now).toFixed(1)+"s","info","radar"));
  if(u.sprintEnd>now) chips.push(chip("疾跑 "+Math.ceil(u.sprintEnd-now)+"s","ok"));
  if(u.weaponsOff) chips.push(chip("停火","danger"));
  else if(u.returnFire) chips.push(chip("仅还击","warn"));
  for(const f of faults(u)) chips.push(chip(f,f.endsWith("重伤")?"danger":"warn"));
  const riders=s.transport.passengers(u);
  const names=riders.map(v=>esc(v.card.name)).join(" · ");
  const editable=s.canRefit(u)&&canModify(c);
  const summary=modTitle(c);
  if(c.unsupported?.length) chips.push(`<span class="ud-chip warn" title="${esc(c.unsupported.join("、"))}">${c.guns.length?"部分弹药未模拟":"武器未模拟"}</span>`);
  const cargo = editable || summary || s.canOutfit(u) || riders.length ?
    `<div class="ud-cargo"><span title="${esc(summary)} ${names}">${esc(summary)||names||(s.canOutfit(u)?"开局载荷":"默认配置")}</span>${editable?'<button data-refit>改装</button>':""}${s.canOutfit(u)?'<button data-outfit>配载</button>':""}</div>` : "";
  const body=u.flight ?
    `<div class="ud-armor-row">${[
      ["航向",((Math.round(u.heading*180/Math.PI)%360+360)%360)+"°"],
      ["干扰",Math.round((1-(c.defense?.ecm??1))*100)+"%"],
      ["诱饵",u.cm?.count??"—"],
      ["来袭",s.sim.shots.filter(a=>a.missile && !a.missile.lost && a.to===u.id).length],
    ].map(([k,v])=>`<div class="ud-armor-item"><small>${k}</small><strong>${v}</strong></div>`).join("")}</div>` :
    u.squad ?
    `<div class="ud-squad-pips">${c.roster!.map((_,i)=>`<span class="ud-pip${i>=u.squad!.people.length?" lost":""}">${statIconSvg("man",10)}</span>`).join("")}</div><b>${u.squad.people.length}/${c.roster!.length} 人</b>` :
    `<div class="ud-armor-row" title="动能 / 破甲防护">${c.armor.map((face,i)=>`<div class="ud-armor-item${i===3&&top?" top-hit":""}"><small>${i===3?statIconSvg("topAttack",9):""}${"前侧后顶"[i]}</small><strong>${face.join("/")}</strong></div>`).join("")}</div>`;
  const guns=c.guns.map((g,i)=>{
    const empty=!u.ammo[i], off=u.weaponsOff||!enabled(u,g), cycle=u.cycles.get(g.weaponId);
    const cd=Math.ceil((cycle?.reloaded??0)-now);
    const tag=cd>0 && !off && !empty ? cd+"s" : g.payload ? ({bomb:"高空",drag:"低空",guided:"制导",cruise:"巡航"}[g.payload.kind]) : g.fire?"燃烧":g.cqc?"CQC":g.laser?"制导":g.artillery?.screen?"烟幕":"";
    const name=esc(g.artillery || g.guidance ? g.ammo : g.name);
    return `<button type="button" class="ud-wpn${empty?" empty":""}${off?" off":""}" data-weapon="${g.weaponId}"
      title="${esc(g.name)} · ${esc(g.ammo)} · 点击开关整门武器" aria-pressed="${!off}">
      <span class="ud-wpn-left"><i class="ud-wpn-dot"></i><span class="ud-wpn-name">${name}</span>${tag?`<span class="ud-wpn-tag ${g.fire?"fire":g.cqc?"cqc":""}">${tag}</span>`:""}</span>
      <span class="ud-wpn-ammo">${s.sim.freeAir && u.flight ? "∞" : u.ammo[i]+"/"+g.quantity}</span><span class="ud-wpn-bar"><i style="width:${percent(u.ammo[i],g.quantity)}%"></i></span></button>`;
  }).join("");
  return `<div class="ud-head"><div class="ud-sil">${icon(u,details)}</div><div class="ud-title-wrap">
    <div class="ud-title-row"><span class="ud-name" title="${esc(c.name)}">${esc(c.name)}</span><span class="ud-state-pill${cqc?" cqc":""}">${esc(label(u,s))}</span></div>
    <div class="ud-chips">${chips.join("")}</div></div></div>
    <div class="ud-vitals"><div><div class="ud-meter-hd">生命<b>${+u.hp.toFixed(1)} / ${c.hp}</b></div>${track(hp)}</div>
    <div><div class="ud-meter-hd">压力<b>${stress}%</b></div>${track(stress,true)}</div></div>
    <div class="ud-spec-strip">${body}</div>${cargo}${guns?`<div class="ud-weapons">${guns}</div>`:""}`;
}

function multi(units:Unit[],s:Session,details:CardDetails) {
  const inf=units.filter(u=>u.squad).length,helis=units.filter(u=>u.card.rotor).length, planes=units.filter(u=>u.flight).length;
  return `<div class="ud-head"><div class="ud-title-wrap">
    <div class="ud-title-row"><span class="ud-name">已选 ${units.length} 个单位</span><span class="ud-state-pill">Tab 循环子选</span></div>
    <div class="ud-chips">${[units.length-inf-helis-planes,inf,helis,planes].map((n,i)=>n?chip(["载具","步兵","直升机","固定翼"][i]+" ×"+n,i===1?"ok":"info"):"").join("")}</div></div></div>
    <div class="ud-multi-grid">${units.map((u,i)=>`<button class="ud-mini-card" data-index="${i}" title="${esc(u.card.name)} · ${esc(label(u,s))} · Shift 点击移出">
    <span class="ud-mini-top"><i>${icon(u,details)}</i><b>${esc(u.card.name)}</b></span>
    ${track(percent(u.hp,u.card.hp))}${track(percent(u.pressure,u.card.maxStress),true)}</button>`).join("")}</div>`;
}

function panel(id:string) {
  const el=document.createElement("section");
  el.id=id;
  el.className="instrument shell-rim";
  el.hidden=true;
  document.body.append(el);
  return el;
}
// Do not replace hovered controls on every animation frame.
function write(el:HTMLElement) {
  let prev="";
  return (html:string)=>{
    if(prev===html) return;
    prev=html;
    const scroller=el.querySelector(".ud-weapons,.ud-multi-grid");
    const y=scroller?.scrollTop;
    el.innerHTML=html;
    if(y) el.querySelector(".ud-weapons,.ud-multi-grid")?.scrollTo(0,y);
  };
}
export function instruments(s:Session,ui:UI,signal:AbortSignal,action:(key:string,shift:boolean)=>void,
  choose:(units:Unit[])=>void,update:()=>void,catalog:UnitCatalog,issue:Issue,notify:(message:string)=>void) {
  const details = cardDetails(catalog);
  const dock=panel("baUnitDock"), deck=panel("baCmdDeck");
  deck.innerHTML='<div class="cmd-float-tip"></div><div class="cmd-grid"></div><div class="barrage"></div>';
  const grid=deck.querySelector<HTMLElement>(".cmd-grid")!, tip=deck.querySelector<HTMLElement>(".cmd-float-tip")!;
  const barrage=deck.querySelector<HTMLElement>(".barrage")!;
  const cardHtml=write(dock), optionsHtml=write(barrage);
  signal.addEventListener("abort",()=>{ dock.remove(); deck.remove(); });
  dock.onclick=e=>{
    const button=(e.target as Element).closest("button");
    if(!button) return;
    if (button.hasAttribute("data-refit")) return action("refit",false);
    if (button.hasAttribute("data-outfit")) return action("outfit",false);
    if (button.dataset.index) {
      const u=ui.units[Number(button.dataset.index)];
      if(u) choose(e.shiftKey ? ui.units.filter(v=>v!==u) : [u]);
    }
    const u=ui.units[0], id=Number(button.dataset.weapon);
    if(u && button.hasAttribute("data-weapon")) {
      void issue({kind:"weapon", ids:[u.id], weaponId:id, enabled:!!u.disabled?.includes(id)}).then(()=>{
        if(signal.aborted) return;
        if(ui.mode==="mission" && !payloads(ui.units).length) action("Escape",false);
        update();
      }).catch(error=>{ if(!signal.aborted) notify(error.message); });
    }
  };
  let tiles:ReturnType<typeof commandTiles>=[];
  let hover="";
  function hint() {
    const item=tiles.find(t=>t.key===hover)??tiles.find(t=>t.active&&["Q","F","R","G","L","U","T","Y","O","P"].includes(t.key));
    const text=item?`<b>${item.label} (${item.key})</b>${item.help}`:"";
    if(tip.innerHTML!==text) tip.innerHTML=text;
    tip.classList.toggle("show",!!text);
  }
  grid.onpointerover=e=>{ hover=(e.target as Element).closest("button")?.dataset.code??""; hint(); };
  grid.onpointerleave=()=>{ hover=""; hint(); };
  grid.onclick=e=>{
    const code=(e.target as Element).closest("button")?.dataset.code;
    if(code) action("Key"+code,e.shiftKey);
  };
  barrage.onclick=e=>{
    const button=(e.target as Element).closest("button");
    if(!button) return;
    if(button.dataset.round!==undefined) {
      ui.strikeAmmo=Number(button.dataset.round)||undefined;
      ui.strikeCount=1;
      update();
      return;
    }
    const {ammo,pattern,duration}=button.dataset,m=ui.mission;
    if (ammo) m.ammo=ammo as typeof m.ammo;
    if (pattern) { m.pattern=pattern as typeof m.pattern; m.start=undefined; }
    if (duration) m.duration=duration as typeof m.duration;
    update();
  };
  return (library:boolean)=>{
    dock.hidden=!ui.units.length||library;
    deck.hidden=!ui.units.length||library;
    if(deck.hidden) return;
    if(!dock.matches(":active")) cardHtml(ui.units.length===1 ? card(ui.units[0],s,details):multi(ui.units,s,details));
    tiles=commandTiles(s,ui);
    while(grid.children.length>tiles.length) grid.lastElementChild!.remove();
    tiles.forEach((t,i)=>{
      let b=grid.children[i] as HTMLButtonElement;
      if(!b) { b=document.createElement("button"); grid.append(b); }
      const cd=percent(t.remaining??0,t.maximum??1)+"%";
      if(b.style.getPropertyValue("--cd")!==cd) b.style.setProperty("--cd",cd);
      const signature=[t.icon,t.label,t.key,t.count,t.cooldown,t.active,t.danger,t.disabled].join("/");
      if(b.dataset.sig===signature)return;
      b.dataset.sig=signature;
      b.dataset.code=t.key;
      b.dataset.key="Key"+t.key;
      b.setAttribute("aria-label",t.label+" ("+t.key+")");
      b.setAttribute("aria-pressed",String(!!(t.active||t.danger)));
      b.className="cmd-tile"+(t.active?" on":"")+(t.danger?" danger-on":"")+(t.cooldown?" cool":"");
      b.disabled=!!t.disabled;
      b.innerHTML=`<kbd>${t.key}</kbd>${orderIconSvg(t.icon,18)}${t.count!==undefined?`<span class="cmd-qty${t.count?"":" zero"}">${t.count}</span>`:""}${t.cooldown?`<span class="cmd-cd">${t.cooldown}s</span>`:""}`;
    });
    hint();
    if(ui.mode==="precision" || ui.mode==="bomb") {
      const mode=ui.mode;
      const rounds=new Map<number,string>();
      for(const u of ui.units) for(const g of u.card.guns)
        if(matches(g,mode) && available(u,mode,g.ammoId)) rounds.set(g.ammoId,g.ammo);
      if(ui.strikeAmmo && !rounds.has(ui.strikeAmmo)) {
        ui.strikeAmmo=undefined;
        ui.strikeCount=1;
      }
      barrage.hidden=rounds.size<2 && mode==="bomb";
      const choices=rounds.size<2 ? "" : `<div class="strike-rounds">${[[0,"默认"] as const,...rounds].map(([id,name])=>
        `<button data-round="${id}" aria-pressed="${(ui.strikeAmmo??0)===id}">${esc(name)}</button>`).join("")}</div>`;
      optionsHtml(choices+(mode==="precision" ? `<small>每机 ${ui.strikeCount??1} 枚 · 再按 P 增加</small>` : ""));
      return;
    }
    barrage.hidden=ui.mode!=="mission";
    if(!barrage.hidden) {
      const m=ui.mission;
      const available=payloads(ui.units);
      const group=(key:"ammo"|"pattern"|"duration",items:Record<string,string>)=>
        `<div>${Object.entries(items).map(([v,name])=>`<button data-${key}="${v}" aria-pressed="${m[key]===v}" ${key==="ammo"&&!available.includes(v as typeof m.ammo)?"disabled":""}>${name}</button>`).join("")}</div>`;
      optionsHtml(group("ammo",shells)+group("pattern",{point:"定点",line:"线状",creeping:"徐进"})+
        group("duration",{short:"短",normal:"中",long:"长"})+`<small>${m.pattern==="point"?"点选落点，拖动扩大散布":m.start?"选择终点":"依次选择起点和终点"}</small>`);
    }
  };
}
