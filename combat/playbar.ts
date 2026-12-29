import { orderIconSvg } from "../src/game-icons";
import type { View } from "../src/view";
import { DT } from "./engine/engagement.ts";
import type { localClock, Sandbox } from "./live";
import { speeds, stamp } from "./time.ts";
import type { UI } from "./input";

const glyph = (d:string) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${d}"/></svg>`;
const play = glyph("M6 4L19 12 6 20Z");
const pause = glyph("M6 5H9V19H6ZM15 5H18V19H15Z");
const step = glyph("M5 5L15 12 5 19ZM19 5V19");
const save = glyph("M6 4H18V21L12 17 6 21Z");
const undo = glyph("M4 5V11H10M4 11A8 8 0 1 1 6 18");
const retreat = glyph("M10 4H4V20H10M8 12H21M16 7L21 12 16 17");

export function playbar(signal:AbortSignal, exit:()=>void, combat:ReturnType<typeof localClock>) {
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
  const buy = top.querySelector<HTMLButtonElement>('[data-key="KeyN"]')!;
  const bar = document.createElement("section");
  bar.id = "battle-play";
  bar.className = "hud-cluster instrument";
  bar.setAttribute("aria-label","战斗推演");
  bar.innerHTML = `<button class="rp-play" data-key="Space" title="开始推演（空格）">${play}</button>
    <time class="rp-time"><b>00:00</b><small>.00</small></time>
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
  const whole = bar.querySelector("time b")!, sub = bar.querySelector("time small")!;
  const rates = bar.querySelectorAll<HTMLButtonElement>("[data-speed]");
  document.body.append(top);
  signal.addEventListener("abort",()=>{ top.remove(); bar.remove(); });

  function bind(world:Sandbox, view:View, ui:UI, resetInput:()=>void, dispatch:(key:string,shift:boolean)=>void,
    notify:(text:string)=>void) {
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
    function render(library:boolean) {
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
      const {main,sub:fraction} = stamp(s.sim.time);
      if(whole.textContent!==main) whole.textContent=main;
      if(!s.running && sub.textContent!==fraction) sub.textContent=fraction;
      bar.classList.toggle("running",s.running);
      const toggle = key("Space");
      const label = s.running ? "暂停" : s.sim.time ? "继续" : "开始";
      if(toggle.getAttribute("aria-label")!==label) {
        toggle.title=label+"推演（空格）";
        toggle.setAttribute("aria-label",label);
        toggle.innerHTML=s.running ? pause : play;
      }
      for(const b of rates) {
        const on=Number(b.dataset.speed)===combat.speed;
        b.classList.toggle("on",on);
        b.setAttribute("aria-pressed",String(on));
      }
      key("load").disabled=!saved;
      key("restart").disabled=!opening;
      key("undo").hidden=!previous;
      for(const [id,p] of [["load",saved],["undo",previous]] as const) {
        const text=key(id).querySelector("small")!;
        const t=p && stamp(p.checkpoint.time);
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
          if(signal.aborted || document.hidden) return;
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
        if(view.mode===target.camera.mode) view.flyTo(target.camera,true);
        notify(k==="undo"?"已撤销回退":"已暂停 · 可在「局面」中撤销回退");
      } finally { busy=false; }
    }
    return {action,owns,render};
  }
  return {bind};
}
