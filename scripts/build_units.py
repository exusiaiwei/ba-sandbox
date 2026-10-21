#!/usr/bin/env python3
"""把上级项目的 data/guide/units.json 精简成沙盘用的 public/units.json。

  ../.venv/bin/python scripts/build_units.py

距离都是数据原值（引擎单位，和地图坐标同一套）；游戏界面显示的距离约为它的 2 倍，换算在网页里做。
每个单位：
  id, name, nation（ru/us）, cat（类别）, role, type, cost, stealth, h（车高，米）
  vision: [对地, 低空, 高空]
  speed: [公路, 越野]
  weapons: [{n 武器名, a 弹药名, r: [对地, 低空, 高空], min 最小射程, pen 穿深, g 是否制导, at 是否攻顶}]
  （同名同射程的武器合并，只保留默认配置里的武器）
"""
import json
import pathlib

HERE = pathlib.Path(__file__).resolve().parent.parent
SRC = HERE.parent / "data/guide/units.json"
OUT = HERE / "public/units.json"
NATION = {"Russia": "ru", "USA": "us"}


def main():
    units = json.loads(SRC.read_text())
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
            "vision": [v.get("ground") or 0, v.get("lowAlt") or 0, v.get("highAlt") or 0],
            "speed": [m.get("roadSpeed") or 0, m.get("crossCountrySpeed") or 0],
            "weapons": ws,
        })
    out.sort(key=lambda x: (x["nation"] or "", x["cat"] or "", x["cost"] or 0, x["name"]))
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(out)} 个单位 → {OUT.relative_to(HERE)}（{OUT.stat().st_size // 1024} KB）")


if __name__ == "__main__":
    main()
