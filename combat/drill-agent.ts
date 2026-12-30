// Development controller. Observations follow the chosen team's sight, even
// when the human camera shows the whole board. Commands go through the HUD's
// dispatcher, including remote acknowledgements and cancellation on exit.
import { packCrit } from "../src/unit-status.ts";
import { DT, type Unit } from "./engine/engagement.ts";
import { observed } from "./perspective.ts";
import { requestId } from "./hosted/contract.ts";
import type { Sandbox } from "./live";
import type { RoomDrill } from "./room-match";
import type { Control, DrillOrder, Issue } from "./drill-orders";
import type { Observation } from "./room-player";
import type { ActionFrame, OrderFrame, Receipt, Side } from "./room-contract";

type Order = (DrillOrder | Omit<Extract<DrillOrder,{kind:"reinforce"}>,"team">) & { request?:string };
function currentOrder(u: Unit, visible: Map<string,Unit>): OrderFrame | undefined {
  const o = u.order;
  if (!o) return;
  const queued = u.queue?.length;
  if (o.focus) return {kind:"attack",target:visible.has(o.focus) ? o.focus : undefined,queued};
  const p = o.force?.point ?? o.strike?.end ?? o.path.at(-1);
  return {kind:o.kind === "attack" ? "attackMove" : "move",point:p && [...p],queued};
}

export function installDrillAgent(world: Sandbox, shared: RoomDrill, control: () => Control, issue: Issue,
    signal: AbortSignal, subscribe: (fn:()=>void)=>()=>void) {
  const match = shared.channel.state;
  if (!match || signal.aborted) return;
  const {id,map} = match;
  const {session:s,hf} = world;
  const receipts:Record<Side,Receipt[]> = {A:[],B:[]};
  const active = () => !signal.aborted && shared.current() && shared.channel.state?.id === id;
  function observe(): Observation | undefined {
    const side = control();
    if (!active() || side !== "A" && side !== "B") return;
    const visible = new Map(observed(s,side).units.map(u=>[u.id,u]));
    const units: Observation["units"] = [];
    for (const u of visible.values()) {
      const row: Observation["units"][number] = {
        id:u.id, team:u.team, unitId:u.card.id, name:u.card.name, mods:u.card.mods && {...u.card.mods},
        pos:[...u.pos], heading:u.heading, hp:u.hp, maxHp:u.card.hp,
        altitude:u.air?.height, roof:s.houses.current(u)?.standH,
      };
      if (u.team === side) {
        const d=u.parts?.levels;
        row.crit=d ? packCrit(d.火控,d.装填,d.观瞄,d.机动) : 0;
        row.stressPct=Math.min(100,Math.round(100*u.pressure/(u.card.maxStress || 1)));
        row.order=currentOrder(u,visible);
        if (u.card.seats) row.cargo=s.transport.passengers(u).length;
        if (u.card.freightCapacity) row.freight=u.freight;
      }
      units.push(row);
    }
    const {events,time} = s.sim;
    const recent: ActionFrame[] = [];
    for (let i=events.length-1;i>=0 && time-events[i].time<.35;i--) {
      const {who,to,loss,kind,point}=events[i];
      const src=visible.get(who), dst=to ? visible.get(to) : undefined;
      if (kind==="fire" && src) recent.push({kind,team:src.team,point:dst?[...dst.pos]:[...point],from:dst && [...point]});
      if (kind==="hit" && dst) recent.push({kind,team:dst.team,point:[...dst.pos],from:src && [...src.pos]});
      if (kind==="kill" && loss && (loss.team===side || loss.spotted))
        recent.push({kind,team:loss.team,point:[...loss.pos],from:src && [...src.pos]});
    }
    return {
      match:id, map, size:[hf.W,hf.H], side, tick:Math.round(time/DT), time, paused:!s.running,
      started:time>0 || s.running, units, events:recent.reverse(),
      incoming:[...s.reinforcements.pending.values()].filter(p=>p.team===side).length,
      receipts:receipts[side].map(r=>({...r})),
    };
  }
  const listeners = new Set<(frame: Observation)=>void>();
  function publish() {
    if (!listeners.size) return;
    const frame = observe();
    if (!frame) return;
    for (const fn of listeners) {
      try { fn(structuredClone(frame)); }
      catch (e) { console.error("推演观察回调异常",e); }
    }
  }
  const player = {
    observe,
    subscribe(fn:(frame:Observation)=>void) {
      if (!active()) return () => {};
      const frame=observe();
      if (frame) fn(frame);
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    async issue(order:Order) {
      const frame = observe();
      if (!frame) return {ok:false,reason:"请先选择操控蓝方或红方"};
      const {side}=frame;
      const request=order?.request;
      if (request!==undefined && !requestId(request)) return {ok:false,reason:"无效的请求编号"};
      let result: {ok:true;tick:number} | {ok:false;reason:string};
      try {
        if (!order || typeof order !== "object") throw Error("无效的推演指令");
        const cmd = structuredClone(order);
        if ("ids" in cmd && (!Array.isArray(cmd.ids) || cmd.ids.some(uid=>!frame.units.some(u=>u.id===uid && u.team===side))))
          throw Error("请选择己方单位");
        if ("target" in cmd && cmd.target && !frame.units.some(u=>u.id===cmd.target)) throw Error("目标已丢失");
        const action:DrillOrder = cmd.kind==="reinforce" ? {...cmd,team:"team" in cmd ? cmd.team : side} : cmd;
        await issue(action,signal);
        if (!active()) throw Error("推演已结束");
        result={ok:true,tick:Math.round(s.sim.time/DT)};
      } catch(e) { result={ok:false,reason:e instanceof Error ? e.message : "推演指令未执行"}; }
      if (request && active()) {
        receipts[side].push({request,ok:result.ok,...(!result.ok && {reason:result.reason})});
        if (receipts[side].length>8) receipts[side].shift();
      }
      publish();
      return result;
    },
  };
  const dev=(window as unknown as {sb:{player?:typeof player}}).sb;
  dev.player=player;
  const off=subscribe(publish);
  signal.addEventListener("abort",()=>{
    if (dev.player===player) delete dev.player;
    off();
    listeners.clear();
  },{once:true});
}
