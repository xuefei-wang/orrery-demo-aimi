// Pure model for the failure-mode view — no DOM, no fetch — so it can be unit
// tested with node:test (tools/tests/failure-modes-model.test.mjs).
//
// A group's `conditions` hold one entry for each condition the rows state.
// A domain with a base model and a reward keeps its labels and order. Any
// other key gets its own row, labelled by its name.

const LEGACY = [
  ["base_model_family", "base model"],
  ["variant", "variant"],
  ["reward", "reward"],
  ["benchmarks", "benchmarks"],
  ["size_b", "size"],
];
const LIMITS = { benchmarks: 5 };

export const labelFor = (key) => {
  const legacy = LEGACY.find(([k]) => k === key);
  return legacy ? legacy[1] : key.replace(/_/g, " ");
};

// [{key, label, limit?}] in drawing order for the condition keys of `c`.
export function conditionRows(c) {
  const keys = Object.keys(c || {});
  const legacy = keys.includes("base_model_family");
  const ordered = legacy
    ? [...LEGACY.map(([k]) => k).filter((k) => keys.includes(k)), ...keys.filter((k) => !LEGACY.some(([l]) => l === k))]
    : keys;
  return ordered.map((key) => {
    const row = { key, label: labelFor(key) };
    if (LIMITS[key]) row.limit = LIMITS[key];
    return row;
  });
}
