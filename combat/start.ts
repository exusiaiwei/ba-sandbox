import type { localBoard } from "../src/main";
import { hasPopover } from "../src/shell-ui";
import { connectDrill, type RoomDrill } from "./room-match";
import { canControl, executeDrillOrder, purchaseSpec, MAX_BATCH, type Issue, type Control } from "./drill-orders";
import { installDrillAgent } from "./drill-agent";
import type { Purchase } from "./reinforcements";
import type { Point } from "../src/route";
import { orderIconSvg } from "../src/game-icons";
import { type Team } from "./engine/engagement.ts";
import { available } from "./strike.ts";
import { modes } from "./commands.ts";
import { bindOrders, type UI } from "./input.ts";
import { commandTiles, payloads, returnToBase } from "./controls.ts";
import { instruments } from "./hud.ts";
import { refitEditor } from "./refit";
import { reserveQueue } from "./reserve";
import { loadoutPanel } from "./loadout";
import { playbar } from "./playbar";
import { localClock } from "./live";
import { createLayer, type Preview } from "./layer";
import { configuredCard } from "./session.ts";
import "./style.css";

type Board = NonNullable<typeof localBoard>;
function runtime(board: Board) {
  const combat=localClock(board);
  board.view.onFrame(()=>draw?.());
  if (import.meta.env.DEV) Object.assign((window as unknown as {sb:object}).sb, {combat});
  return combat;
}
let clock: ReturnType<typeof runtime> | undefined;
const message=document.createElement("div");
message.id="battle-message";
message.setAttribute("role","status");
document.body.append(message);
let timer=0;
function notify(text:string) {
  clearTimeout(timer);
  message.textContent=text;
  timer=window.setTimeout(()=>message.replaceChildren(),3400);
}
let draw:(()=>void)|undefined;

export async function enter(board: Board, shared?: RoomDrill) {
  const view=board.view, combat=clock ??= runtime(board);
  const controller=new AbortController(), {signal}=controller;
  const capture={capture:true,signal};
  let preview:Preview|undefined, layer:ReturnType<typeof createLayer>|undefined;
  const follower = !!shared && !shared.isHost;
  const owned = !combat.current || !!shared;
  if (shared && combat.current) combat.close();
  function depart() {
    if (!shared) return exit();
    if (!shared.current()) return exit();
    if (shared.isHost) void shared.channel.leave().catch(e=>notify(e.message));
    else shared.room.leave();
  }
  shared?.onExit(()=>{ if (!shared.current()) exit(); });
  function exit() { leave(false); }
  function leave(detached:boolean) {
    if(signal.aborted) return;
    shared?.onExit();
    controller.abort();
    draw=undefined;
    if(!detached) {
      if(owned) combat.close(); else combat.pause();
    }
    layer?.close();
    message.replaceChildren();
    document.body.classList.remove("combat-open","hosted-open");
    preview?.close();
  }
  function block(e:Event) { e.preventDefault(); e.stopImmediatePropagation(); }
  try {
    const host=preview=board.beginPreview(exit,!!shared);
    if (shared) document.body.classList.add("hosted-open");
    document.body.classList.add("combat-open");
    // T 和 F 在战斗中用于下达命令，规划快捷键留待返回部署后再显示。
    for(const button of document.querySelectorAll<HTMLButtonElement>("#viewSeg [data-v], #fitBtn")) {
      const title=button.title;
      button.title=title.split("（")[0];
      signal.addEventListener("abort",()=>{ button.title=title; });
    }
    const toolbar=playbar(signal,depart,combat,notify,shared);
    message.replaceChildren();
    for (const event of ["drop","dragover","dragenter"]) window.addEventListener(event,block,capture);
    function loading(e:KeyboardEvent) {
      if(e.key==="Escape" && hasPopover()) return;
      block(e);
      if(!shared && e.code==="Escape") exit();
    }
    window.addEventListener("keydown",loading,capture);
    signal.addEventListener("abort",combat.onClose(()=>leave(true)));
    const world=await combat.open({}, {
      deployment:follower ? [] : host.marks, report:notify, signal, roomCurrent:shared?.current,
    });
    if(signal.aborted) return;
    window.removeEventListener("keydown",loading,true);
    const {session:s}=world;
    const models=layer=createLayer(view,host,s,world.environment.catalog,follower);
    const selected=s.field.filter(u=>host.selected.includes(u.id));
    const ui:UI={perspective:"all",units:selected,mission:{ammo:"he",duration:"short",pattern:"point"}};
    let bridge: ReturnType<typeof connectDrill> | undefined;
    const control = (): Control => shared ? bridge?.control() ?? "watch" : ui.perspective;
    const issue: Issue = (order,job) => bridge ? bridge.issue(order,job) :
      executeDrillOrder(world,order,order.kind==="freeAir"?"all":control(),job??signal,notify);
    const input=bindOrders({selection:ui,view,board:host,models,world,update,notify,signal,issue,control,follower});
    const render=instruments(s,ui,signal,dispatch,input.choose,update,world.environment.catalog,issue,notify);
    const side=document.createElement("div");
    side.id="reserve-team";
    side.innerHTML='<button data-team="A">蓝方</button><button data-team="B">红方</button>';
    const free=document.createElement("button");
    free.textContent="自由空战";
    free.title="固定翼免费出动，无排队和数量限制，燃油和武器弹药无限";
    free.className="free-air";
    free.onclick=()=>void issue({kind:"freeAir",enabled:!s.sim.freeAir})
      .then(()=>{ queue.render(); update(); }).catch(e=>notify(e.message));
    side.append(free);
    const reserveActions=document.createElement("div");
    reserveActions.id="reserve-actions";
    reserveActions.innerHTML=`<span></span><button data-order="refill" title="在己方入口停稳后装满补给">${orderIconSvg("resupply",13)} 装满</button>
      <button data-order="retreat" title="${returnToBase.help}">${orderIconSvg(returnToBase.icon,13)} ${returnToBase.label}</button>`;
    const budget=reserveActions.querySelector("span")!;
    const retreat=reserveActions.querySelector<HTMLButtonElement>('[data-order="retreat"]')!;
    const refill=reserveActions.querySelector<HTMLButtonElement>('[data-order="refill"]')!;
    document.getElementById("unitSearch")!.before(side,reserveActions);
    signal.addEventListener("abort",()=>reserveActions.remove());
    signal.addEventListener("abort",()=>side.remove());
    let library=false, team:Team="A";
    const shop = { cards: world.cards, environment: world.environment, get freeAir() { return s.sim.freeAir; },
      maxBatch:MAX_BATCH,
      reinforceBatchAt:(team:Team,point:Point,orders:Purchase[],job:AbortSignal)=>
        issue({ kind:"reinforce",team,point,purchases:orders.map(purchaseSpec) },job) };
    const editor=refitEditor(shop,signal);
    const cargo=loadoutPanel(world,signal,editor,async (order,existing)=>{
      try {
        await issue({kind:"outfit",ids:[existing.id],...purchaseSpec(order)});
        picker(false);
        update();
      } catch(error) { notify((error as Error).message); }
    },()=>{ picker(false); update(); });
    const queue=reserveQueue(shop,ui,signal,editor,()=>picker(false),update,notify);
    const bar=toolbar.bind(world,view,ui,()=>{
      picker(false);
      input.reset();
      message.replaceChildren();
    },dispatch);
    function picker(open:boolean,sideTeam:Team=team) {
      if (!library && !open) return;
      cargo.close();
      queue.clear();
      const role = control();
      library=open; team=role==="A" || role==="B" ? role : sideTeam;
      for(const b of side.querySelectorAll<HTMLButtonElement>("button[data-team]")) {
        b.setAttribute("aria-pressed",String(b.dataset.team===team));
        b.disabled=role!=="all" && b.dataset.team!==team;
      }
      host.library(!open?null:{
        allowed:id=>world.cards.has(id), enemy:team==="B",
        choose(id) {
          const card=id && world.cards.get(id);
          if (!card) { picker(false); update(); return; }
          queue.add(card);
        },
      });
      if(open) queue.open(team);
    }
    side.onclick=e=>{
      const key=(e.target as Element).closest("button")?.dataset.team;
      if(control()==="all" && (key==="A"||key==="B") && key!==team) { picker(true,key); update(); }
    };
    refill.onclick=()=>void issue({kind:"refill",ids:ui.units.map(u=>u.id)})
      .then(update).catch(e=>notify(e.message));
    retreat.onclick=e=>{
      picker(false);
      dispatch("KeyB",e.shiftKey);
    };
    const observers = new Set<()=>void>();
    let priorRole: Control | undefined;
    let lastSim=s.sim;
    let lastEvent:typeof s.sim.events[number]|undefined;
    function update() {
      if(signal.aborted)return;
      if(s.sim.finished)return depart();
      const role=control();
      if (shared && priorRole!==undefined && priorRole!==role) {
        picker(false);
        input.reset();
        ui.units=[];
      }
      priorRole=role;
      if(lastSim!==s.sim) {
        lastSim=s.sim;
        picker(false);
        input.reset();
        ui.units=ui.units.map(u=>s.sim.units.find(v=>v.id===u.id)!).filter(Boolean);
        lastEvent=s.sim.events.at(-1);
      }
      const {sim}=s;
      if(ui.units.length) {
        const ids=new Set(ui.units.map(u=>u.carrierId??u.id));
        ui.units=s.field.filter(u=>ids.has(u.id) && canControl(role,u));
        if(!ui.units.length && ui.mode!=="reinforce") input.disarm();
      }
      input.track();
      models.sync(ui.perspective,role);
      input.camera();
      bar.render(library,role,bridge?.remote);
      for(const listener of observers) listener();
      if (library) {
        free.disabled=!!shared && role!=="all";
        free.setAttribute("aria-pressed",String(s.sim.freeAir));
        const selected=ui.units.length>0 && ui.units[0].team===team;
        const {funds}=s.reinforcements.status(team);
        budget.textContent=Number.isFinite(funds)?Math.floor(funds)+" 点":selected?"场上已选 "+ui.units.length+" 个单位":"";
        retreat.hidden=!selected;
        refill.hidden=!selected || !ui.units.some(u=>u.card.freightCapacity);
        reserveActions.hidden=!selected && !budget.textContent;
      }
      render(library);
      const recent=sim.events.at(-1);
      if(recent && lastEvent!==recent) {
        const index=lastEvent?sim.events.lastIndexOf(lastEvent):-1;
        lastEvent=recent;
        for(const e of sim.events.slice(index+1)) {
          if(!ui.units.some(u=>u.id===e.who||u.id===e.designator||u.id===e.to)) continue;
          if(e.kind==="laser") notify(e.ammo+" 捕获激光点");
          if(e.kind==="airIntercept") notify("防空拦截 · "+e.ammo);
          if(e.kind==="intercept") notify("主动防护拦截 · "+e.ammo);
          if(e.kind==="lostLock") notify(e.ammo+" 失锁");
          if(e.kind==="reacquire") notify(e.ammo+" 重新锁定");
        }
      }
    }
    async function action(key:string,shift:boolean) {
      if(key==="exit") return depart();
      if(key.startsWith("pov:")) {
        const next=key.slice(4);
        if(next===ui.perspective || (next!=="A" && next!=="B" && next!=="all")) return;
        if(editor.active || cargo.active || ui.reinforcement) return notify("请先完成或取消当前配载和增援");
        const reopen=library;
        picker(false);
        input.reset();
        message.replaceChildren();
        ui.perspective=next;
        if(reopen) picker(true);
        return;
      }
      if(key==="Escape" && cargo.active) return cargo.back();
      if(key==="Escape" && library && queue.back()) return;
      if(key==="refit") {
        const unit=ui.units[0];
        if(!unit || !s.canRefit(unit))return;
        input.disarm();
        editor.open([unit.card],unit.team,async ([card])=>{
          await issue({kind:"refit",ids:[unit.id],mods:card.mods??{}});
          update();
        });
        return;
      }
      if(key==="outfit") {
        const unit=ui.units[0];
        if(!unit || !s.canOutfit(unit)) return;
        input.reset();
        picker(true,unit.team);
        cargo.open(unit);
        return;
      }
      if(key==="KeyL" && shift) key="load";
      if(bar.owns(key)) {
        if(cargo.active && ["Space","step","ArrowRight"].includes(key)) return notify("请先确认配载或返回单位库");
        if (bridge && key!=="Escape" && key!=="menu") {
          bar.closeMenu();
          return bridge.time(key,shift);
        }
        return bar.action(key,shift);
      }
      if(key==="Escape" && library) { picker(false); return; }
      if(key==="KeyN") {
        if(control()==="watch") return notify("先在右上角选择操作阵营");
        if (!s.reinforcements.entries.size) return notify("此地图没有增援入口");
        input.reset();
        picker(!library,ui.units[0]?.team??team);
        return;
      }
      if(key==="Escape"){
        if(!ui.mode) ui.units=[];
        input.reset();
      } else {
        if (library) return;
        const {units}=ui;
        const tile=commandTiles(s,ui).find(t=>"Key"+t.key===key);
        if(!tile || tile.disabled)return;
        if(tile.icon==="sight") { input.sight("toggle"); return; }
        if(tile.icon==="strafingRun" || tile.icon==="bombingRun" || tile.icon==="precisionStrike") {
          const mode=tile.icon==="strafingRun" ? "strafe" : tile.icon==="bombingRun" ? "bomb" : "precision";
          if(ui.mode==="precision" && mode==="precision") {
            const n=Math.max(...units.map(u=>available(u,mode,ui.strikeAmmo)));
            ui.strikeCount=(ui.strikeCount??1)%Math.max(1,n)+1;
          } else {
            const toggle=ui.mode===mode;
            input.disarm();
            if(!toggle) ui.mode=mode;
          }
          return;
        }
        const ids=units.map(u=>u.id);
        const previous=ui.mode;
        input.disarm();
        if(key==="KeyU") {
          if(previous!=="unload") ui.mode="unload";
          else await issue({kind:"unload",ids,append:shift});
        } else if(key==="KeyB"){
          await issue({kind:"retreat",ids,append:shift});
        } else if(key==="KeyE"){
          await issue({kind:"stop",ids});
        } else if(key==="KeyH"){
          await issue({kind:"returnFire",ids,enabled:!units.every(u=>u.returnFire)});
        } else if(key==="KeyK"){
          await issue({kind:"weaponsOff",ids,enabled:!units.every(u=>u.weaponsOff)});
        } else if(key==="KeyZ"||key==="KeyX"||key==="KeyV"){
          await issue({kind:"ability",ids,ability:tile.icon});
        } else if(tile.icon==="laser"){
          if(units.some(u=>u.designation)) await issue({kind:"clearLaser",ids});
          else if(previous!=="laser") ui.mode="laser";
        } else if(tile.icon==="load"){
          if(previous!=="load")ui.mode="load";
        } else if(key==="KeyT"){
          if(previous!=="mission"){
            const ammo=payloads(units);
            if(!ammo.includes(ui.mission.ammo)) ui.mission.ammo=ammo[0];
            ui.mode="mission";
          }
        } else if(key in modes){
          const mode=modes[key as keyof typeof modes];
          if(previous!==mode) ui.mode=mode;
        }
      }
    }
    function dispatch(key:string,shift=false) {
      void action(key,shift).catch(e=>{ if(!signal.aborted) notify(e.message); }).finally(update);
    }
    window.addEventListener("keydown",e=>{
      if (shared && ((e.target instanceof Element && e.target.closest("#chatPanel,#memberPanel,#chatBtn,#drillControl")) ||
          (e.key==="Enter" && !editor.active && !library))) return;
      if (shared && hasPopover()) {
        if (e.key==="Escape" || e.code==="Space" && e.target instanceof HTMLButtonElement) return;
        if (!e.ctrlKey && !e.metaKey && !e.altKey) block(e);
        return;
      }
      if(editor.active) { e.stopImmediatePropagation(); return; }
      if(e.key==="Escape" && hasPopover()) return;
      const field=e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement;
      if(field && e.code!=="Escape") { e.stopImmediatePropagation(); return; }
      if(e.code==="AltLeft") { block(e); input.sight("hold"); return; }
      if(!e.ctrlKey&&!e.metaKey&&["KeyW","KeyA","KeyS","KeyD"].includes(e.code))return;
      e.stopImmediatePropagation();
      if(e.metaKey||e.altKey||e.repeat)return;
      if(library && (e.code==="Tab"||/^Digit[1-9]$/.test(e.code)))return;
      if(/^Digit[1-9]$/.test(e.code)||e.code==="Tab"){
        e.preventDefault();
        input.groupKey(e.code,e.ctrlKey);
        return;
      }
      if(e.ctrlKey)return;
      if(["Space","Pause","ArrowRight","BracketLeft","BracketRight"].includes(e.code))e.preventDefault();
      dispatch(e.code==="Pause"?"Space":e.code,e.shiftKey);
    },capture);
    window.addEventListener("keyup",e=>{
      if(e.code==="AltLeft"){block(e);input.sight("release");}
      if(e.code.startsWith("Shift") && ui.mode && !ui.mission.start && ui.mode!=="unload" && ui.mode!=="reinforce") { input.disarm();update(); }
    },capture);
    window.addEventListener("blur",()=>input.sight("release"),capture);
    document.addEventListener("visibilitychange",()=>{ if(!shared && document.hidden){combat.pause();update();} },{signal});
    draw=()=>models.draw(s.sim,ui.units,ui.box,ui.arrow,ui.mode==="mission"?ui.mission:undefined);
    // 暂停时也要跟随图层切换和 2D/3D 相机重建，保留原选中项和增援队列。
    host.onRefresh(what=>{
      if(what==="icons") {
        models.invalidateIcons();
        if(library) queue.render();
        cargo.refreshIcons();
      }
      update();
    });
    signal.addEventListener("abort",combat.subscribe(update));
    if(shared) {
      bridge=connectDrill(shared,world,bar,signal,update,notify);
      bridge.bind();
      if(import.meta.env.DEV) installDrillAgent(world,shared,control,issue,signal,fn=>{
        observers.add(fn);
        return ()=>{ observers.delete(fn); };
      });
    }
    if(world.skipped.length) {
      const badMods=new Set<string>();
      for(const m of host.marks) {
        const base=world.cards.get(m.unitId!);
        if(m.mods && base && world.skipped.includes(m.id) && !configuredCard(base,m.mods)) badMods.add(base.name);
      }
      const reason=badMods.size?" · 请检查改装选项 "+[...badMods].slice(0,3).join("、"):" · 请检查阵营、落点和楼内容量";
      notify("已带入 "+s.field.length+" 个单位，跳过 "+world.skipped.length+" 个部署"+reason);
    }
    if (follower) return update();
    if (!s.reinforcements.entries.size) {
      notify(s.field.length ? "此地图没有增援入口" : "此地图没有增援入口，请返回部署摆放单位");
    } else if(!s.field.length && !shared) {
      picker(true);
      if(!world.skipped.length) notify("当前地图没有部署 · 点单位加入队列，再点地图派出整批");
    }
    update();
  } catch(error) {
    if(signal.aborted)return;
    exit();
    if (shared) throw error;
    notify((error as Error).message);
  }
}
