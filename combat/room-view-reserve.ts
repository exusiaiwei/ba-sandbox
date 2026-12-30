import type { UnitCatalog } from "../src/units";
import { orderIconSvg } from "../src/game-icons";
import type { Card } from "./engine/engagement";
import type { CardSpec, Frame, Point, Side, SupplyRequest, UnitFrame } from "./room-contract";
import type { Preview } from "./layer";
import type { UI } from "./input";
import { configuredCard } from "./catalog";
import { cardDetails, refitEditor } from "./refit";
import { reserveQueue } from "./reserve";

interface Options {
  preview: Preview;
  catalog: UnitCatalog;
  cards: Map<number, Card>;
  side: Side;
  submit(order: SupplyRequest): Promise<void>;
  notify(message: string): void;
  signal: AbortSignal;
  canvas: HTMLCanvasElement;
  reset(): void;
  mark(p: Point): void;
}

const spec = (card: Card): CardSpec => card.mods ? { unitId: card.id, mods: card.mods } : { unitId: card.id };

// 只在本方浏览器保存购物车。购买和改装沿用单机编辑器，确认时仅发送配置编号。
export function roomReserve({ preview, catalog, cards, side, submit, notify, signal, reset, mark, canvas }: Options) {
  const button = document.createElement("button");
  button.id = "hostedReserve";
  button.type = "button";
  button.className = "pill-btn";
  button.dataset.key = "KeyN";
  button.setAttribute("aria-controls", "unitPanel");
  button.setAttribute("aria-pressed", "false");
  button.disabled = true;
  button.innerHTML = orderIconSvg("supply", 16) + "增援<small hidden></small><kbd>N</kbd>";
  document.querySelector("#hostedMatch #battle-play")!.append(button);
  const count = button.querySelector("small")!;
  const ui: Pick<UI, "mode" | "reinforcement"> = {};
  const shop = { cards, environment: { catalog } };
  const editor = refitEditor(shop, signal);
  const { canModify } = cardDetails(catalog);
  let open = false, beforeStart = false;
  const queue = reserveQueue({
    ...shop, maxBatch: 96,
    async reinforceBatchAt(_team, point, orders) {
      const purchases = orders.map(({card, passengers, freight}) => ({
        ...spec(card), ...(passengers?.length ? { passengers: passengers.map(spec) } : {}),
        ...(freight ? { freight } : {}),
      }));
      await submit({ kind: "reinforce", point, purchases });
      if (!signal.aborted) mark(point);
    },
  }, ui, signal, editor, close, refresh, notify);

  function refresh() {
    canvas.classList.toggle("hosted-place", !!ui.reinforcement);
  }

  function close() {
    if (!open) return;
    open = false;
    queue.clear();
    preview.library(null);
    button.setAttribute("aria-pressed", "false");
    refresh();
  }

  function toggle() {
    if (queue.sending || button.disabled || editor.active) return;
    if (open) return close();
    reset();
    open = true;
    button.setAttribute("aria-pressed", "true");
    preview.library({
      enemy: side === "B",
      allowed: id => cards.has(id),
      choose(id) {
        if (queue.sending) return;
        const card = id !== null && cards.get(id);
        if (!card) return close();
        queue.add(card);
      },
    });
    queue.open(side);
  }

  button.onclick = () => { button.blur(); toggle(); };
  signal.addEventListener("abort", () => { close(); button.remove(); });

  function canRefit(unit: UnitFrame) {
    const base = cards.get(unit.unitId);
    return beforeStart && unit.team === side && unit.hp > 0 && !!base && canModify(base);
  }

  return {
    get open() { return open; },
    toggle,
    cancel(back = false) {
      if (!queue.sending && !(back && queue.back())) close();
    },
    sync(frame: Frame) {
      beforeStart = !frame.started && frame.paused && frame.tick === 0;
      button.disabled = false;
      const n = frame.incoming ?? 0;
      if (count.textContent === String(n)) return;
      count.hidden = !n;
      count.textContent = String(n);
      button.title = n ? "增援（N） · " + n + " 个单位等待出发" : "增援（N）";
    },
    place(point: Point, repeat: boolean) {
      if (!ui.reinforcement) return notify("先从单位库选择增援");
      void ui.reinforcement.place(point, repeat).catch(e => { if (!signal.aborted) notify(e.message); });
    },
    canRefit,
    refit(unit: UnitFrame) {
      if (open || !canRefit(unit)) return;
      const card = configuredCard(cards.get(unit.unitId)!, unit.mods);
      if (!card) return notify("无法读取当前配置");
      reset();
      editor.open([card], side, async ([next]) => {
        if (!beforeStart) throw Error("对战已开始，可在增援时选择改装");
        await submit({ kind: "refit", ids: [unit.id], mods: next.mods ?? {} });
      });
    },
  };
}
