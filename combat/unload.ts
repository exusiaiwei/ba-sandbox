import type { Unit } from "./engine/engagement.ts";
import type { Session, UnloadTarget } from "./session.ts";

// LocalSettings #54883 OrderUnload. First U only arms the command. Repeat
// while armed for InstantUnload, or click a point for UnloadAtPoint.
// Keep selection and DOM ownership with the caller.
export function unloadControl(session: Pick<Session, "canUnload" | "unloadAt">) {
  let selected: Unit[] = [];
  function cancel() { selected = []; }
  async function confirm(point: UnloadTarget, append = false) {
    const group = selected;
    cancel();
    const results = await Promise.all(group.map(v => session.unloadAt(v, point, append)));
    return results.filter(Boolean).length;
  }
  async function press(units: Unit[], append = false) {
    const carriers = units.filter(session.canUnload);
    if (!carriers.length) { cancel(); return 0; }
    if (carriers.length === selected.length && carriers.every(u => selected.includes(u)))
      return confirm("here", append);
    selected = carriers;
    return undefined;
  }
  return { press, cancel, confirm, get pending() { return selected.length > 0; } };
}
