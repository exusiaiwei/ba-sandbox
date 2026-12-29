import type { Point } from "../src/route";
import { cruiseTrack, type CruiseAmmo } from "../src/cruise.ts";
import { bearing, completeOrder, distance, DT, enabled, type Encounter, type Gun, type Shot, type Terrain, type Unit } from "./engine/engagement.ts";
import type { Center, Flight } from "./engine/drill-flight";
import { scatter, shellImpact } from "./artillery.ts";
import { inArc } from "./flight.ts";

export type Payload = {
  kind:"bomb"|"drag"|"guided"|"cruise"; airburst:boolean; cruise?:CruiseAmmo;
};
export type StrikeMode = "strafe"|"bomb"|"precision";
export type StrikeRequest = { mode:StrikeMode; end?:Point; count?:number; ammo?:number };
type Rack = { index:number; count:number; fired:number; ready?:number };
export type Strike = {
  mode:StrikeMode; start:Point; end:Point; axis:Point; length:number;
  low:boolean; racks:Rack[]; remaining:number;
  stage?:Point; aligned?:boolean; egress?:Point; aiming?:number; progress?:number;
};
const rad=Math.PI/180;
const offset=(p:Point,a:Point,d:number):Point=>[p[0]+a[0]*d,p[1]+a[1]*d];
const along=(p:Point,r:Strike)=>(p[0]-r.start[0])*r.axis[0]+(p[1]-r.start[1])*r.axis[1];
const cross=(p:Point,r:Strike)=>(p[0]-r.start[0])*r.axis[1]-(p[1]-r.start[1])*r.axis[0];
export const precision=(g:Gun)=>g.payload?.kind==="guided" || g.payload?.kind==="cruise";
export function matches(g:Gun,mode:StrikeMode) {
  return mode==="strafe" ? !!g.strafe : mode==="precision" ? precision(g) : !!g.payload && !precision(g);
}
const live=(u:Unit,i:number)=>u.hp>0 && !u.weaponsOff && u.ammo[i]>0 && enabled(u,u.card.guns[i]);
export function available(u:Unit,mode:StrikeMode,ammo?:number) {
  return u.card.guns.reduce((n,g,i)=>n+(matches(g,mode) && live(u,i) &&
    (ammo===undefined || g.ammoId===ammo) ? u.ammo[i] : 0),0);
}

// PlanesConfig #54881. A lone click centers a run on the point. A drag
// defines its first point and direction. Equal ammo IDs share a ripple.
export function planStrike(u:Unit,from:Point,p:Point,task:StrikeRequest):Strike|undefined {
  const {mode,ammo,end}=task;
  if (!u.flight || !available(u,mode,ammo)) return;
  const guns=u.card.guns;
  let racks=guns.flatMap((g,index)=>matches(g,mode) && live(u,index) &&
    (ammo===undefined || ammo===g.ammoId) ? [{index,count:u.ammo[index],fired:0}] : []);
  const low=mode==="bomb" && !racks.some(r=>guns[r.index].payload!.kind==="bomb");
  if(mode==="bomb") racks=racks.filter(r=>(guns[r.index].payload!.kind==="drag")===low);
  const dragged=mode!=="precision" && end && distance(p,end)>1;
  const heading=dragged ? bearing(p,end) : distance(from,p)>1 ? bearing(from,p) : u.heading;
  const axis:Point=[Math.sin(heading),-Math.cos(heading)];
  const total=racks.reduce((n,r)=>n+r.count,0);
  let length=dragged ? distance(p,end!) : 0;
  if (mode==="strafe") length=Math.max(100,Math.min(400,length));
  if (mode==="bomb" && total===1 && dragged) {
    // A single bomb has no spacing. Retain the requested heading.
    p=offset(p,axis,length/2);
    length=0;
  }
  if (mode==="bomb") {
    const groups=new Map<number,number>();
    for(const r of racks) {
      const g=guns[r.index];
      groups.set(g.ammoId,(groups.get(g.ammoId)??0)+r.count);
    }
    for (const r of racks) {
      const g=guns[r.index];
      length=Math.max(length,((g.radius??0)*.8-25)*(groups.get(g.ammoId)!-1));
    }
  }
  const start=dragged ? [...p] as Point : offset(p,axis,-length/2);
  return {mode,start,end:offset(start,axis,length),length,axis,low,racks,
    remaining:mode==="precision" ? Math.min(total,Math.max(1,Math.trunc(task.count??1))) : total};
}

// This is the board's planar approach controller. Keep the aircraft moving
// under the normal turn and climb limits, including on an aborted approach.
export function approach(u:Unit,r:Strike,radius:number) {
  const f=u.flight!, air=u.air!;
  if (r.mode!=="strafe") {
    air.mode=r.low?"low":"high";
    f.boost=false;
  }
  if (r.mode==="precision") {
    const d=distance(u.pos,r.start);
    const valid=r.racks.filter(a=>a.fired<a.count && live(u,a.index)).map(a=>u.card.guns[a.index]);
    const min=Math.min(...valid.map(g=>g.min));
    const forward:Point=[Math.sin(u.heading),-Math.cos(u.heading)];
    const room=min+300+radius*2;
    if(r.egress && d>=room) r.egress=undefined;
    if(!r.egress && (d<Math.max(1,min) || d<2*radius && !valid.some(g=>inArc(u,g,r.start)))) {
      r.egress=offset(u.pos,forward,2*room+min);
    }
    return r.egress ?? r.start;
  }
  const lead=r.mode==="strafe" ? strafeRange(u,r) :
    f.speed*Math.sqrt(2*(r.low ? 100 : 400+u.card.wing!.offset)/70);
  const before=-along(u.pos,r)-lead, side=Math.abs(cross(u.pos,r));
  if(!r.aligned) {
    const facing=Math.sin(u.heading)*r.axis[0]-Math.cos(u.heading)*r.axis[1];
    if (before>0 && side<30 && facing>Math.cos(10*rad) ||
        before>radius*2 && side<before*.25 && facing>0) r.aligned=true;
    else {
      r.stage??=offset(r.start,r.axis,-lead-4*radius-3*f.speed);
      if(distance(u.pos,r.stage)>radius) return r.stage;
      r.aligned=true;
    }
  }
  return offset(r.start,r.axis,Math.min(r.length+radius,along(u.pos,r)+Math.max(radius,Math.min(-along(u.pos,r),2*radius))));
}
function strafeRange(u:Unit,r:Strike) {
  return Math.min(...r.racks.map(a=>u.card.guns[a.index].range));
}
export function nearLane(r:Strike,p:Point) {
  return distance(p,offset(r.start,r.axis,Math.max(0,Math.min(r.length,along(p,r)))))<=50;
}
const readyAt=(u:Unit,g:Gun)=>{
  const c=u.cycles.get(g.weaponId)!;
  return Math.max(c.nextShot,c.reloaded);
};
function fire(sim:Encounter,u:Unit,index:number,p:Point) {
  const shots=u.shots;
  sim.shoot(u,undefined,{gun:index,id:"",ready:sim.time,crew:[]},{point:p,height:sim.ground(p)});
  return u.shots>shots;
}
function strafe(sim:Encounter,u:Unit,r:Strike) {
  const x=along(u.pos,r), reach=strafeRange(u,r);
  if(x>=0) return completeOrder(u);
  if(x < -reach) return;
  const t=r.progress=Math.min(1,(x+reach)/(reach-r.length));
  const p=offset(r.start,r.axis,r.length*t);
  for(const rack of r.racks) {
    const g=u.card.guns[rack.index];
    if(g.guidance || !live(u,rack.index) || rack.fired>=rack.count || !inArc(u,g,p)) continue;
    rack.ready??=sim.time+g.aim;
    if(sim.time+1e-8>=Math.max(rack.ready,readyAt(u,g)) && fire(sim,u,rack.index,p)) rack.fired++;
  }
}

// 13925/13857 interpolate the queued drop points. There is no one-second
// magazine reload between adjacent pylons. Several can leave in one tick.
function ripple(sim:Encounter,u:Unit,r:Strike) {
  const x=along(u.pos,r), f=u.flight!;
  if(x>r.length) {
    if(!r.racks.some(a=>a.fired)) { r.aligned=false; r.stage=undefined; return; }
    return completeOrder(u);
  }
  if(Math.abs(cross(u.pos,r))>30) {
    if(x>=0) { r.aligned=false; r.stage=undefined; }
    return;
  }
  const total=r.racks.reduce((n,a)=>n+a.count,0);
  while (r.remaining) {
    const rack=r.racks.find(a=>a.fired<a.count);
    if(!rack) break;
    const t=total===1 ? .5 : (total-r.remaining)/(total-1);
    const p=offset(r.start,r.axis,r.length*t);
    const drop=Math.max(0,sim.center(u)[2]-sim.ground(p));
    if(r.length*t-x>f.speed*Math.sqrt(2*drop/70)) return;
    if(live(u,rack.index)) fire(sim,u,rack.index,p);
    rack.fired++;
    r.remaining--;
  }
  completeOrder(u);
}

function pinpoint(sim:Encounter,u:Unit,r:Strike) {
  const p=r.start, d=distance(u.pos,p);
  const valid=r.racks.filter(a=>a.fired<a.count && live(u,a.index));
  if(!valid.length) return completeOrder(u);
  const rack=valid.find(a=>{
    const g=u.card.guns[a.index];
    return !r.egress && d>=Math.max(g.min,1) && d<=g.range && inArc(u,g,p) && readyAt(u,g)<=sim.time+1e-8;
  });
  if(!rack) {
    r.aiming=undefined;
    for(const a of valid) a.ready=undefined;
    return;
  }
  const g=u.card.guns[rack.index];
  rack.ready??=sim.time+g.aim;
  r.aiming=rack.ready;
  if(sim.time+1e-8<rack.ready) return;
  if(fire(sim,u,rack.index,p)) {
    rack.fired++;
    r.remaining--;
    r.aiming=undefined;
    if(!r.remaining) return completeOrder(u);
  }
}

export function strikeStep(sim:Encounter,u:Unit,r:Strike) {
  if(!r.racks.some(a=>live(u,a.index))) return completeOrder(u);
  if(r.mode==="strafe") {
    if(r.aligned) strafe(sim,u,r);
    return;
  }
  if(Math.abs(u.air!.height-((r.low?100:400)+u.card.wing!.offset))>1) {
    if(r.aligned && along(u.pos,r)>=0) { r.aligned=false; r.stage=undefined; }
    return;
  }
  if(r.mode==="precision") pinpoint(sim,u,r);
  else if(r.aligned) ripple(sim,u,r);
}

// Advance a small segment for the same hull/roof/terrain sweep as artillery.
// Tracks contain only numbers, so seeking to a checkpoint needs no closures.
export type Drop = {
  age:number; pos:Center; trail:Center[];
  track?:ReturnType<typeof cruiseTrack>;
  speed:Point; vertical:number;
};
export function release(sim:Encounter,u:Unit,g:Gun,from:Center,to:Center): (Flight & { drop:Drop }) | undefined {
  const spec=g.payload!, f=u.flight!;
  const heading=bearing([from[0],from[1]],[to[0],to[1]]);
  const axis:Point=[Math.sin(heading),-Math.cos(heading)];
  const draw=scatter(u.draws.next(0,360)*rad,u.draws.next(0,1000));
  const stress=[1,1.15,2][u.pressureBand];
  const right=draw[0]*g.horizontal*stress, forward=draw[1]*g.vertical*stress;
  const target:Point=[to[0]+axis[0]*forward-axis[1]*right,to[1]+axis[1]*forward+axis[0]*right];
  const origin:Point=[from[0],from[1]];
  const delta:Point=[target[0]-from[0],target[1]-from[1]];
  const drop:Drop={age:0,pos:from,trail:[],speed:[0,0],vertical:0};
  if(spec.cruise) {
    const d=Math.hypot(...delta);
    if(!d) return;
    const dx=delta[0]/d, dy=delta[1]/d;
    const world=(x:number,y:number):Point=>[origin[0]+dx*x-dy*y,origin[1]+dy*x+dx*y];
    const a=u.heading-bearing(origin,target);
    // Launch margin is checked against the order before applying dispersion.
    const track=cruiseTrack({...spec.cruise,margin:180},d,{
      plane:{speed:f.speed,boost:0,highRatio:0},low:false,boost:false,
      heading:Math.atan2(Math.sin(a),Math.cos(a))/rad,ground:(x,y)=>sim.ground(world(x,y)),
    },from[2]);
    for(const v of track.path) [v[0],v[1]]=world(v[0],v[1]);
    drop.track=track;
  } else {
    // #54863 G=70, multipliers 1 and .5, high-drag deceleration .1/s.
    // Solve the board's initial velocity at release, never pull a falling
    // bomb toward a moving unit. An allied laser can take over in flight.
    const highDrag=spec.kind==="drag";
    const t=Math.sqrt(2*Math.max(1,from[2]-sim.ground(target))/(highDrag?35:70));
    const scale=1/(highDrag?t*Math.max(.5,1-.05*t):t);
    drop.speed=[delta[0]*scale,delta[1]*scale];
  }
  return {drop,origin,altitude:from[2],velocity:drop.speed,climb:0,gravity:0,duration:0};
}

export function advanceDrop(sim:Encounter,hf:Terrain,s:Shot):"flying"|undefined {
  const d=s.drop!, prev=d.pos;
  d.age+=DT;
  if(d.trail.length>=10) d.trail.shift();
  d.trail.push(prev);
  let done=false;
  if(d.track) {
    const {path,frame,arrival}=d.track;
    const t=Math.min(d.age,arrival??(path.length-1)*frame);
    const i=Math.max(0,Math.min(path.length-2,Math.floor(t/frame)));
    const duration=(i===path.length-2 && arrival!==null ? arrival-i*frame : frame);
    const weight=duration>0 ? Math.min(1,(t-i*frame)/duration) : 1;
    const at=(k:number)=>path[i][k]+((path[i+1]??path[i])[k]-path[i][k])*weight;
    d.pos=[at(0),at(1),at(2)];
    done=d.age>=(arrival??(path.length-1)*frame);
    if(done) d.pos=path.at(-1)!;
  } else {
    const drag=s.gun.payload!.kind==="drag";
    const k=drag ? Math.max(0,1-.1*(d.age-DT/2)) : 1;
    const gravity=drag?35:70;
    d.pos=[prev[0]+DT*k*d.speed[0],prev[1]+DT*k*d.speed[1],prev[2]+DT*(d.vertical-gravity*DT/2)];
    d.vertical-=gravity*DT;
  }
  s.origin=[prev[0],prev[1]];
  s.altitude=prev[2];
  s.velocity=[(d.pos[0]-prev[0])/DT,(d.pos[1]-prev[1])/DT];
  s.climb=(d.pos[2]-prev[2])/DT;
  s.duration=DT;
  s.start=sim.time-DT;
  if(shellImpact(sim,hf,s)!=="flying") return;
  if(!done && d.age<60) return "flying";
  sim.emit({who:s.from,kind:"miss",point:[d.pos[0],d.pos[1]],ammo:s.gun.ammo});
}
