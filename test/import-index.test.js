import test from "node:test";
import assert from "node:assert/strict";
import { buildAwaitingConfirmationIndex } from "../scripts/import-orangetrees-index.mjs";

test("OrangeTrees index imports positions without inventing species", () => {
  const html = `
    const BOUNDARY = [[40.76,-74.25],[40.78,-74.25],[40.78,-74.22],[40.76,-74.22]];
    /* ---- 2. Street network ---- */
    const STREET_DATA=[{n:"Main Street",a:"MAI",g:[[40.77,-74.245],[40.77,-74.225]]}];
    const STREETS = STREET_DATA.map(value => value);
  `;
  const trees = buildAwaitingConfirmationIndex(html);
  assert.ok(trees.length > 1);
  assert.ok(trees.every(tree => tree.species === "Unknown"));
  assert.ok(trees.every(tree => tree.status === "Needs Review"));
  assert.ok(trees.every(tree => tree.verificationStatus === "awaiting-confirmation"));
  assert.equal(new Set(trees.map(tree => tree.id)).size, trees.length);
});
