#!/usr/bin/env python3
"""从本机游戏导出单位标牌（游戏里单位头顶的白色剪影），供自己部署的版本使用。

  ../.venv/bin/python scripts/extract_labels.py

输出 public/game/labels/<小写名字>.png（缩到 208×108）和 index.json。
public/game/ 不进 git：标牌是游戏美术素材，公开仓库和 GitHub Pages 构建里没有它，页面会自动改用北约军标。
需要先只读挂载游戏分区（udisksctl mount -b /dev/sdb2 -o ro）。
"""
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE.parent / "tools"))
import game_assets as ga  # noqa: E402
import UnityPy  # noqa: E402

OUT = HERE / "public/game/labels"


def label_key(name: str) -> str:
    """标牌名统一成小写、去路径、以 -label 结尾（DLC2 的大小写和前缀不统一）；网页里用同样的规则查找。"""
    n = name.replace("\\", "/").split("/")[-1].lower()
    return n if n.endswith("-label") else n + "-label"


def main():
    ga.check_game()
    # 本体标牌在 unitlabels 包；DLC 单位的在各自 DLC 包里（名字以 -Label 结尾）
    bundles = [next(ga.AA.glob("unitlabels_assets_all_*.bundle")), *sorted(ga.AA.glob("dlc_*_assets_assets_all_*.bundle"))]
    OUT.mkdir(parents=True, exist_ok=True)
    names = []
    for b in bundles:
      env = UnityPy.load(str(b))
      for o in env.objects:
        if o.type.name != "Texture2D" or not o.peek_name().lower().endswith("-label"):
            continue
        t = o.read()
        im = t.image.convert("RGBA")
        im.thumbnail((208, 108))
        key = label_key(t.m_Name)
        im.save(OUT / f"{key}.png", optimize=True)
        names.append(key)
    (OUT / "index.json").write_text(json.dumps(sorted(names)))
    size = sum(f.stat().st_size for f in OUT.iterdir())
    print(f"{len(names)} 个标牌 → {OUT.relative_to(HERE)}（{size // 1024} KB）")


if __name__ == "__main__":
    main()
