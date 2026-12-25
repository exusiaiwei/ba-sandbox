// Same 100-float table as notes/combat-validation/dispersion.py. An exercise
// supplies a stable vehicle slot in place of a replay's network id.
export function firingTable(seed: number, slot: number) {
  const limit = 0x7fffffff;
  const state = new Int32Array(56);
  let x = 161803398 - Math.min(limit, Math.abs((seed - slot) | 0)),
    y = 1;
  state[55] = x;
  for (let i = 1; i < 55; i++) {
    const pos = (21 * i) % 55;
    state[pos] = y;
    y = (x - y) | 0;
    if (y < 0) y += limit;
    x = state[pos];
  }
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i <= 55; i++) {
      state[i] -= state[1 + ((i + 30) % 55)];
      if (state[i] < 0) state[i] += limit;
    }
  }
  const table = new Float32Array(100);
  for (let i = 0; i < table.length; i++) {
    const pos = 1 + (i % 55);
    let value = (state[pos] - state[1 + ((i + 21) % 55)]) | 0;
    if (value === limit) value--;
    if (value < 0) value += limit;
    state[pos] = value;
    table[i] = 1 - Math.fround(value * (1 / limit));
  }
  return table;
}

export class FiringDraws {
  private readonly table: Float32Array;
  private index = 0;
  constructor(seed: number, slot: number) {
    this.table = firingTable(seed, slot);
  }
  next(lo = 0, hi = 1) {
    if (lo === hi) return lo;
    this.index = (this.index + 1) % this.table.length;
    const f = Math.fround;
    return f(f(lo) + f(this.table[this.index] * f(f(hi) - f(lo))));
  }
}
