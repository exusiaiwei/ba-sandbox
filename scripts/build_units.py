#!/usr/bin/env python3
"""把上级项目的 data/guide/units.json 精简成沙盘用的 public/units.json。

  ../.venv/bin/python scripts/build_units.py

距离都是数据原值（引擎单位，和地图坐标同一套）；游戏界面显示的距离约为它的 2 倍，换算在网页里做。
每个单位：
  id, name, nation（ru/us）, cat（类别）, role, type, cost, stealth, h / len / wid（车高、车长、车宽，米）
  vision: [对地, 低空, 高空]
  speed: [公路, 越野]
  weapons: [{n 武器名, a 弹药名, r: [对地, 低空, 高空], min 最小射程, pen 穿深, g 是否制导, at 是否攻顶}]
  （同名同射程的武器合并，只保留默认配置里的武器）
  radar: {w: [低空, 高空] 武器射程倍率, o: [低空, 高空] 光学倍率, fixed: 只能停车开}（只有带雷达的单位有）
  specs: [专精 id]（来自 BA-Units 的 SpecializationAvailabilities，运输载具经 TransportAvailabilities 归到对应专精）
顶层：{"specs": [{id, nation, name, nameZh}], "units": [...]}
"""
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent.parent
SRC = HERE.parent / "data/guide/units.json"
BAU = HERE.parent / "data/bau"
GAME = HERE.parent / "data/game"  # tools/extract_game_data.py 从本机游戏导出，版本更新，但没有单位表
OUT = HERE / "public/units.json"
NATION = {"Russia": "ru", "USA": "us"}


def main():
    units = json.loads(SRC.read_text())
    db = json.loads((BAU / "database.json").read_text())
    if (GAME / "database.json").exists():
        g = json.loads((GAME / "database.json").read_text())
        # 两份取并集：本机数据更新，但 DLC3 专精在里面被标成不在机库显示；BA-Units 旧但全
        for t in ("Specializations", "SpecializationAvailabilities", "TransportAvailabilities"):
            have = {r["Id"] for r in db[t]}
            db[t] = db[t] + [r for r in g.get(t, []) if r["Id"] not in have]
        print("专精和可用性：BA-Units 并上本机游戏数据", json.loads((GAME / "manifest.json").read_text()).get("game_version"))
    chi = json.loads((BAU / "localization/chi.json").read_text())
    nation_of = {1: "ru", 2: "us"}
    specs = [{"id": s["Id"], "nation": nation_of[s["CountryId"]], "name": s["Name"], "nameZh": chi.get(s["UIName"], s["Name"])}
             for s in db["Specializations"] if s["CountryId"] in nation_of and s.get("ShowInHangar", True)]
    spec_ids = {s["id"] for s in specs}
    unit_specs = {}
    sa_spec = {}
    for a in db["SpecializationAvailabilities"]:
        if a["SpecializationId"] in spec_ids:
            sa_spec[a["Id"]] = a["SpecializationId"]
            unit_specs.setdefault(a["UnitId"], []).append(a["SpecializationId"])
    # 运输载具（BMP、BTR 等）不在专精表里，是挂在某个步兵条目下的运输选项
    for t in db["TransportAvailabilities"]:
        sp = sa_spec.get(t["SpecializationAvailabilityId"])
        if sp:
            unit_specs.setdefault(t["UnitId"], []).append(sp)
    # 游戏内单位标牌（白色剪影）的文件名，提取见 scripts/extract_labels.py
    bau = json.loads((BAU / "database.json").read_text())
    thumb = {r["Id"]: r.get("ThumbnailFileName") for r in bau["Units"]}
    # 雷达：开雷达后低空/高空的武器射程倍率、光学（探测）倍率，以及是否只能停车开（固定雷达）
    abil = {a["Id"]: a for a in bau["Abilities"]}
    radar = {}
    for ua in bau["UnitAbilities"]:
        a = abil.get(ua["AbilityId"])
        if a and a.get("IsRadar"):
            radar[ua["UnitId"]] = {"w": [a["RadarLowAltWeaponRangeModifier"], a["RadarHighAltWeaponRangeModifier"]],
                                   "o": [a["RadarLowAltOpticsModifier"], a["RadarHighAltOpticsModifier"]],
                                   "fixed": bool(a.get("IsRadarStatic"))}
    out = []
    for u in units:
        ws, seen = [], set()
        for w in u.get("weapons") or []:
            r = [w.get("groundRange") or 0, w.get("lowAltRange") or 0, w.get("highAltRange") or 0]
            if not any(r):
                continue
            key = (w.get("weapon"), tuple(r))
            if key in seen:
                continue
            seen.add(key)
            ws.append({"n": w.get("weapon"), "a": w.get("ammo"), "r": r, "min": w.get("minRange") or 0,
                       "pen": w.get("penetrationMin") or 0, "g": bool(w.get("guided")), "at": bool(w.get("topAttack"))})
        v = u.get("vision") or {}
        m = u.get("mobility") or {}
        out.append({
            "id": u["id"], "name": u["name"], "nation": NATION.get(u.get("nation"), u.get("nation")),
            "cat": u.get("category"), "role": u.get("role"), "type": u.get("type"), "cost": u.get("cost"),
            "stealth": u.get("stealth"), "h": (u.get("dimensions") or {}).get("height"),
            "len": (u.get("dimensions") or {}).get("length"), "wid": (u.get("dimensions") or {}).get("width"),
            "vision": [v.get("ground") or 0, v.get("lowAlt") or 0, v.get("highAlt") or 0],
            "speed": [m.get("roadSpeed") or 0, m.get("crossCountrySpeed") or 0],
            "weapons": ws,
            "specs": sorted(set(unit_specs.get(u["id"], []))),
            "label": thumb.get(u["id"]),
            **({"radar": radar[u["id"]]} if u["id"] in radar else {}),
        })
    out.sort(key=lambda x: (x["nation"] or "", x["cat"] or "", x["cost"] or 0, x["name"]))
    OUT.write_text(json.dumps({"specs": specs, "units": out}, ensure_ascii=False, separators=(",", ":")))
    nospec = sum(1 for u in out if not u["specs"])
    print(f"{len(out)} 个单位、{len(specs)} 个专精 → {OUT.relative_to(HERE)}（{OUT.stat().st_size // 1024} KB），不属于任何专精的 {nospec} 个")


if __name__ == "__main__":
    main()
