import test from "node:test";
import assert from "node:assert/strict";
import {
  captureRisk,
  levelForXp,
  nearestTreeMatch,
  pointInPolygon,
  rewardForCapture,
  sanitizeDisplayName,
  validCapture
} from "../src/game.js";
import { identifyLeaf, normalizePlantNetResponse } from "../src/species.js";

const baseCapture = {
  id: "capture-0001",
  playerId: "player-0001",
  latitude: 40.7673,
  longitude: -74.2391,
  gpsAccuracy: 7,
  capturedAt: "2026-07-25T12:00:00.000Z",
  aiModel: "CanopyVision Lite",
  aiModelVersion: "0.1",
  speciesConfidence: 0.87,
  confirmedSpecies: "Red maple",
  imageMetadata: { leafPhotoHash: "leaf-hash" }
};

test("validates safe capture input", () => {
  assert.equal(validCapture(baseCapture), true);
  assert.equal(validCapture({ ...baseCapture, speciesConfidence: 4 }), false);
});

test("enforces the City of Orange capture boundary", () => {
  assert.equal(pointInPolygon(40.7673, -74.2391), true);
  assert.equal(pointInPolygon(40.73, -74.30), false);
});

test("routes uncertain submissions to review without discarding them", () => {
  assert.deepEqual(captureRisk({ ...baseCapture, gpsAccuracy: 70 }).flags, ["low-gps-confidence"]);
  assert.equal(captureRisk({ ...baseCapture, gpsAccuracy: 70 }).verificationStatus, "review");
});

test("routes unknown or unsupported species to review", () => {
  const risk = captureRisk({
    ...baseCapture,
    confirmedSpecies: "Unknown",
    speciesConfidence: 0
  });
  assert.ok(risk.flags.includes("unconfirmed-species"));
  assert.equal(risk.verificationStatus, "review");
});

test("detects repeated and impossible submissions", () => {
  const risk = captureRisk(baseCapture, {
    latitude: 40.70,
    longitude: -74.40,
    capturedAt: "2026-07-25T11:59:30.000Z"
  }, true);
  assert.ok(risk.flags.includes("repeated-image"));
  assert.ok(risk.flags.includes("impossible-speed"));
});

test("uses GPS-aware nearby tree matching", () => {
  const match = nearestTreeMatch(baseCapture, [
    { id: "near", lat: 40.76735, lng: -74.2391 },
    { id: "far", lat: 40.78, lng: -74.22 }
  ]);
  assert.equal(match.tree.id, "near");
  assert.ok(match.confidence > 0.5);
});

test("awards auditable reward components", () => {
  const reward = rewardForCapture({ isNewSpecies: true, matchedTree: true, userCorrected: true });
  assert.equal(reward.xp, 230);
  assert.equal(reward.items.length, 4);
});

test("sanitizes profiles and levels XP", () => {
  assert.equal(sanitizeDisplayName(" <Jay>   Explorer "), "Jay Explorer");
  assert.equal(levelForXp(1000), 3);
});

test("normalizes a leaf-index result without inventing a species", () => {
  const normalized = normalizePlantNetResponse({
    version: "test-index",
    results: [{
      score: 0.92,
      species: {
        scientificName: "Acer rubrum L.",
        scientificNameWithoutAuthor: "Acer rubrum",
        commonNames: ["Red maple"]
      }
    }]
  });
  assert.equal(normalized.result.score, 0.92);
  assert.equal(normalized.result.species.commonNames[0], "Red maple");
  assert.equal(normalized.indexSource, "plantnet:all");
  assert.equal(normalizePlantNetResponse({ results: [] }).rejected, true);
});

test("leaf identification fails closed when the private index key is unavailable", async () => {
  await assert.rejects(
    identifyLeaf(Buffer.from("leaf"), { apiKey: "" }),
    error => error.status === 503 && error.code === "LEAF_INDEX_UNAVAILABLE"
  );
});
