#!/usr/bin/env python3
"""把 Freedom Arrow 实际生效的单位数据编译成仅 FA 回放按需读取的 public/fa/units.json。

Freedom Arrow 的 `.bamod` 以 24 张常量表补丁原版数据库。游戏运行时，
插件把补丁应用到内存并写出 `runtime-receipt.json`：既有行记录改动的字段，
新增行记录全部字段，`field == "(row)"` 的 edit 表示删除该行。

用法（路径按本机实际位置传入）：

  python scripts/build_freedom_arrow.py \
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
    changes = json.loads(receipt.read_text(encoding="utf-8-sig"))["changes"]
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
            481, 485, 486, 489, 490, 491, 492, 493, 494, 495, 496, 497, 710, 711,
            713, 360, 451, 456,
        }
        bu.main()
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
    data = {
        "gameVersion": GAME_VERSION,
        "modVersion": MOD_VERSION,
        "modName": "Freedom Arrow",
        "generatedAt": "2026-12-25",
        "specs": proto["specs"],
        "units": proto["units"],
        "artillerySmoke": proto["artillerySmoke"],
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
