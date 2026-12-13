import { gridAt, gridMessage, parseGrid, GRID_STEP, type GridCell } from "./grid";
import type { RoomChat } from "./chat";
import type { View } from "./view";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// 本机悬停、临时房间报点和定位共用一个地面高亮。报点不进入标绘或撤销历史。
export class GridUI {
  private cursor = $("gridCursor");
  private marker = $("gridMarker");
  private notice = $<HTMLButtonElement>("gridNotice");
  private input = $<HTMLInputElement>("gridInput");
  private enabled = $<HTMLInputElement>("lyGrid");
  private pointer: [number, number] | null = null;
  private active: GridCell | null = null;
  private cell: GridCell | null = null;
  private timer = 0;
  private hoverTimer = 0;

  constructor(private view: View, private chat: RoomChat, private inRoom: () => boolean,
              private detach: () => void, private close: () => void,
              private status: (p: [number, number] | null) => void) {
    chat.formatGrid = text => {
      const map = view.hf?.data.info;
      const cell = map && parseGrid(text, map.size);
      return cell ? gridMessage(cell, map.nameZh) : null;
    };
    chat.onGridError = text => this.showNotice(text);
    chat.onGrid = (code, name, author) => {
      const map = view.hf?.data.info;
      if (!map || map.nameZh !== name) {
        this.showNotice(`${name} · ${code}（其他地图）`);
        return;
      }
      const cell = parseGrid(code, map.size);
      if (!cell) return;
      if (author === undefined) this.locate(cell);
      else this.showNotice(`${author}  ·  ${cell.code}    查看 ↗`, cell);
    };

    const track = (e: PointerEvent) => {
      if (e.buttons || e.pointerType === "touch") return this.leave();
      this.pointer = [e.clientX, e.clientY];
      if (e.type === "pointerup") this.repick();
      if (!this.cursor.hidden) this.hover();
      else if (!this.hoverTimer) this.hoverTimer = window.setTimeout(() => {
        this.hoverTimer = 0;
        this.hover();
      }, 300);
    };
    view.canvas.addEventListener("pointermove", track);
    view.canvas.addEventListener("pointerup", track);
    for (const event of ["pointerleave", "pointerdown", "pointercancel"]) {
      view.canvas.addEventListener(event, () => this.leave());
    }
    window.addEventListener("blur", () => this.leave());
    // 仅镜头变化时重新拾取。静止回放帧、光标移动复用绘图工具已有的拾取结果。
    const world = view.camera.matrixWorld.clone(), projection = view.camera.projectionMatrix.clone();
    view.onFrame(() => {
      const cam = view.camera;
      if (!world.equals(cam.matrixWorld) || !projection.equals(cam.projectionMatrix)) {
        world.copy(cam.matrixWorld);
        projection.copy(cam.projectionMatrix);
        if (this.pointer) this.repick();
      }
      if (this.active) {
        const p = view.project(...this.active.center);
        this.marker.hidden = !p.visible || p.x < 0 || p.y < 0 || p.x > innerWidth || p.y > innerHeight;
        this.marker.style.left = p.x + "px";
        this.marker.style.top = p.y + "px";
      }
      if (this.pointer && !this.hoverTimer) this.hover();
    });
    $("gridForm").onsubmit = e => {
      e.preventDefault();
      const map = view.hf?.data.info;
      if (!map) return;
      const cell = parseGrid(this.input.value, map.size);
      if (!cell) {
        $("gridRange").textContent = "坐标无效，请输入 A1 至 " + gridAt(map.size, map.size)!.code;
        this.input.select();
        return;
      }
      if ((e as SubmitEvent).submitter?.id === "gridSend") {
        this.close();
        chat.sendGrid(gridMessage(cell, map.nameZh));
      } else this.locate(cell);
    };
    this.input.onkeydown = e => {
      if (e.key === "Escape" && !e.isComposing) this.close();
    };
  }

  open() {
    const size = this.view.hf?.data.info.size;
    if (!size) return;
    $("gridRange").textContent = "本图 A1 至 " + gridAt(size, size)!.code;
    $("gridSend").hidden = $("gridRoomHelp").hidden = !this.inRoom();
    this.input.value = "";
    this.input.focus();
  }

  updatePoint(p: [number, number] | null) {
    const size = this.view.hf?.data.info.size;
    this.cell = p && size ? gridAt(p, size) : null;
    this.status(p);
  }

  private repick() {
    this.updatePoint(this.pointer && this.view.pick(...this.pointer));
  }

  private hover() {
    const cell = this.enabled.checked && this.view.canvas.dataset.tool === "pan" ? this.cell : null;
    if (!this.active) this.view.highlightGrid(cell);
    this.cursor.hidden = !cell || this.active?.code === cell.code;
    if (!cell || !this.pointer || this.cursor.hidden) return;
    const [x, y] = this.pointer;
    const label = cell.code + (this.inRoom() ? "   Y 报点" : "");
    if (this.cursor.textContent !== label) this.cursor.textContent = label;
    this.cursor.style.left = (x > innerWidth - 116 ? x - 106 : x + 17) + "px";
    this.cursor.style.top = (y > innerHeight - 80 ? y - 40 : y + 18) + "px";
  }

  private leave() {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = 0;
    this.pointer = null;
    this.cell = null;
    this.cursor.hidden = true;
    if (!this.active) this.view.highlightGrid(null);
  }

  report() {
    this.repick();
    const cell = this.cell;
    const map = this.view.hf?.data.info;
    if (!cell || !map) return this.showNotice("请把鼠标移到地图上的格子内");
    if (this.inRoom()) this.chat.sendGrid(gridMessage(cell, map.nameZh));
    else this.showNotice("本地标亮  ·  " + cell.code, cell);
  }

  private locate(cell: GridCell) {
    this.close();
    this.detach();
    const cam = this.view.getCam();
    cam.t = cell.center;
    // 全图时靠近，近景时让整格留在画面内，保留原来的朝向。
    const height = this.view.metersPerPixel() * this.view.canvas.clientHeight;
    const span = GRID_STEP * Math.max(1, innerHeight / innerWidth);
    const scale = Math.max(1.7 * span, Math.min(3.2 * span, height)) / height;
    if (cam.o) cam.o = [cam.o[0] * scale, cam.o[1] * scale, cam.o[2] * scale];
    if (cam.h) cam.h *= scale;
    this.view.flyTo(cam);
    this.showNotice("", cell);
  }

  private showNotice(text: string, cell: GridCell | null = null) {
    clearTimeout(this.timer);
    this.active = cell;
    this.cursor.hidden = this.marker.hidden = true;
    this.notice.hidden = !text;
    this.notice.textContent = text;
    this.notice.disabled = !cell;
    this.notice.onclick = cell ? () => this.locate(cell) : null;
    if (cell) {
      this.marker.textContent = cell.code;
      this.view.highlightGrid(cell, true);
      this.view.requestRender();
    } else this.view.highlightGrid(null);
    this.timer = window.setTimeout(() => this.reset(), cell ? 6000 : 3000);
  }

  reset() {
    clearTimeout(this.timer);
    this.active = null;
    this.marker.hidden = this.notice.hidden = true;
    this.notice.onclick = null;
    this.view.highlightGrid(null);
    if (this.pointer) this.hover();
  }
}
