import type { Point } from "../src/route";
import { altitude, deviation, launch, position, type Center } from "./engine/drill-flight.ts";
import { distance, DT, enabled, type Encounter, type Gun, type Shot, type Terrain, type Unit } from "./engine/engagement.ts";
import { eye } from "./helicopters.ts";
import { lead, missileLaunch, motor, turn } from "./guidance.ts";

// The 200 trajectory and 200 seeker are different projectile classes.
// Bombs, laser-converted shells and APS interceptions do not enter this pool.
const location=(s:Shot)=>s.drop?.pos ?? s.missile!.pos;
const velocity=(s:Shot):Center=>[...s.velocity,s.climb];
const delta=(a:Center,b:Center):Center=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const dot=(a:Center,b:Center)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function reach(g:Gun,u:Unit,s:Shot) {
  if(!g.defenseRange || g.radarOnly && !u.radar) return 0;
  const cruise=!!s.drop;
  if(!((g.targets??0)&(cruise?512:256))) return 0;
  return (cruise?g.defenseRange.cruise:g.defenseRange.radar)*(u.radar ? u.card.radar?.range??1 : 1);
}

// Use actual flight positions rather than treating ground orders as targets.
// Keep this aim distinct from the unit lock, but share the same mounts,
// ammunition and reload timers. A live guided shot reserves its target.
export function defend(sim:Encounter,hf:Terrain,units:Unit[]) {
  const threats=sim.shots.filter(s=>s.drop?.track || s.gun.guidance?.seeker===200);
  const reserved=new Set(sim.shots.filter(s=>s.guard && s.missile).map(s=>s.guard));
  for (const u of units) {
    const prev=u.guardAim;
    u.guardAim=undefined;
    if(!threats.length || !u.card.radar || u.weaponsOff || u.order?.force || u.order?.focus) continue;
    let best:{target:Shot; gun:number; score:number; range:number}|undefined;
    for(const s of threats) {
      if(reserved.has(s) || sim.units.find(v=>v.id===s.from)?.team===u.team ||
        u.returnFire && s.to!==u.id) continue;
      const p=location(s), q:Point=[p[0],p[1]], d=distance(u.pos,q);
      for(const [i,g] of u.card.guns.entries()) {
        const range=reach(g,u,s);
        if(!range || d>range || d<g.min || !enabled(u,g) || !u.ammo[i]) continue;
        const cycle=u.cycles.get(g.weaponId)!;
        if(!prev && sim.time<Math.max(cycle.nextShot,cycle.reloaded)) continue;
        const score=(g.guidance?2:0)+(prev?.target===s?1:0)-d/range;
        if(best && score<=best.score) continue;
        if(!hf.lineOfSight(u.pos,q,eye(u),p[2]-hf.ground(...q)).physicalVisible) continue;
        best={target:s,gun:i,score,range};
      }
    }
    if(!best) continue;
    const {target,gun,range}=best, g=u.card.guns[gun], c=u.cycles.get(g.weaponId)!;
    const ready=prev?.target===target && prev.gun===gun ? prev.ready : sim.time+g.aim;
    u.guardAim={target,gun,ready};
    if(sim.time+1e-8<Math.max(ready,c.nextShot,c.reloaded)) continue;
    const p=location(target), from=sim.center(u);
    const flight=g.guidance ? missileLaunch(from,p,u,g,range,sim.time) :
      launch(from,p,u.velocity,target.velocity,{...g,range},deviation(u.draws.next(),u.draws.next()),1);
    if(!flight) continue;
    sim.commit(u,gun,[],{...flight,gun:g,guard:target,forcedTop:false,from:u.id,to:"",
      previous:p,distance:Math.hypot(...delta(p,from)),start:sim.time});
    if(g.guidance) reserved.add(target);
  }
}

// Closest approach of two moving segments within the tick. A missed or
// obsolete interceptor cannot acquire an aircraft or explode on the ground.
export function advanceGuard(sim:Encounter,hf:Terrain,s:Shot):"flying"|undefined {
  const target=s.guard!, u=sim.units.find(v=>v.id===s.from);
  if(!u || target.ended || target.intercepted || !sim.shots.includes(target)) return;
  const p=location(target), m=s.missile, g=s.gun, spec=g.guidance;
  if(m && spec) {
    if(!m.terminal && (!u.hp || !enabled(u,g) || g.radarOnly && !u.radar)) return;
    const age=sim.time-m.launched-DT;
    if(age+1e-8>=spec.delay) {
      const rate=age+1e-8<spec.ignition?spec.beforeIgnition:spec.turn;
      m.direction=turn(m.direction,lead(delta(p,m.pos),velocity(target),m.speed,spec),rate*Math.PI/180*DT);
    }
    if(!motor(m,spec,age,DT)) return;
    const trail=m.trail??=[];
    if(trail.length>=10) trail.shift();
    trail.push(m.pos);
    s.origin=[m.pos[0],m.pos[1]];
    s.altitude=m.pos[2];
    s.velocity=[m.direction[0]*m.speed,m.direction[1]*m.speed];
    s.climb=m.direction[2]*m.speed;
    s.duration=DT;
    s.start=sim.time-DT;
    m.pos=[...position(s,DT),altitude(s,DT)];
  }
  const time=sim.time-s.start;
  const a=delta([...position(s,time-DT),altitude(s,time-DT)],s.previous);
  const b=delta([...position(s,time),altitude(s,time)],p);
  const step=delta(b,a);
  const f=Math.min(1,Math.max(0,-dot(a,step)/(dot(step,step)||1)));
  s.previous=p;
  const gap=Math.hypot(a[0]+step[0]*f,a[1]+step[1]*f,a[2]+step[2]*f);
  if(gap<=(spec?.fuse || g.radius || 0)) {
    target.intercepted=true;
    sim.emit({who:u.id,to:target.from,kind:"airIntercept",ammo:target.gun.ammo,point:[p[0],p[1]]});
    return;
  }
  if(altitude(s,time)<hf.ground(...position(s,time)) || !m && time>s.duration+DT) return;
  return "flying";
}
