// A frame has a fixed order on the wire. Keys and all human-readable labels
// come from this client. Never spread a network object into a live model.
import type { Point } from "../src/route";
import type { BuildingHit } from "../src/buildings";
import type { Card, Order } from "./engine/engagement";
import type { FireMission } from "./commands";

export function check(value: unknown): asserts value {
  if (!value) throw Error("无效的推演画面");
}
type Codec<T> = { write(x: T): unknown; read(x: unknown): T };
function scalar<T>(read: Codec<T>["read"]): Codec<T> {
  return { write: v => v, read };
}
function maybe<T>(field: Codec<T>): Codec<T | undefined> {
  return { write: x => x == null ? null : field.write(x), read: v => v === null ? undefined : field.read(v) };
}
function list<T>(field: Codec<T>, limit: number): Codec<T[]> {
  return {
    write: items => items.map(v => field.write(v)),
    read(v) {
      check(Array.isArray(v) && v.length <= limit);
      return Array.from(v, item => field.read(item));
    },
  };
}
type OptionalFields<T> = Partial<T> & Pick<T, {
  [K in keyof T]: undefined extends T[K] ? never : K
}[keyof T]>;
function row<T extends Record<string, unknown>>(fields: { [K in keyof T]: Codec<T[K]> }): Codec<OptionalFields<T>> {
  const keys = Object.keys(fields);
  return {
    write: value => keys.map(k => fields[k].write(value[k] as T[string])),
    read(v) {
      check(Array.isArray(v) && v.length === keys.length);
      const out: Record<string, unknown> = {};
      for (let i=0; i<keys.length; i++) out[keys[i]] = fields[keys[i]].read(v[i]);
      return out as OptionalFields<T>;
    },
  };
}
function pick<T extends string>(...allowed: T[]): Codec<T> {
  return {
    write: x => allowed.indexOf(x),
    read(v) {
      check(typeof v === "number" && Number.isInteger(v) && v >= 0 && v < allowed.length);
      return allowed[v];
    },
  };
}
const num = scalar<number>(v => {
  check(typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e9);
  return v;
});
const int = scalar<number>(v => {
  check(typeof v === "number" && Number.isSafeInteger(v) && v >= 0);
  return v;
});
const bool = scalar<boolean>(v => { check(typeof v === "boolean"); return v; });
const id = scalar<string>(v => {
  check(typeof v === "string" && /^[\p{L}\d._:/@+ -]{1,160}$/u.test(v) && !Object.hasOwn(Object.prototype,v));
  return v;
});
const target: Codec<string> = { write: x => x, read: v => v === "" ? "" : id.read(v) };
const timestamp: Codec<number> = {
  write: v => v === -Infinity ? null : v,
  read: v => v === null ? -Infinity : num.read(v),
};
function vector<T extends number[]>(length: T["length"], scale?: number): Codec<T> {
  return {
    write: v => scale ? v.map(n => Math.round(n * scale) / scale) : v.slice(),
    read(v) {
      check(Array.isArray(v) && v.length === length);
      return Array.from(v, n => num.read(n)) as T;
    },
  };
}
const point = vector<Point>(2), center = vector<[number,number,number]>(3,100);
const team = pick("A","B"), mode = pick("low","high");
const card: Codec<Pick<Card,"id"|"mods">> = {
  write: c => [c.id, Object.entries(c.mods ?? {}).map(([key,v]) => [Number(key), v])],
  read(v) {
    check(Array.isArray(v) && v.length === 2);
    const pairs = list(vector<[number,number]>(2),32).read(v[1]);
    return { id: int.read(v[0]), mods: pairs.length ? Object.fromEntries(pairs) : undefined };
  },
};
const aim = row({ id:target, gun:int, ready:num, fired:maybe(int) });
const waiting = pick<string>("各武器已关闭","冲刺中无法瞄准","弹药耗尽","未发现目标","无目标在射程内",
  "射界受阻","目标在射界外","需停车射击","预计无法击穿","停火","楼内争夺","炮击","强制射击");
const missionFields = row({
  ammo:pick("he","smoke","guided"), duration:pick("short","normal","long"), ammoId:maybe(int),
  mode:maybe(pick("point","line","creeping")), end:maybe(point), radius:maybe(num),
});
const mission: Codec<FireMission> = {
  write: m => missionFields.write(m),
  read(v) {
    const m = missionFields.read(v);
    if (m.mode === "line" || m.mode === "creeping") {
      check(m.end && m.radius === undefined);
      return { ...m, mode:m.mode, end:m.end, radius:undefined };
    }
    check(!m.end);
    return { ...m, mode:m.mode, end:undefined };
  },
};
const designation: Codec<{id:string} | {point:Point}> = {
  write: x => "id" in x ? x.id : point.write(x.point),
  read: v => typeof v === "string" ? {id:id.read(v)} : {point:point.read(v)},
};
const unload: Codec<"here" | Point> = {
  write: x => x === "here" ? x : point.write(x),
  read: v => v === "here" ? v : point.read(v),
};

export function mirrorSchema(building: (p: Point) => BuildingHit | null) {
  // A station may sit over overlapping geometry. Use local footprints only
  // on an index match; retain its actual observation point and slot count.
  const station = row({ idx:int, x:num, y:num, standH:num, eye:num, cap:num });
  const house: Codec<BuildingHit> = {
    write: b => station.write(b),
    read(v) {
      const b = station.read(v), local = building([b.x,b.y]);
      return local?.idx === b.idx ? { ...local, ...b } : {
        ...b, top:b.standH, intactH:b.standH, ruinH:0, intactEye:b.eye, ruinEye:0, intactCap:b.cap, ruinCap:0,
        dur:0, dist:0, name:"", enterable:true, ruinEnterable:false, canEnterNow:true,
        gameDestructible:false, destroyed:false, footprints:[],
      };
    },
  };
  const site = row({
    point, height:num, radius:maybe(num), building:maybe(house), mission:maybe(mission),
    pending:maybe(list(aim,128)),
  });
  const strike = row({
    mode:pick("strafe","bomb","precision"), start:point, end:point, axis:point, length:num,
    low:bool, remaining:num, stage:maybe(point), aligned:maybe(bool), egress:maybe(point), aiming:maybe(num),
    progress:maybe(num), racks:list(row({ index:int, count:num, fired:num, ready:maybe(num) }),128),
  });
  const orderFields = row({
    kind:pick("move","attack","fast","reverse"), path:list(vector<Point>(2,100),4096),
    focus:maybe(id), stationary:maybe(bool), facing:maybe(num), embark:maybe(id),
    onArrival:maybe(pick("unload","deliver","withdraw","unloadAll")), unloadAt:maybe(unload),
    unloadBuilding:maybe(house), strike:maybe(strike), force:maybe(site), approach:maybe(site),
  });
  const order: Codec<Order> = {
    write: o => orderFields.write(o),
    read(v) {
      const o = orderFields.read(v);
      const restore = (s: typeof o.force) => s && ({ ...s, pending:s.pending?.map(a=>({...a,crew:[]})) });
      return { ...o, force:restore(o.force), approach:restore(o.approach) };
    },
  };
  const counters = { count:num, ready:num };
  const state = row({
    id, team, card, pos:point, heading:num, velocity:point, hp:num, seen:bool, carrierId:maybe(id),
    pressure:num, pressureBand:int, lastHit:timestamp, lastFire:timestamp, flash:num, exitRemaining:maybe(num),
    order:maybe(order), queue:maybe(list(order,128)), next:int, routing:maybe(bool), turnTo:maybe(num),
    priority:maybe(id), waiting:maybe(waiting), designation:maybe(designation),
    weaponsOff:maybe(bool), returnFire:maybe(bool), disabled:maybe(list(num,128)), lock:maybe(aim),
    ammo:list(num,128), lastGun:num, shots:num, contacts:num, misses:num, kills:num,
    supply:num, freight:num, radar:maybe(bool), radarPending:maybe(bool), radarReady:num,
    sprintEnd:num, sprintReady:num, smokeReady:num, smokeLeft:num, aps:maybe(row(counters)),
    cm:maybe(row({ ...counters, automatic:bool, until:list(num,512), since:maybe(num) })),
    air:maybe(row({ mode, height:num, vertical:num, acceleration:point, boarding:bool })),
    flight:maybe(row({
      speed:num, fuel:num, boost:bool, bank:num, pitch:num, target:maybe(id),
      holding:maybe(bool), freeEntry:maybe(bool), orbit:maybe(point), extend:maybe(point),
      trail:list(row({p:vector<Point>(2,100),h:num}),32),
    })),
  });
  const unit = row({
    state, men:maybe(int), levels:maybe(vector<[number,number,number,number]>(4)),
    timers:list(row({ reloaded:num, nextShot:num }),128), inside:maybe(house),
    goals:list(maybe(house),129),
  });
  const shot = row({
    from:id, to:target, start:num, origin:point, velocity:point, climb:num, gravity:num, altitude:num, duration:num,
    gun:row({ weaponId:num, ammoId:num }),
    missile:maybe(row({ pos:center, trail:maybe(list(center,12)), lost:num, launched:num, launchDistance:num,
      origin:center, direction:center, speed:num, powered:num, terminal:bool, loft:num, last:center })),
    drop:maybe(row({ pos:center, trail:list(center,12), age:num, speed:point, vertical:num })),
  });
  const event = row({
    time:num, kind:pick("airIntercept","impact","intercept","laser","reacquire","lostLock","spot","lost","fire",
      "hit","miss","blocked","kill","arrival","bounce","late"), who:id, to:maybe(target), point, designator:maybe(id),
    roundId:maybe(num), face:maybe(num), blast:maybe(num), muzzle:maybe(vector<[number,number,number,number]>(4)),
    loss:maybe(row({ team, pos:point, spotted:bool })),
  });
  return row({
    version:int, epoch:int, running:bool, freeAir:bool, time:num, units:list(unit,1024), shots:list(shot,2048),
    events:list(row({ index:int, event, ammoId:maybe(num) }),1500),
    fires:list(row({ point, height:num, start:num, elapsed:num, source:row({id}), gun:row({weaponId:num,ammoId:num}) }),512),
    smoke:list(row({x:num,y:num,r:num,end:num}),512),
    depots:list(row({id,team,pos:point,points:num,radius:num}),1024),
    active:list(row({id,source:id}),1024),
    pending:list(row({id,team,entry:id,card,cost:num,due:num,passengers:maybe(list(card,128)),freight:maybe(num)}),1024),
  });
}
