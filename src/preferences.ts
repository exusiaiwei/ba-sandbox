import type { MarkColor } from "./scene-contract";
import type { IconMode, IconPalette } from "./icons";
import type { Layers, ViewMode } from "./view";

// ---------- 偏好（只是本机的便利设置，读写失败也能正常用） ----------
const PREF_KEY = "ba-sandbox:prefs";
interface Prefs {
  map?: string;
  view?: ViewMode;
  layers?: Partial<Layers> & { objectives?: boolean; trees?: boolean; shadows?: boolean };
  exag?: number;
  color?: MarkColor;
  ringR?: number;
  miniScale?: number;
  seenRelease?: string;
  icons?: IconMode;
  iconPalette?: IconPalette;
  peer?: { name: string; color: string };
}
function loadPrefs(): Prefs {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
  } catch {
    return {};
  }
}
export const prefs = loadPrefs();
export function savePrefs(p: Partial<Prefs>) {
  Object.assign(prefs, p);
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}
