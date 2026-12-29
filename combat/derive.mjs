// Optional offline catalogue refresh. Only the projected combat fields are
// needed by the preview. Neither source tables nor this script enter its bundle.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { createUnitCatalog, resolveUnit } from "../src/units.ts";
import siteConfig from "../vite.config.ts";
import { catalogSnapshot, configurations as loadouts, readCatalog } from "./catalog.ts";
const index = (rows) => new Map(rows.map((r) => [r.Id, r]));
const mid = (a, b) => (a + b) / 2;

// The public catalog merges rounds for identical range circles. Resolve the actual
// selected turret IDs here, including children but excluding alternative upgrades.
function turretSlots(option) {
  return Object.entries(option)
    .filter(([k, v]) => /^Turret[0-9]+Id$/.test(k) && v)
    .map(([, v]) => v);
}
function mountsFor(options, turrets, unit, uid, opts) {
  const installed = [...byUnit.turrets(uid)]
    .sort((a, b) => a.Order - b.Order)
    .map((t) => turrets.get(t.TurretId))
    .filter(Boolean);
  const defaults = installed.filter((t) => t.IsDefault);
  const touched = new Set(
    uid === unit.id
      ? (unit.mods ?? []).flatMap((m) => m.opts.flatMap((o) => turretSlots(options.get(o.id))))
      : [],
  );
  const chosen = new Set();
  function add(id) {
    if (chosen.has(id)) return;
    chosen.add(id);
    for (const t of installed) if (t.ParentTurretId === id) add(t.Id);
  }
  for (const t of defaults.length || touched.size ? defaults : installed) {
    if (!touched.has(t.Id) && !touched.has(t.ParentTurretId)) add(t.Id);
  }
  if (uid === unit.id) for (const opt of opts) for (const id of turretSlots(opt)) add(id);
  const pylons = new Map();
  if (unit.type === "Plane") for (const opt of opts) for (const id of turretSlots(opt))
    pylons.set(id,(pylons.get(id) ?? 0)+1);
  const weapons = new Map(), quantities = new Map();
  for (const id of chosen) {
    for (const w of [...byUnit.weapons(id)].sort((a, b) => a.Order - b.Order))
    {
      weapons.set(w.WeaponId, id + "/" + w.WeaponChannel);
      if (unit.type==="Plane") quantities.set(w.WeaponId,(quantities.get(w.WeaponId) ?? 0)+(pylons.get(id) ?? 1));
    }
  }
  const rounds = byUnit.ammo(uid).filter((x) => x.UnitId === uid && x.Quantity > 0);
  return [...weapons].flatMap(([id, channel]) =>
    rounds
      .filter((x) => x.WeaponId === id)
      .sort((a, b) => a.Order - b.Order)
      .map((r) => ({ ...r, channel, Quantity:r.Quantity*(quantities.get(id) ?? 1) })),
  );
}
const indirect = a => [20, 30, 40].includes(a.TrajectoryType) && a.MuzzleVelocity > 0 &&
  a.Id !== 466 && a.GroundRange > a.MinimalRange; // omit dedicated line charges

// Slot order is part of the encoding. Default is index zero in every slot.
function* configurations(unit, slots, i=0, mods={}) {
  if (i===slots.length) {
    yield { ...resolveUnit(unit,mods), selected:mods };
    return;
  }
  const [slot,,...alternatives]=slots[i];
  yield* configurations(unit,slots,i+1,mods);
  for (const id of alternatives)
    yield* configurations(unit,slots,i+1,{...mods,[slot]:id});
}

const dir=process.argv[2];
if (!dir) throw Error("请指定包含 database.json 和 manifest.json 的本机数据目录");
const read = file=>JSON.parse(readFileSync(resolve(dir,file),"utf8"));
const source=readFileSync(new URL("../public/units.json",import.meta.url));
const catalog=JSON.parse(source);
if (read("manifest.json").game_version!==catalog.gameVersion) throw Error("单位目录和数据版本不一致");
const db=read("database.json");
function rows(table,key="UnitId") {
  const groups=Map.groupBy(table,row=>row[key]);
  return id=>groups.get(id)??[];
}
const byUnit={
  armor:rows(db.UnitArmors),members:rows(db.SquadMembers),abilities:rows(db.UnitAbilities),
  drives:rows(db.UnitPropulsions),turrets:rows(db.TurretUnits),ammo:rows(db.WeaponAmmunitions),
  weapons:rows(db.TurretWeapons,"TurretId"),
};
const options = index(db.Options),
  mobility = index(db.Mobility),
  turrets = index(db.Turrets),
  armor = index(db.Armors),
  ammo = index(db.Ammunitions),
  weapons = index(db.Weapons),
  profiles = index(db.Units),
  abilities = index(db.Abilities);

function makeCard(u) {
  const infantry = u.type === "Infantry";
  const helicopter = u.type === "Helicopter";
  const plane = u.type === "Plane";
  if (u.hidden || (!plane && !infantry && !helicopter && u.type !== "Vehicle") ||
      !u.arm || (plane ? u.speed[0] : Math.min(...u.speed)) <= 0) return;
  const opts = (u.mods ?? []).map((m) => options.get(u.selected[m.id] ?? m.def));
  if (opts.some(o=>!o)) throw Error("缺少改装选项 · " + u.name);
  const uid = opts.find((o) => o.ReplaceUnitId)?.ReplaceUnitId || u.id;
  const armors = byUnit.armor(uid).map((x) => armor.get(x.ArmorId));
  const plate =
    armor.get(opts.findLast((o) => o.ArmorId)?.ArmorId) || armors.find((x) => x.IsDefault) || armors[0];
  if (
    !plate ||
    u.arm[0] !== plate.MaxHealthPoints ||
    u.arm[1] !== plate.KinArmorFront ||
    u.arm[2] !== plate.HeatArmorFront
  )
    return;
  const roster = infantry
    ? byUnit.members(uid).map((m) => ({
        priority: m.DeathPriority,
        primary: m.PrimaryWeaponId,
        special: m.SpecialWeaponId,
      }))
    : undefined;
  if (infantry && (!roster.length || !plate.ArmorValue)) return;
  const mounts = infantry
    ? byUnit.ammo(uid).filter(
        (m) =>
          m.UnitId === uid &&
          m.Quantity > 0 &&
          roster.some((s) => s.primary === m.WeaponId || s.special === m.WeaponId),
      )
    : mountsFor(options, turrets, u, uid, opts);
  const guns = [], unsupported = new Set();
  for (const mount of mounts) {
    const w = weapons.get(mount.WeaponId),
      a = ammo.get(mount.AmmunitionId);
    if (!w || !a || a.Damage <= 0) continue;
    const round=(a.HUDName || a.Name).trim();
    if (![1,2].includes(a.ArmorTargeted)) { unsupported.add(round); continue; }
    const artillery = indirect(a) && w.ShortGroundAttackBurst > 0;
    const strike = plane && [400,410,200].includes(a.TrajectoryType);
    const missile = a.TrajectoryType === 110 && ([10, 50, 100].includes(a.Seeker) || plane && a.Seeker===200) &&
      a.RotationSpeed > 0 && a.MaxSpeed > 0 && a.BurnTime > 0;
    const direct = a.TrajectoryType === 10 && a.MuzzleVelocity > 0 && !a.Seeker &&
      (plane || !(a.TopArmorAttack || a.IsTopArmorArmorAttack) || (infantry && [522, 550].includes(a.Id)));
    if (!strike && !artillery && ((!direct && !missile) ||
        (!(a.GroundRange > 0 && (a.TargetType & 6)) &&
         !(a.LowAltRange > 0 && (a.TargetType & 8)) &&
         !(a.HighAltRange > 0 && (a.TargetType & 16))))) {
      unsupported.add(round);
      continue;
    }
    const timing = {
      aim: [a.AimTimeMinOverride || w.AimTimeMin, a.AimTimeMaxOverride || w.AimTimeMax],
      burst: [w.ShotsPerBurstMin, w.ShotsPerBurstMax],
      interval: [w.TimeBetweenBurstsMin, w.TimeBetweenBurstsMax],
      reload: [w.MagazineReloadTimeMin, w.MagazineReloadTimeMax],
    };
    const users = roster?.filter((s) => s.primary === w.Id || s.special === w.Id).length ?? 1;
    guns.push({
      refill: { cost: a.SupplyCost, seconds: a.ResupplyTime },
      cqc: w.CQC, radius: a.HealthAOERadius, stressRadius: a.StressAOERadius,
      noFalloff: a.NoDamageFalloff, overpressure: a.OverpressureRadius,
      topAttack: a.TopArmorAttack || (!missile && a.IsTopArmorArmorAttack),
      ignoreCover: a.IgnoreCover,
      ...(strike ? { payload: {
        kind:w.Type===162?"guided":w.Type===161?"drag":w.Type===160?"bomb":"cruise",
        airburst:a.Airburst,
        ...(a.TrajectoryType===200 ? { cruise:{
          diveAngle:a.LoftAngle, clearance:a.LoftHeight,
          kind:200, velocity:a.MuzzleVelocity, top:a.MaxSpeed, accel:a.Acceleration, burn:a.BurnTime,
          ignition:a.MainEngineIgnitionDelay, guidance:a.AimStartDelay, turn:a.RotationSpeed, margin:a.LaunchMarginAngle,
        }} : {}),
      }} : {}),
      ...(plane && !strike && a.GroundRange && ((a.TargetType & 1) || missile && (a.TargetType & 38)) && a.Seeker!==200 && !a.StripingIgnore
        ? { strafe:true } : {}),
      ...(a.TargetType & 768 ? { defenseRange: {
        cruise:a.NonSeadProjectileRangeOverride || a.LowAltRange,
        radar:a.SeadProjectileRangeOverride || a.LowAltRange,
      }} : {}),
      ...(artillery ? { artillery: {
        kind: a.TrajectoryType, ammo: a.GenerateSmoke ? "smoke" : a.LaserGuided ? "guided" : "he",
        short: w.ShortGroundAttackBurst, normal: w.NormalGroundAttackBurst, long: w.LongGroundAttackBurst,
        maximum: a.MaxSpeed, acceleration: a.Acceleration, burn: a.BurnTime, airburst: a.Airburst,
        ...(a.GenerateSmoke ? { screen: { radius: a.SmokeRadius, duration: a.SmokeDuration } } : {}),
      } } : {}),
      ...((infantry && [522, 550].includes(a.Id)) || ((artillery || strike) && a.DamageOverTimeDuration) ? {
        fire: { duration: a.DamageOverTimeDuration, hp: a.HealthAOERadius, stress: a.StressAOERadius },
      } : {}),
      targets: a.TargetType, channel: mount.channel, critical: a.CriticMultiplier,
      weaponId: w.Id,
      ammoId: a.Id,
      name: (w.HUDName || w.Name).trim(),
      ammo: (a.HUDName || a.Name).trim(),
      range: a.GroundRange,
      highRange: a.HighAltRange, lowRange: a.LowAltRange, referenceRange: a.GroundRange || a.LowAltRange || a.HighAltRange,
      radarOnly: w.IsRadarDependent,
      ...(a.CanBeIntercepted ? { interceptable: true } : {}),
      ...(a.LaserGuided ? { laser: { cone: a.SeekerAngle, turn: a.RotationSpeed,
        acquire: a.MaxSeekerDistance, reacquire: a.CanReaquire } } : {}),
      ...(missile ? { guidance: {
        seeker: a.Seeker, cone: a.SeekerAngle, acquire: a.MaxSeekerDistance, reacquire: a.CanReaquire,
        acceleration: a.Acceleration, maximum: a.MaxSpeed, burn: a.BurnTime,
        ignition: a.MainEngineIgnitionDelay, delay: a.AimStartDelay, turn: a.RotationSpeed,
        beforeIgnition: a.PreEgnitionRotationSpeed, vertical: w.IsVerticalLauncher,
        loft: a.LoftAngle, loftHeight: a.LoftHeight, overfly: a.OverflyHeight, fuse: a.RadioFuseDistance,
        preventReload: a.PreventReloadWhileTracked, perTarget: w.SimultaneousTracking, targets: w.MultiTargetTracking,
      }} : {}),
      min: a.MinimalRange,
      speed: a.MuzzleVelocity,
      pen: a.PenetrationAtMinRange,
      far: a.PenetrationAtGroundRange,
      kind: a.ArmorTargeted,
      damage: a.Damage,
      stress: a.StressDamage,
      horizontal: a.DispersionHorizontalRadius,
      vertical: a.DispersionVerticalRadius,
      floor: a.DispersionMinimal,
      timing,
      autoLoaded: w.AutoLoaded,
      flash: w.FlashPerShot,
      aim: mid(...timing.aim),
      ...(plane ? { arcDegrees: a.GroundRange && a.LaunchMarginAngle ? a.LaunchMarginAngle :
        missile ? a.SeekerAngle/2 : turrets.get(Number(mount.channel?.split("/")[0]))?.RightHorizontalAngle } : {}),
      moving: w.CanShootOnTheMove,
      mag: w.MagazineSize || mount.Quantity,
      quantity: mount.Quantity * users,
      burst: Math.max(1, Math.round(mid(...timing.burst))),
      reload: mid(...timing.reload),
      interval: mid(...timing.interval),
      gap: w.TimeBetweenShotsInBurst,
    });
  }
  const profile = profiles.get(uid);
  const defaults = byUnit.abilities(uid).filter(a => abilities.get(a.AbilityId)?.IsDefault);
  const active = [...opts.flatMap(o => [o.Ability1Id, o.Ability2Id, o.Ability3Id]),
    ...defaults.map(a => a.AbilityId)].map(id => abilities.get(id)).filter(Boolean);
  const sprint = active.find(a => a.IsInfantrySprint);
  const smoke = active.find(a => a.IsSmoke);
  const support = active.find(a => a.IsResupplyAbility);
  const screen = smoke && ammo.get(smoke.SmokeAmmunitionId);
  const drives = byUnit.drives(uid).map((p) => mobility.get(p.MobilityId));
  const drive =
    mobility.get(opts.findLast((o) => o.MobilityId)?.MobilityId) ??
    drives.find((m) => m?.IsDefault) ??
    drives[0];
  const cm = active.find(a => a.IsDecoy) ?? active.find(a => a.ECMAccuracyMultiplier > 0 && a.ECMAccuracyMultiplier < 1);
  const radar = active.find(a => a.IsRadar);
  const aps = active.find(a => a.IsAPS);
  const designator = active.find(a => a.IsLaserDesignator);
  const preset = plane && db.PlaneFlyPresets.find(p => p.Id === drive?.FlyPresetId);
  if (plane && !preset) return;

  if (!plane && !infantry && ((!helicopter && !drive?.MaxSpeedReverse) || !drive?.TurnRate)) throw Error("缺少机动数据 · " + u.name);
  const card = {
    ...(aps ? { aps: { scale: aps.APSHitboxProportion, count: aps.APSQuantity,
      cooldown: aps.APSCooldown, refill: { cost: aps.APSSupplyCost, seconds: aps.APSResupplyTime } } } : {}),
    ...(designator ? { designator: { range: designator.LaserMaxRange, moving: designator.LaserUsableInMove } } : {}),
    ...(cm ? { defense: { ecm: cm.ECMAccuracyMultiplier, count: cm.DecoyQuantity,
      duration: cm.DecoyDuration, cooldown: cm.DecoyCooldown, multiplier: cm.DecoyAccuracyMultiplier,
      refill: { cost: cm.DecoySupplyCost, seconds: cm.DecoyResupplyTime } } } : {}),
    ...(radar ? { radar: { optics: radar.RadarLowAltOpticsModifier, range: radar.RadarLowAltWeaponRangeModifier,
      delay: radar.RadarSwitchCooldown, stationary: radar.IsRadarStatic,
      highOptics: radar.RadarHighAltOpticsModifier, highRange: radar.RadarHighAltWeaponRangeModifier } } : {}),
    ...(helicopter ? { rotor: { acceleration: drive.Acceleration, agility: drive.Agility, climb: drive.ClimbRate } } : {}),
    ...(plane ? { wing: {
      min:preset.MinSpeed, cruise:preset.MaxSpeed, corner:preset.CornerSpeed, boost:preset.AfterburnSpeed,
      boostCorner:preset.AfterburnCornerSpeed, yawMin:preset.MinSpeedYaw, yaw:preset.MaxSpeedYaw,
      yawCorner:preset.CornerSpeedYaw, yawBoost:preset.AfterburnYaw, yawBoostCorner:preset.CornerAfterburnSpeedYaw,
      acceleration:preset.Acceleration, boostAcceleration:preset.AfterburnerAcceleration,
      deceleration:preset.Deceleration, boostDeceleration:preset.AfterburnerDeceleration,
      pitch:preset.MaxSpeedPitch, roll:preset.MaxRoll, low:preset.LowAltitudeIsDefault,
      offset:preset.OverrideAltitude ? 300*preset.OverrideAltitideRatio : 0,
      altitude:drive.IsChangeAltitude, afterburner:drive.IsAfterburner, endurance:drive.LoiteringTime,
      burnEndurance:drive.AfterBurningLoiteringTime,
    }} : {}),
    seats: plane ? 0 : profile.InfantrySlots,
    freightCapacity: plane ? 0 : drive?.HeavyLiftWeight ?? 0,
    support: support && { points: support.ResupplyPoints, radius: support.ResupplyRadius,
      pointCost: support.SupplyPointCost, moving: support.CanWorkOnMove, targets: support.SupplyTargetsMask, heal: support.CanHeal,
      repair: support.CanRepair, ammo: support.CanResupply, self: support.CanSelfSupply },
    upkeep: profile.UpkeepMultiplier,
    refundTime: profile.TimeModifierRefund + opts.reduce((n, o) => n + o.TimeModifierRefund, 0),
    respawnTime: profile.TimeModifierResurrect + opts.reduce((n, o) => n + o.TimeModifierResurrect, 0),
    sprint: sprint && { duration: sprint.SprintDuration, cooldown: sprint.SprintCooldown },
    smoke: screen && { duration: screen.SmokeDuration, radius: screen.SmokeRadius,
      refill: { cost: screen.SupplyCost, seconds: screen.ResupplyTime },
      quantity: smoke.SmokeAmmunitionQuantity, cooldown: smoke.SmokeCooldown },
    id: u.id,
    name: u.name,
    nation: u.nation,
    cost: u.cost,
    speed: u.speed,
    reverseSpeed: infantry ? u.speed[1] : drive.MaxSpeedReverse,
    turnRate: infantry ? 360 : drive.TurnRate,
    ...(infantry ? { roster } : !helicopter && !plane ? { acceleration: drive.Acceleration } : {}),
    optics: u.vision[0], lowOptics: u.vision[1], highOptics:u.vision[2],
    stealth: u.stealth,
    hp: u.arm[0],
    maxStress: profile.MaxStress,
    height: profile.Height,
    width: profile.Width,
    length: profile.Length,
    armor: ["Front", "Sides", "Rear", "Top"].map((face) => [plate["KinArmor" + face], plate["HeatArmor" + face]]),
    uniform: plate.ArmorValue,
    guns,
    ...(unsupported.size ? {unsupported:[...unsupported]} : {}),
  };
  return card;
}

const guns=[], weaponIndex=new Map();
function gunIndex(g) {
  const key=JSON.stringify(g);
  if (!weaponIndex.has(key)) {
    weaponIndex.set(key,guns.length);
    guns.push(g);
  }
  return weaponIndex.get(key);
}
const units=[];
let count=0, rejected=0;
for (const unit of catalog.units) {
  if (unit.hidden) continue;
  const slots=(unit.mods??[]).map(m=>[m.id,m.def,...m.opts.filter(o=>o.id!==m.def).map(o=>o.id)]);
  let base;
  const rows=[], variants=[], indices=new Map();
  for (const config of configurations(unit,slots)) {
    const card=makeCard(config);
    if (!card) {
      if (++rejected<8) console.error("跳过",unit.name,config.selected);
      rows.push(-1);
      continue;
    }
    count++;
    card.guns=card.guns.map(gunIndex);
    base??=card;
    const patch={};
    for (const k of Object.keys({...base,...card}))
      if (JSON.stringify(base[k])!==JSON.stringify(card[k])) patch[k]=card[k]??null;
    const key=JSON.stringify(patch);
    if (!indices.has(key)) {
      indices.set(key,variants.length);
      variants.push(patch);
    }
    rows.push(indices.get(key));
  }
  if (!base || rows[0]!==0) throw Error("缺少默认配置 "+unit.name);
  units.push({base,slots,rows,variants});
}
if(rejected) throw Error("存在无法生成的配置 "+rejected);
const digest = value => createHash("sha256").update(value).digest("hex");
const sha256 = digest(source);
const payload = JSON.stringify({sha256,guns,units}) + "\n";
// Confirm the encoded rows against the actual catalogue before pinning this
// combination. No build or browser path auto-approves a new rules revision.
const snapshot = createUnitCatalog(catalog);
const cards = readCatalog(JSON.parse(payload), snapshot);
let verified = 0;
for (const base of cards.values()) for (const _ of loadouts(base)) verified++;
if (verified !== count) throw Error("推演配置数量不匹配");
const { schema, channel, gameVersion, rulesId, rulesRevision } = JSON.parse(siteConfig().define.__SITE_ENVIRONMENT__);
const record = {
  schema, channel, gameVersion, rulesId, rulesRevision,
  unitsSha256: sha256, catalogSha256: digest(catalogSnapshot(snapshot)), cardsSha256: digest(payload),
};
writeFileSync(new URL("./data/cards.json",import.meta.url), payload);
writeFileSync(new URL("./data/cards-source.json",import.meta.url), JSON.stringify(record, null, 2) + "\n");
console.log({units:units.length,guns:guns.length,count});
