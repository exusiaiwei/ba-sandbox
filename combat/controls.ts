import type { OrderIconKey } from "../src/game-icons";
import type { Unit } from "./engine/engagement";
import type { Session } from "./session";
import type { UI } from "./input";
import { available, matches, type StrikeMode } from "./strike.ts";
import type { Battery } from "./artillery";

type Tile = {
  key:string; icon:OrderIconKey; label:string; help:string; active?:boolean; danger?:boolean;
  disabled?:boolean; count?:number; cooldown?:number; remaining?:number; maximum?:number;
};
export const returnToBase = {
  key:"B", icon:"backToBase", label:"返回基地", help:"按单位类型返回最近的己方入口，抵达后撤离",
} as const;
export const shells = { he:"榴弹", guided:"制导", smoke:"烟幕" };
// A shared key must only activate the ability currently shown on its tile.
export function acceptsAbility(u:Unit, icon:OrderIconKey) {
  switch(icon) {
    case "smoke": return !u.air && !!u.card.smoke;
    case "flares": return !!u.air && !!u.cm;
    case "afterburner": return !!u.card.wing?.afterburner;
    case "sprint": return !!u.card.sprint;
    case "radar": case "radarOff": return !!u.card.radar;
    case "altDown": return u.air?.mode==="high";
    case "altUp": return u.air?.mode==="low";
    default: return false;
  }
}
export function payloads(units:Unit[]) {
  const available = new Set<Battery["ammo"]>();
  for (const u of units) for (const [i,g] of u.card.guns.entries()) {
    if(g.artillery && !u.weaponsOff && u.ammo[i] && !u.disabled?.includes(g.weaponId)) available.add(g.artillery.ammo);
  }
  return [...available];
}

export function commandTiles(s:Session, selection:UI):Tile[] {
  const { units,mode,pinned }=selection;
  if (!units.length) return [];
  const off=units.every(u=>u.weaponsOff), hold=units.every(u=>u.returnFire);
  const planes=units.filter(u=>u.flight);
  const squadron=planes.length===units.length;
  const reverse=units.some(u=>!u.air&&!u.squad);
  const base={...returnToBase,active:units.every(u=>u.order?.onArrival==="withdraw")};
  const direct=units.some(u=>!u.flight && !u.weaponsOff && u.card.guns.some((g,i)=>u.ammo[i] && !u.disabled?.includes(g.weaponId) && !g.guidance && !g.artillery && ((g.targets??0)&1)));
  const tiles:Tile[]=[
    {key:"Q",icon:"attack",label:"攻击移动",help:"点地沿途接敌，点敌集火",active:mode==="attack"},
    {key:"F",icon:"fast",label:squadron?"直飞":"快速移动",help:squadron?"飞越指定点":"优先沿公路行进",active:mode==="fast"},
    reverse ? {key:"R",icon:"reverse",label:"倒车",help:"保持正面朝向后退",active:mode==="reverse"} : base,
    {key:"E",icon:"stop",label:squadron?"盘旋":"停止",help:"取消指令和排队任务"},
    {key:"G",icon:"forceFire",label:"强制射击",help:"对地面或建筑直射一轮",active:mode==="fire",disabled:!direct},
    {key:"H",icon:hold?"holdFireOn":"holdFire",label:"仅还击",help:"受到攻击才开火",active:hold},
    {key:"K",icon:off?"weaponsOff":"weaponsOn",label:off?"恢复武器":"关闭武器",help:"切换所选单位的总开关",danger:off},
    {key:"I",icon:"sight",label:"通视视野",help:"按住 Alt 查看鼠标位置",active:pinned},
  ];
  const actions: [StrikeMode,string,OrderIconKey,string,string][]=[
    ["strafe","I","strafingRun","扫射","点地或拖画航线，机炮与火箭可盲扫"],
    ["bomb","O","bombingRun","轰炸","点选中心或拖画投弹线，自动调整高度"],
    ["precision","P","precisionStrike","精确打击","点选落点，连按 P 增加数量，Shift 排队"],
  ];
  for (const [action,key,icon,label,help] of actions) {
    if(!planes.some(u=>u.card.guns.some(g=>matches(g,action)))) continue;
    const count=Math.max(...planes.map(u=>available(u,action)));
    const tile:Tile={key,icon,label,help,active:mode===action,disabled:!count,
      count:action==="precision" && mode===action ? selection.strikeCount??1 : undefined};
    // Keep the command deck compact. Alt remains available for sight.
    const slot=tiles.findIndex(t=>key==="I" ? t.icon==="sight" : squadron && t.icon==="forceFire");
    if(slot>=0) tiles[slot]=tile;
    else tiles.push(tile);
  }
  const abilities:Tile[]=[];
  const now=s.sim.time;
  function timed(tile:Tile,users:Unit[],ready:(u:Unit)=>number,max:(u:Unit)=>number,stock?:(u:Unit)=>number) {
    const n=stock ? users.reduce((sum,u)=>sum+stock(u),0) : undefined;
    const available=users.filter(u=>!stock||stock(u)>0).sort((a,b)=>ready(a)-ready(b))[0];
    const remaining = available && ready(available)>now+1e-8 ? ready(available)-now : 0;
    return {...tile,count:n,disabled:!available||remaining>0,remaining,cooldown:Math.ceil(remaining-1e-8),maximum:available&&max(available)};
  }
  const sprinters=units.filter(u=>u.card.sprint);
  const radars=units.filter(u=>u.card.radar);
  if(radars.length) {
    const on=radars.every(u=>u.radar);
    const targets=on ? radars : radars.filter(u=>!u.radar);
    const label=on ? "关闭雷达" : targets.every(u=>u.radarPending) ? "雷达开机中" :
      targets.every(u=>u.radarReady>now+1e-8) ? "雷达冷却中" : "开启雷达";
    abilities.push(timed({key:"Z",label,icon:on?"radar":"radarOff",help:"开机读条完成后生效，关机后进入冷却",active:on},targets,u=>u.radarReady,u=>u.card.radar!.delay));
  } else if (squadron) {
    const engines=planes.filter(u=>u.card.wing?.afterburner);
    abilities.push({key:"Z",icon:"afterburner",label:"加力",help:s.sim.freeAir?"提高飞行速度":"提高速度，增加耗油",disabled:!engines.length,
      active:!!engines.length && engines.every(u=>u.flight!.boost)});
  } else abilities.push(timed({key:"Z",label:"疾跑",icon:"sprint",help:"步兵加速移动",active:sprinters.some(u=>u.sprintEnd>now)},sprinters,u=>u.sprintReady,u=>u.card.sprint!.cooldown));
  const helis=units.filter(u=>u.air);
  if(helis.some(u=>u.cm) || (helis.length && !units.some(u=>u.card.smoke))) abilities.push(timed({key:"X",label:"热诱弹",icon:"flares",help:"投放红外干扰弹"},helis.filter(u=>u.cm),u=>u.cm!.ready,u=>u.card.defense!.cooldown,u=>u.cm!.count));
  else abilities.push(timed({key:"X",label:"防御烟幕",icon:"smoke",help:"原地放烟遮断视线"},units.filter(u=>u.card.smoke),u=>u.smokeReady,u=>u.card.smoke!.cooldown,u=>u.smokeLeft));
  const laser=units.some(u=>u.card.designator);
  const transport=units.some(u=>u.squad||u.card.seats||u.card.freightCapacity);
  const hasArtillery=units.some(u=>u.card.guns.some(g=>g.artillery));
  if (laser) abilities.push({key:"L",icon:"laser",label:"激光指示",help:"点敌军或地面照射，再按停止",active:mode==="laser"||units.some(u=>u.designation)});
  if (hasArtillery) abilities.push({key:"T",icon:"fireMission",label:"火力任务",help:"选择弹种与弹幕，再点地开火",active:mode==="mission",disabled:!payloads(units).length});
  if(transport || (!hasArtillery&&!laser&&!helis.length)) abilities.push({
    key:laser?"Y":"L",icon:"load",label:"登车装载",help:"点击友军步兵、载具或附近补给堆",active:mode==="load",disabled:!transport});
  const adjustable=helis.filter(u=>!u.flight||u.card.wing?.altitude);
  if(adjustable.length){
    const high=adjustable.every(u=>u.air!.mode==="high");
    abilities.push({key:"V",icon:high?"altDown":"altUp",label:high?"降低高度":"升高",help:"切换飞行高度"});
  }
  if(transport || !squadron && abilities.length<4) abilities.push({key:"U",icon:"unload",label:"卸载",help:"点击地点或楼房，再按一次原地卸载",active:mode==="unload",disabled:!units.some(s.canUnload)});
  if (reverse) abilities.push(base);
  if (abilities.length>4) {
    // Remove only a permanent placeholder, never a cooldown or an empty carrier's U.
    const spare=abilities.findIndex(t=>
      (t.icon==="unload" && !transport) || (t.icon==="sprint" && !sprinters.length));
    if (spare>=0) abilities.splice(spare,1);
  }
  return [...tiles,...abilities];
}
