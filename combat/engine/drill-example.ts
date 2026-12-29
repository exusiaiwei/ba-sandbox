import type { Team } from "./engagement";

// A short meeting engagement near the peninsula's central road junction.
export const layout: [Team, number, number, number, number, number][] = [
  ["A", 37, 3920, 3945, 4250, 3955],
  ["A", 53, 3990, 4048, 4285, 4055],
  ["A", 37, 3920, 4160, 4230, 4140],
  ["B", 383, 4750, 3945, 4410, 3950],
  ["B", 157, 4700, 4052, 4380, 4055],
  ["B", 3, 4740, 4160, 4430, 4145],
];

// Two exposed carriers advance while four squads use attack-move on the flanks.
export const combined: [Team, number, number, number, number, number, "move" | "attack"][] = [
  ["A", 57, 3893, 3848, 3960, 3855, "attack"],
  ["A", 22, 3831, 3940, 4008, 3948, "move"],
  ["A", 57, 3913, 4042, 3988, 4042, "attack"],
  ["B", 425, 4178, 3853, 3980, 3853, "move"],
  ["B", 60, 4147, 3951, 4065, 3951, "attack"],
  ["B", 60, 4166, 4060, 4051, 4044, "attack"],
];
