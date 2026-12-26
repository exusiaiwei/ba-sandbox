#!/usr/bin/env python3
"""把 Freedom Arrow 实际生效的单位数据编译成仅 FA 回放按需读取的 public/fa/units.json。

Freedom Arrow 的 `.bamod` 以 24 张常量表补丁原版数据库。游戏运行时，
插件把补丁应用到内存并写出 `runtime-receipt.json`：既有行记录改动的字段，
新增行记录全部字段，`field == "(row)"` 的 edit 表示删除该行。

用法（路径按本机实际位置传入）：

  python -X utf8 scripts/build_freedom_arrow.py \
    --vanilla <原版解密快照目录> \
    --receipt <游戏目录>/UserData/FreedomArrow/runtime-receipt.json

原版快照可用 Freedom Arrow 上游 `pipeline decrypt` 从
    BrokenArrow_Data/data.unity3d 只读解出。脚本只写临时目录和 public/fa/units.json，不改动原版 public/units.json。
旧版中文选项名保存在 scripts/freedom_arrow_i18n.json；模组新增选项保留其 HUD 原名。
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import importlib.util
import json
import pathlib
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
REPO = HERE.parent
RAW_TO_DB = {
    "Units": "Units", "AbilitiesJson": "Abilities", "AmmunitionsJson": "Ammunitions",
    "ArmorsJson": "Armors", "MobilityJson": "Mobility", "FlyPresetsJson": "PlaneFlyPresets",
    "UnitPropulsionsJson": "UnitPropulsions", "CountriesJson": "Countries", "TurretsJson": "Turrets",
    "TurretUnitsJson": "TurretUnits", "WeaponsJson": "Weapons", "TurretWeaponsJson": "TurretWeapons",
    "WeaponAmmunitionsJson": "WeaponAmmunitions", "SensorUnitsJson": "SensorUnits",
    "SensorsJson": "Sensors", "SquadMembersJson": "SquadMembers", "SquadWeaponsJson": "SquadWeapons",
    "ModificationsJson": "Modifications", "OptionsJson": "Options", "UnitArmorsJson": "UnitArmors",
    "SpecializationAvailabilitiesJson": "SpecializationAvailabilities",
    "SpecializationsJson": "Specializations", "TransportAvailabilitiesJson": "TransportAvailabilities",
    "UnitAbilitiesJson": "UnitAbilities",
}
GAME_VERSION = "1.5.0.2"
MOD_VERSION = "0.9.15"


def materialize(vanilla: pathlib.Path, receipt: pathlib.Path, dest: pathlib.Path) -> dict[str, int]:
    """把运行回执回放到原版表，返回最终每张表的行数。"""
    record = json.loads(receipt.read_text(encoding="utf-8-sig"))
    if record.get("package") != "freedomarrow.gameplay" or record.get("version") != MOD_VERSION:
        raise ValueError(f"需要 Freedom Arrow {MOD_VERSION} 的回执与同版运行配置")
    changes = record["changes"]
    by: dict[str, dict[str, list[dict]]] = collections.defaultdict(lambda: collections.defaultdict(list))
    for change in changes:
        by[change["table"]][str(change["id"])].append(change)
    counts: dict[str, int] = {}
    for raw_name in RAW_TO_DB:
        rows = json.loads((vanilla / f"{raw_name}.json").read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            raise ValueError(f"{raw_name} 不是行列表")
        index = {str(row["Id"]): row for row in rows}
        for rid, fields in by[raw_name].items():
            actions = {c["action"] for c in fields}
            if actions == {"add_row"}:
                if rid in index:
                    raise ValueError(f"{raw_name} 新增行 {rid} 与基线冲突")
                row = {"Id": int(rid)}
                for c in fields:
                    row[c["field"]] = c["after"]
                if rows and set(row) - set(rows[0]):
                    raise ValueError(f"{raw_name} {rid} 出现基线没有的字段：{set(row) - set(rows[0])}")
                rows.append(row)
                index[rid] = row
            elif actions == {"edit"}:
                row = index.get(rid)
                if row is None:
                    raise ValueError(f"{raw_name} 要修改的行 {rid} 不在基线中")
                if any(c["field"] == "(row)" for c in fields):
                    if len(fields) != 1:
                        raise ValueError(f"{raw_name} {rid} 删除标记与字段修改混用")
                    row["__delete__"] = True
                    continue
                for c in fields:
                    if c["field"] not in row:
                        raise ValueError(f"{raw_name} {rid} 没有字段 {c['field']}")
                    if row[c["field"]] != c["before"]:
                        raise ValueError(f"{raw_name} {rid}.{c['field']} 基线值与回执 before 不一致")
                    row[c["field"]] = c["after"]
            else:
                raise ValueError(f"{raw_name} {rid} 出现未知 action：{actions}")
        rows = [row for row in rows if not row.pop("__delete__", False)]
        (dest / f"{raw_name}.json").write_text(
            json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        counts[raw_name] = len(rows)
    return counts


def replay_mechanics(db: dict, config: pathlib.Path) -> dict:
    """回放只需能由单位、改装和弹药 ID 反查的有效参数。"""
    def read(name):
        return json.loads((config / name).read_text(encoding="utf-8-sig"))

    detection = read("detection-config.json")
    heli = read("helicopter-range.json")
    conquest = read("../FAConquestPrototype/settings.json")
    # 多个剧本使用同一组区域 UID 和权重，旧版剧本可按完整 UID 集合匹配。
    weights = []
    scenarios = {}
    for name, zones in conquest["MapZoneWeights"].items():
        if zones not in weights:
            weights.append(zones)
        scenarios[name] = weights.index(zones)
    weapons = {w["Id"]: w for w in db["Weapons"]}
    ammo = {a["Id"]: a for a in db["Ammunitions"]}
    abilities = {a["Id"]: a for a in db["Abilities"]}
    # 同一弹种可能在不同底盘上有不同开火特征，不能从 UI 去重后的武器列表反推。
    flash = collections.defaultdict(dict)
    for row in db["WeaponAmmunitions"]:
        aid, uid = row["AmmunitionId"], row["UnitId"]
        value = weapons[row["WeaponId"]]["FlashPerShot"]
        if flash[aid].setdefault(uid, value) != value:
            raise ValueError(f"单位 {uid} 弹药 {aid} 存在多种闪光值")
    flash_by_ammo = {aid: next(iter(rows.values())) if len(set(rows.values())) == 1 else rows
                     for aid, rows in flash.items()}

    # 早期 JRVG-1 回放仍发送 2009951，现表仅保留同一门炮的 2009953 挂载。
    if 2009951 not in flash_by_ammo and ammo[2009951]["Name"] == ammo[2009953]["Name"]:
        flash_by_ammo[2009951] = {952: weapons[2009947]["FlashPerShot"]}

    def equipment(ids):
        result = {}
        for key in ids:
            ab = abilities[key]
            if ab["IsSmoke"]:
                result["smoke"] = ab["SmokeAmmunitionId"]
                result["smokeCount"] = ab["SmokeAmmunitionQuantity"]
            if ab["IsAPS"]:
                result["aps"] = ab["APSQuantity"]
            if ab["IsRadar"]:
                result["radar"] = key
            if ab["IsDecoy"] and ab["DecoyQuantity"]:
                result["flares"] = ab["DecoyQuantity"]
                result["flareDurationMs"] = round(ab["DecoyDuration"] * 1000)
        return result

    by_unit = collections.defaultdict(list)
    for row in db["UnitAbilities"]:
        if abilities[row["AbilityId"]]["IsDefault"]:
            by_unit[row["UnitId"]].append(row["AbilityId"])
    mod_units = {m["Id"]: m["UnitId"] for m in db["Modifications"]}
    controlled = collections.defaultdict(set)
    by_option = {}
    slot_size = collections.Counter(o["ModificationId"] for o in db["Options"])
    for opt in db["Options"]:
        ids = [opt[k] for k in ("Ability1Id", "Ability2Id", "Ability3Id") if opt.get(k)]
        uid = mod_units[opt["ModificationId"]]
        if slot_size[opt["ModificationId"]] == 1:
            # 编译器省略单选槽，唯一选项仍贡献能力。
            by_unit[uid].extend(ids)
        else:
            controlled[uid].update(ids)
        if opt.get("ReplaceUnitId"):
            by_option[opt["Id"]] = {"replacement": opt["ReplaceUnitId"]}
        elif item := equipment(ids):
            by_option[opt["Id"]] = item
    fixed = {uid: equipment(k for k in ids if k not in controlled[uid]) for uid, ids in by_unit.items()}
    radar = {aid: {"optics": [r["lowAltOptics"], r["highAltOptics"], r["helicopterOpticsMultiplier"]],
                   "range": [r["lowAltRange"], r["highAltRange"], r["helicopterRangeMultiplier"]]}
             for r in heli["radar"] for aid in r["abilities"]}
    return {
        "conquest": {
            "weights": weights, "scenarios": scenarios,
            "scoring": conquest["Scoring"], "contested": conquest["Contested"], "ending": conquest["Ending"],
            "defaultZoneWeight": conquest["DefaultZoneWeight"], "mapScoreLimits": conquest.get("MapScoreLimits", {}),
            "deploySeconds": conquest["OnlineDeploySeconds"], "tickSeconds": conquest["TickSeconds"],
            "openingDelaySeconds": conquest["OpeningDelaySeconds"], "scoreLimit": conquest["ScoreLimit"],
            "incomePerMinute": conquest["FixedIncomePerMinute"], "startingPoints": read("game-config.json")["DefaultPlayerMoney"],
            # 0.9.15 Conquest.Settings 中这两项有默认值，正式配置通常省略。
            "destructionRate": conquest.get("DestructionRate", 0.07),
            "destructionWindowSeconds": conquest.get("DestructionWindowSeconds", 600),
        },
        "detection": {
            "version": MOD_VERSION,
            "forestCover": detection["ForestCover"], "buildingCover": detection["BuildingCover"],
            "forestOpacity": detection["ForestOpacity"], "forestMultiplier": detection["ForestMultiplier"],
            "maxFlashValue": detection["MaxFlashValue"], "spottedPenalty": detection["SpottedPenalty"],
            "buildingPenalty": detection["SpottedPenaltyBuildings"],
            "groundOpticsCaps": read("spotting-caps.json")["OpticsGroundCaps"],
            # QuietSpotted / SupplyStealth 及原生 FowOfWarConfig 的未覆盖项。
            "quietSpottedPenalty": 1.2, "quietAfterMs": 10000, "supplyAntiVisible": 0.4,
            "flashReduction": 0.15, "maxAntiVisible": 1.5, "minDetectDistance": 45,
        },
        "flashByAmmo": flash_by_ammo,
        "units": {uid: item for uid, item in fixed.items() if item},
        "options": by_option,
        "smoke": {key: {"r": a["SmokeRadius"], "durMs": round(a["SmokeDuration"] * 1000),
                        "speed": a["MaxSpeed"] or a["MuzzleVelocity"]}
                  for key, a in ammo.items() if a["GenerateSmoke"] and a["TrajectoryType"] in (0, 10)},
        "radar": radar, "radarExempt": heli["radarExempt"], "heliRange": heli["ammo"],
        "optionMigration": read("option-id-migration.json"),
        "heliOptics": {f'{r["ground"]:g}/{r["low"]:g}/{r["high"]:g}': r["helicopterOptics"]
                       for r in heli["sensors"] if r["helicopterOptics"] != r["low"]},
    }


def compile_units(vanilla: pathlib.Path, receipt: pathlib.Path, out: pathlib.Path) -> dict:
    """回执 → 生效表 → 复用原版 build_units 编译 → FA 本地化与图标键。"""
    i18n = json.loads((HERE / "freedom_arrow_i18n.json").read_text(encoding="utf-8"))
    icon_keys = json.loads((HERE / "freedom_arrow_icons.json").read_text(encoding="utf-8"))["keyByLabel"]
    with tempfile.TemporaryDirectory(prefix="fa-build-") as td:
        stage = pathlib.Path(td)
        (stage / "localization").mkdir()
        counts = materialize(vanilla, receipt, stage)
        db = {db_name: json.loads((stage / f"{raw_name}.json").read_text(encoding="utf-8"))
              for raw_name, db_name in RAW_TO_DB.items()}
        raw = json.dumps(db, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        manifest = {
            "game_version": GAME_VERSION,
            "database_sha256": hashlib.sha256(raw).hexdigest(),
            "row_counts": {name: len(rows) for name, rows in db.items()},
        }
        (stage / "database.json").write_bytes(raw)
        (stage / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        # 游戏 HUD 文本键沿用原版中文名；其余旧选项按 Id 覆盖，模组新增英文选项保留原文。
        (stage / "localization/chi.json").write_text(
            json.dumps(i18n.get("rawHudNames", {}), ensure_ascii=False), encoding="utf-8")
        spec = importlib.util.spec_from_file_location("ba_build_units", HERE / "build_units.py")
        assert spec and spec.loader
        bu = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bu)
        bu.GAME = stage
        bu.OUT = stage / "compiled.json"
        bu.HERE = stage
        # 回执 CountriesJson 给出 Russia/USA/China 以及预鉴 Eurocorp；Editor 不进入沙盘。
        # CountryId=3 是原版僵尸/平民等场景阵营，只用于回放专用隐藏记录。
        bu.NATION_OF = {1: "ru", 2: "us", 3: "other", 4: "cn", 5: "eu"}
        # 不进军械库、但会在 ArrowReplay 对局流里出现的单位：保留隐藏记录供回放显示名称、
        # 真实图标与基础参数。包括 AGS-17(369)、未进编制表的步兵、舰船、NPC/僵尸、
        # 已迫降/已起飞的飞机状态，以及战役/场景专属的波罗的海营与角色。
        bu.EXTRA_REPLAY_UNIT_IDS = {
            369,
            118, 139, 140, 176, 330, 321, 420, 426, 427, 431, 432, 433, 434, 435,
            437, 438, 439, 441, 442, 443, 445, 396, 468, 469, 472, 473, 481, 483,
            485, 486, 489, 490, 491, 492, 493, 494, 495, 496, 497, 710, 711,
            713, 360, 451, 456,
        }
        bu.main(include_ammo_ids=True)
        proto = json.loads((stage / "compiled.json").read_text(encoding="utf-8"))

    for s in proto["specs"]:
        zh = i18n["specsZh"].get(str(s["id"]))
        if zh:
            s["nameZh"], s["shortZh"] = zh["nameZh"], zh["shortZh"]
    option_names: dict[str, str] = i18n["optionNames"]
    slots: dict[str, str] = i18n["slotNames"]
    for unit in proto["units"]:
        if unit["label"] not in icon_keys:
            raise ValueError(f'{unit["id"]} {unit["name"]} 缺少真实图标映射：{unit["label"]!r}')
        unit["icon"] = icon_keys[unit["label"]]
        for mod in unit.get("mods", []):
            mod["slot"] = slots.get(mod["slot"], mod["slot"])
            for opt in mod["opts"]:
                legacy = option_names.get(str(opt["id"]))
                if legacy:
                    opt["n"] = legacy
    # 旧版 Z-10K 的 24493 已从 0.9.15 删除。22 次实录出动均为 235 点，
    # 发射 2017053 / 2017060，与 pla-air-loadouts.json 中的首套挂载一致。
    z10 = next(u for u in proto["units"] if u["id"] == 913)
    slot = next(m for m in z10["mods"] if m["id"] == 2017056)
    if not any(o["id"] == 24493 for o in slot["opts"]):
        ammo = {w["ammoId"]: w for u in proto["units"] for w in u["weapons"]}
        default = next(o for o in slot["opts"] if o["id"] == slot["def"])
        slot["opts"].append({"id": 24493, "n": "AKD-10 / PL-5E（旧版）",
                             "c": 235 - z10["cost"] + default["c"], "w": [ammo[2017053], ammo[2017060]]})
    data = {
        "gameVersion": GAME_VERSION,
        "modVersion": MOD_VERSION,
        "modName": "Freedom Arrow",
        "generatedAt": "2026-12-26",
        "specs": proto["specs"],
        "units": proto["units"],
        "artillerySmoke": proto["artillerySmoke"],
        "mechanics": replay_mechanics(db, receipt.parent),
    }
    out.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    return {"tables": counts, "specs": len(data["specs"]), "records": len(data["units"]),
            "visible": sum(not u.get("hidden") for u in data["units"])}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--vanilla", type=pathlib.Path, required=True, help="pipeline decrypt 生成的原版快照目录")
    ap.add_argument("--receipt", type=pathlib.Path, required=True, help="Freedom Arrow runtime-receipt.json")
    ap.add_argument("--out", type=pathlib.Path, default=REPO / "public/fa/units.json")
    args = ap.parse_args()
    info = compile_units(args.vanilla.resolve(), args.receipt.resolve(), args.out.resolve())
    print(f"已生成 {args.out}：{info['visible']} 个可选单位 / {info['records']} 条记录 / {info['specs']} 个专精")
    print("生成后请核对 public/fa/icons/index.json 是否覆盖所有可见单位的 icon 键。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
