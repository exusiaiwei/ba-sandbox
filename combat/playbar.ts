import type { RoomDrill, ClockState } from "./room-match";
import type { Control } from "../src/room-battle";
import "./room-match.css";
import { orderIconSvg } from "../src/game-icons";
import type { View } from "../src/view";
import { DT } from "./engine/engagement.ts";
import type { localClock, Sandbox } from "./live";
import { speeds, stamp } from "./time.ts";
import type { UI } from "./input";

import { glyph, retreat, clockControls, bindClock } from "./play-controls";

const step = glyph("M5 5L15 12 5 19ZM19 5V19");
const save = glyph("M6 4H18V21L12 17 6 21Z");
const undo = glyph("M4 5V11H10M4 11A8 8 0 1 1 6 18");
export function playbar(signal:AbortSignal, exit:()=>void, combat:ReturnType<typeof localClock>, notify:(message:string)=>void, shared?:RoomDrill) {
  const top = document.createElement("section");
  top.id = "battle-hud";
  top.className = "hud-cluster instrument";
  top.innerHTML = `<div class="rp-povbar" role="group" aria-label="阵营视角">
      <button data-pov="all" title="中立视角，查看和指挥双方">中立</button>
      <button data-pov="A" class="t0" title="蓝方视角，使用 A 队视野并指挥 A 队">A 队</button>
      <button data-pov="B" class="t1" title="红方视角，使用 B 队视野并指挥 B 队">B 队</button>
    </div><span class="sep"></span><button class="pill-btn" data-key="KeyN" title="增援（N）" disabled>${orderIconSvg("supply",16)}增援<small hidden></small><kbd>N</kbd></button>
    <span class="free-flight" hidden>自由空战</span><span class="sep"></span><button class="pill-btn" id="battle-exit" data-key="exit" title="退出本次推演，返回沙盘原部署">${retreat}返回部署</button>`;
  top.querySelector<HTMLButtonElement>('[data-key="exit"]')!.onclick = exit;
  let role: HTMLSelectElement | undefined;
  if (shared) {
    const {channel,room,isHost} = shared;
    const end = top.querySelector<HTMLButtonElement>("#battle-exit")!;
    end.lastChild!.textContent = isHost ? "结束推演" : "离开房间";
    end.title = isHost ? "结束全房推演，恢复原来的规划" : "退出房间，其他人继续推演";
    const tools = document.createElement("div");
    tools.id = "drillTools";
    tools.innerHTML = `<button class="pill-btn" id="drillInvite" title="复制房间链接">${glyph("M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2")}<span>邀请</span></button>
      <span class="sep"></span><select id="drillControl" aria-label="操作阵营" disabled>
      <option value="watch">旁观</option><option value="A">控蓝方</option><option value="B">控红方</option><option value="all">控双方</option></select>`;
    const chat = document.getElementById("chatBtn")!, placeholder = document.createComment("chat");
    chat.before(placeholder);
    tools.prepend(chat);
    signal.addEventListener("abort",()=>placeholder.replaceWith(chat));
    top.prepend(tools);
    role = tools.querySelector("select")!;
    role.title = "选择可操作的单位，多人可以共用一方";
    const labels = ["全局","蓝方","红方"];
    top.querySelectorAll<HTMLButtonElement>("[data-pov]").forEach((b,i)=>{
      b.title = "只切换本机视野 · " + labels[i];
      b.textContent = labels[i];
    });
    top.querySelector(".rp-povbar")!.setAttribute("aria-label","个人视野");
    tools.querySelector("button#drillInvite")!.addEventListener("click", async ()=>{
      const link = room.shareLink();
      try { await navigator.clipboard.writeText(link); notify("链接已复制 · 进房即可观看"); }
      catch { window.prompt("复制房间链接",link); }
    });
    role.onchange = async () => {
      if (!role || !shared.current()) return;
      const next = role.value as Control;
      role.value = channel.state?.control ?? "watch";
      role.blur();
      try { await channel.setControl(next); }
      catch (e) { if (!signal.aborted) notify((e as Error).message); }
    };
  }
  const buy = top.querySelector<HTMLButtonElement>('[data-key="KeyN"]')!;
  const bar = document.createElement("section");
  bar.id = "battle-play";
  bar.className = "hud-cluster instrument";
  bar.setAttribute("aria-label","战斗推演");
  bar.innerHTML = `${clockControls}
    <button class="icon" data-key="step" title="前进一秒（→） · Shift + → 前进一帧" aria-label="前进一秒">${step}</button>
    <span class="sep"></span>
    <div class="seg" role="group" aria-label="推演倍速">${speeds.map(s=>`<button data-speed="${s}" title="${s} 倍速（[ / ]）">${s}×</button>`).join("")}</div>
    <span class="sep"></span>
    <button class="pill-btn" data-key="menu" aria-expanded="false" aria-controls="battle-saves">${save}局面</button>
    <div id="battle-saves" hidden>
      <button data-key="KeyJ">${save}保存当前局面<kbd>J</kbd></button>
      <button data-key="load">${undo}回到保存点<small></small></button>
      <button data-key="restart" title="回到首次开始前的部署，保留当时配载和指令">${undo}回到开局<small>00:00</small></button>
      <button data-key="undo">${undo}撤销上次回退<small></small></button>
    </div>`;
  const key = (k:string)=>bar.querySelector<HTMLButtonElement>('[data-key="'+k+'"]')!;
  const popup = bar.querySelector<HTMLDivElement>("#battle-saves")!;
  const updateClock = bindClock(bar);
  const rates = bar.querySelectorAll<HTMLButtonElement>("[data-speed]");
  document.body.append(top);
  signal.addEventListener("abort",()=>{ top.remove(); bar.remove(); });

  function bind(world:Sandbox, view:View, ui:UI, resetInput:()=>void, dispatch:(key:string,shift:boolean)=>void) {
    document.body.append(bar);
    const queueCount=buy.querySelector("small")!;
    const free=top.querySelector<HTMLElement>(".free-flight")!;
    buy.disabled = world.session.reinforcements.entries.size === 0;
    buy.onclick = ()=>dispatch("KeyN",false);
    const s = world.session;
    const pov = top.querySelectorAll<HTMLButtonElement>("[data-pov]");
    for (const b of pov) b.onclick = () => dispatch("pov:"+b.dataset.pov, false);
    async function snapshot() {
      const checkpoint = await combat.checkpoint();
      return { checkpoint, selected:ui.units.map(u=>u.id), camera:view.getCam() };
    }
    type Save = Awaited<ReturnType<typeof snapshot>>;
    let opening:Save|undefined, saved:Save|undefined, previous:Save|undefined;
    let busy = false;
    function menu(show:boolean) {
      popup.hidden = !show;
      key("menu").setAttribute("aria-expanded",String(show));
    }
    window.addEventListener("pointerdown",e=>{
      if(!bar.contains(e.target as Node)) menu(false);
    },{signal,capture:true});
    bar.onclick=e=>{
      const b = (e.target as Element).closest("button");
      if (b?.dataset.speed) dispatch("rate:"+b.dataset.speed,false);
      else if (b?.dataset.key) dispatch(b.dataset.key,e.shiftKey);
    };
    function status(): ClockState {
      return { speed:combat.speed, opening:!!opening, saved:saved?.checkpoint.time, previous:previous?.checkpoint.time };
    }
    function render(library:boolean, control:Control, remote?:ClockState) {
      const state = remote ?? status();
      if (shared && role) {
        const waiting = !shared.isHost && !remote;
        const watch = control === "watch";
        if (role.value !== control) role.value = control;
        if (role.disabled !== (shared.readOnly || waiting)) role.disabled = shared.readOnly || waiting;
        if (role.options[0].text !== (waiting ? "同步中…" : "旁观")) role.options[0].text = waiting ? "同步中…" : "旁观";
        buy.disabled = watch || !s.reinforcements.entries.size;
        buy.hidden = watch;
        for (const b of bar.querySelectorAll<HTMLButtonElement>(":scope > button, [data-speed], [data-key=KeyJ]")) if (b.disabled !== watch) b.disabled = watch;
        if (watch) menu(false);
      }
      for (const b of pov) {
        const on = b.dataset.pov === ui.perspective;
        if (b.getAttribute("aria-pressed") !== String(on)) {
          b.setAttribute("aria-pressed", String(on));
          b.classList.toggle("on", on);
        }
      }
      buy.setAttribute("aria-pressed",String(library));
      free.hidden=!s.sim.freeAir;
      const count=s.reinforcements.pending.size;
      if(queueCount.textContent!==String(count)) {
        queueCount.hidden=!count;
        queueCount.textContent=String(count);
        buy.title=buy.disabled ? "此地图没有增援入口" : count ? "增援（N） · "+count+" 个单位等待出发" : "增援（N）";
      }
      updateClock(s.sim.time, s.running);
      for(const b of rates) {
        const on=Number(b.dataset.speed)===state.speed;
        b.classList.toggle("on",on);
        b.setAttribute("aria-pressed",String(on));
      }
      key("load").disabled=control==="watch" || state.saved===undefined;
      key("restart").disabled=control==="watch" || !state.opening;
      key("undo").hidden=state.previous===undefined;
      for(const [id,p] of [["load",state.saved],["undo",state.previous]] as const) {
        const text=key(id).querySelector("small")!;
        const t=p!==undefined && stamp(p);
        const label=t ? t.main+t.sub : "未保存";
        if(text.textContent!==label) text.textContent=label;
      }
    }
    function owns(k:string) {
      return ["Space","step","ArrowRight","KeyJ","load","restart","undo","menu","BracketLeft","BracketRight"].includes(k) ||
        k.startsWith("rate:") || k==="Escape" && !popup.hidden;
    }
    async function action(k:string,shift:boolean) {
      if(busy) return;
      if(k==="menu") return menu(popup.hidden===true);
      menu(false);
      if(k==="Escape") return;
      if(k.startsWith("rate:") || k.startsWith("Bracket")) {
        const idx=speeds.indexOf(combat.speed)+(k==="BracketLeft"?-1:1);
        const speed=k.startsWith("rate:") ? speeds.find(x=>x===Number(k.slice(5))) : speeds[idx];
        if(speed && speed!==combat.speed) combat.setSpeed(speed);
        return;
      }
      if(k==="Space" && s.running) return combat.pause();
      busy=true;
      try {
        if(k==="Space" || k==="step" || k==="ArrowRight") {
          if(!s.sim.time && !s.running) opening=await snapshot();
          if(signal.aborted || (!shared && document.hidden)) return;
          if(k==="Space") await combat.play();
          else await combat.step(shift ? DT : 1);
          return;
        }
        if(k==="KeyJ") {
          const state=await snapshot();
          if(signal.aborted) return;
          saved=state;
          return notify("局面已保存 · Shift + L 返回保存点");
        }
        const target = k==="load" ? saved : k==="restart" ? opening : previous;
        if(!target) return notify("还没有保存的局面");
        const before = k==="undo" ? undefined : await snapshot();
        if(signal.aborted) return;
        resetInput();
        target.checkpoint.restore();
        ui.units=s.field.filter(u=>target.selected.includes(u.id));
        previous=before;
        if(!shared && view.mode===target.camera.mode) view.flyTo(target.camera,true);
        notify(k==="undo"?"已撤销回退":"已暂停 · 可在「局面」中撤销回退");
      } finally { busy=false; }
    }
    return {action,owns,render,status,closeMenu:()=>menu(false)};
  }
  return {bind};
}
