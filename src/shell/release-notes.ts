import releases from "../releases.json";
import { supportsIcons, unitIcon } from "../icons";
import { prefs, savePrefs } from "../preferences";
import { element as $ } from "../shell-ui";
import type { UnitCatalog } from "../units";

type Release = (typeof releases)[number];

function section(tag: string, text: string) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function changes(release: Release) {
  const list = document.createElement("dl");
  for (const change of release.changes) {
    if (change.requires === "enamel" && !supportsIcons("enamel")) continue;
    list.append(section("dt", change.title), section("dd", change.text));
  }
  return list;
}

/** 在通用浮层绑定之后初始化。打开时才生成封面，沿用玩家当前的标牌与配色。 */
export function setupReleaseNotes(catalog: UnitCatalog) {
  const [current, ...history] = releases;
  const button = $("releaseBtn");
  const version = "v" + current.version;
  button.textContent = version.replace(/^(v\d+\.\d+)\.0(?=-|$)/, "$1").replace(/-rc\.(\d+)$/, " RC$1");
  button.title = "沙盘更新日志 · " + version;
  button.setAttribute("aria-label", button.title);
  button.classList.toggle("unread", prefs.seenRelease !== current.version);
  button.hidden = false;
  $("releaseVersion").textContent = version;
  $("releaseTitle").textContent = current.title;
  $("releaseChanges").replaceChildren(changes(current));
  for (const item of history) {
    const details = document.createElement("details");
    details.append(section("summary", "v" + item.version + "　" + item.title), changes(item));
    $("releaseChanges").append(details);
  }
  button.addEventListener("click", () => {
    if ($("releasePanel").hidden) return;
    $("releaseCover").innerHTML = current.cover.map((id, i) => {
      const unit = catalog.unitDef(id);
      return unit ? unitIcon(unit, i ? "route" : "own", i ? 19 : 23) : "";
    }).join("");
    button.classList.remove("unread");
    if (prefs.seenRelease !== current.version) {
      savePrefs({ seenRelease: current.version });
    }
  });
}
