// The anchor is the bottom centre of the name. Never move a plate to
// resolve a collision: the silhouette must track its own aircraft.
export type AirLabel = {
  x: number; y: number; width: number; selected: boolean; muted: boolean;
};

export function crowdedNames<T extends AirLabel>(plates: T[]) {
  const muted = new Set<T>();
  if (plates.length < 2) return muted;
  // Stable order within the selection and favour names already on screen.
  const order = [...plates].sort((a,b) => Number(b.selected) - Number(a.selected)
    || Number(a.muted) - Number(b.muted));
  const readable: T[] = [];
  for (const p of order) {
    // A name needs a little more space to reappear than to stay visible.
    const pad = p.muted ? 7 : 0;
    const overlaps = readable.some(a =>
      Math.abs(p.y-a.y) < 14+pad && Math.abs(p.x-a.x) < (p.width+a.width)/2+pad);
    // The 43×23 silhouette is centred 23 px above its name.
    const acrossIcon = !p.selected && plates.some(a => a !== p &&
      Math.abs(p.y-a.y+23) < 18+pad/2 && Math.abs(p.x-a.x) < (p.width+43)/2+pad);
    if (overlaps || acrossIcon) muted.add(p);
    else readable.push(p);
  }
  return muted;
}
