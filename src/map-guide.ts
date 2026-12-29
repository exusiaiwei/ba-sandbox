import type { VerifiedMapPack } from "./map-pack";
import { element as $ } from "./shell-ui";
import "./map-guide.css";

export function showMapGuide(pack: VerifiedMapPack | undefined, go: (t: [number, number], o: [number, number, number]) => void) {
  const guide = $("mapGuide");
  guide.replaceChildren();
  guide.hidden = true;
  if (!pack) return;
  const views = pack.decor?.views ?? [];
  if (views.length) {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "地图视角");
    select.add(new Option("地图视角"));
    select.options[0].disabled = true;
    for (const [label] of views) select.add(new Option(label));
    select.selectedIndex = 0;
    select.onchange = () => {
      const row = views[select.selectedIndex - 1];
      select.selectedIndex = 0;
      if (row) go(row[1], row[2]);
    };
    guide.append(select);
  }
  if (pack.credits.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = pack.credits[0].split(" · ")[0];
    summary.title = "地图来源";
    const list = document.createElement("div");
    for (const line of pack.credits) {
      const item = document.createElement("p");
      item.textContent = line;
      list.append(item);
    }
    details.append(summary, list);
    guide.append(details);
  }
  guide.hidden = !guide.childElementCount;
}
