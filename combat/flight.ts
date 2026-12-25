import { approach } from "./strike.ts";
import type { Point } from "../src/route";
import type { Gun, Unit } from "./engine/engagement";
import type { HelicopterMode } from "../src/helicopter";

export type Wing = {
  min:number; cruise:number; corner:number; boost:number; boostCorner:number;
  yawMin:number; yaw:number; yawCorner:number; yawBoost:number; yawBoostCorner:number;
  acceleration:number; boostAcceleration:number; deceleration:number; boostDeceleration:number;
  pitch:number; roll:number; offset:number; low:boolean; altitude:boolean;
  afterburner:boolean; endurance:number; burnEndurance:number;
};
export type Sortie = {
  speed:number; fuel:number; boost:boolean; bank:number; pitch:number;
  trail:{p:Point; h:number}[];
  freeEntry?:boolean; holding?:boolean;
  orbit?:Point; target?:string; extend?:Point;
};
const rad=Math.PI/180;
const distance=(p:Point,q:Point)=>Math.hypot(p[0]-q[0],p[1]-q[1]);
const clamp=(v:number,limit:number)=>Math.max(-limit,Math.min(limit,v));
const wrap=(angle:number)=>Math.atan2(Math.sin(angle),Math.cos(angle));
const bearing=(p:Point,q:Point)=>Math.atan2(q[0]-p[0],p[1]-q[1]);
// PlanesConfig and the airframe-specific altitude override. Heights are
// above the board surface, with a continuous transition between levels.
const height=(w:Wing,mode:HelicopterMode)=>(mode==="high"?400:100)+w.offset;

export function launchPlane(u:Unit, altitude?:HelicopterMode) {
  const w=u.card.wing!;
  const mode=altitude && w.altitude ? altitude : w.low?"low":"high";
  u.air={mode,height:height(w,mode),vertical:0,acceleration:[0,0],boarding:false};
  u.flight={speed:w.cruise,fuel:u.flight?.fuel ?? 1,boost:false,bank:0,pitch:0,trail:[],freeEntry:u.flight?.freeEntry};
  u.velocity=[w.cruise*Math.sin(u.heading),-w.cruise*Math.cos(u.heading)];
}

export function boost(u:Unit,on:boolean) {
  if (!u.hp || !u.flight || !u.card.wing?.afterburner || u.flight.fuel<=0 || u.order?.onArrival==="withdraw") return false;
  u.flight.boost=on;
  return true;
}

export function inArc(u:Unit,g:Gun,to:Point) {
  if (!u.flight || !g.arcDegrees) return true;
  return Math.abs(wrap(bearing(u.pos,to)-u.heading))<=g.arcDegrees*rad;
}

function yaw(w:Wing, v:number, boost:boolean) {
  const corner=boost?w.boostCorner:w.corner, cruise=boost?w.boost:w.cruise;
  const mid=boost?w.yawBoostCorner:w.yawCorner, top=boost?w.yawBoost:w.yaw;
  const mix=(a:number,b:number,t:number)=>a+(b-a)*Math.max(0,Math.min(1,t));
  return rad*(v<corner ? mix(w.yawMin,mid,(v-w.min)/Math.max(1,corner-w.min)) :
    mix(mid,top,(v-corner)/Math.max(1,cruise-corner)));
}

// Local planar steering. Never brake a fixed wing to a halt on reaching a
// waypoint. A move flies through, an attack can pursue a moving contact,
// and a cancelled order gives the pilot a holding circle.
export function flyPlane(u:Unit, units:Unit[], dt:number, unlimited:boolean) {
  const w=u.card.wing!, f=u.flight!, air=u.air!, order=u.order;
  const withdrawing=order?.onArrival==="withdraw";
  if (order) f.holding=false;
  if (withdrawing || f.fuel<=0) f.boost=false;
  if (!unlimited) f.fuel=Math.max(0,f.fuel-dt/(f.boost && w.burnEndurance ? w.burnEndurance : w.endurance));
  const mode=f.boost;
  const strike=order?.strike;
  const enemy=(v:Unit)=>v.team!==u.team && v.hp>0 && v.seen && !v.carrierId;
  const focus=order?.focus ?? u.priority;
  const target=focus ? units.find(v=>v.id===focus && enemy(v)) :
    ((!order && !f.holding) || order?.kind==="attack") && u.lock ? units.find(v=>v.id===u.lock!.id && enemy(v)) : undefined;
  f.target=target?.id;
  const turnRate=yaw(w,f.speed,mode);
  const radius=f.speed/Math.max(.001,turnRate);
  const point=strike ? approach(u,strike,radius) : order?.path[u.next];
  const destination=target?.pos ?? point;
  if (f.extend && (f.extend!==point || target || distance(u.pos,f.extend)>radius*2)) f.extend=undefined;
  let desired:number;
  if (destination) {
    f.orbit=undefined;
    desired=f.extend ? u.heading : bearing(u.pos,destination);
  } else {
    f.orbit ??= [u.pos[0]+radius*Math.cos(u.heading),u.pos[1]+radius*Math.sin(u.heading)];
    const error=distance(f.orbit,u.pos)-radius;
    desired=bearing(u.pos,f.orbit)-Math.PI/2+Math.atan2(error,radius);
  }
  const angle=wrap(desired-u.heading);
  const turn=clamp(angle,turnRate*dt);
  const bank=turnRate ? -turn/(turnRate*dt)*w.roll*rad : 0;
  f.bank+=(bank-f.bank)*(1-Math.exp(-dt*5));
  const goal=Math.abs(angle)>30*rad ? (mode?w.boostCorner:w.corner) : (mode?w.boost:w.cruise);
  const accel=goal>f.speed ? (mode?w.boostAcceleration:w.acceleration) : (mode?w.boostDeceleration:w.deceleration);
  f.speed+=clamp(goal-f.speed,accel*dt);
  const dz=height(w,air.mode)-air.height;
  const pitch=clamp(Math.atan2(dz,f.speed),w.pitch*rad);
  f.pitch+=clamp(pitch-f.pitch,w.pitch*rad*dt);
  const vertical=clamp(dz/dt,Math.abs(f.speed*Math.sin(f.pitch)));
  // Sample on simulation ticks so the wake is identical at all playback speeds.
  if (f.trail.length>=28) f.trail.shift();
  f.trail.push({p:u.pos,h:air.height});
  air.vertical=vertical;
  air.height+=vertical*dt;
  const speed=Math.sqrt(Math.max(0,f.speed*f.speed-vertical*vertical));
  const mid=u.heading+turn/2;
  u.heading=wrap(u.heading+turn);
  u.velocity=[Math.sin(mid)*speed,-Math.cos(mid)*speed];
  const old=u.pos;
  u.pos=[old[0]+u.velocity[0]*dt,old[1]+u.velocity[1]*dt];
  if (strike) {
    if(point && point===strike.stage && distance(u.pos,point)<radius && Math.abs(angle)>Math.PI/2) f.extend=point;
    return false;
  }
  if (!point || order?.force || target && (focus || order?.kind==="attack")) return false;
  // A point inside the minimum turning circle cannot be reached by pure
  // pursuit. Fly past it once and re-approach from a tangent.
  const range=distance(u.pos,point);
  if (range<=Math.max(1,f.speed*dt)) {
    if (withdrawing) u.pos=[...point];
    f.extend=undefined;
    return true;
  }
  if (range<radius*1.5 && Math.abs(angle)>Math.PI/2) f.extend=point;
  return false;
}
