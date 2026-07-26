const ORANGE_BOUNDARY = [
  [-74.25514, 40.75838], [-74.25004, 40.75617], [-74.24374, 40.75370],
  [-74.23815, 40.75224], [-74.23313, 40.75672], [-74.22648, 40.76265],
  [-74.22052, 40.76796], [-74.22000, 40.77009], [-74.22351, 40.77425],
  [-74.22113, 40.78067], [-74.21853, 40.78821], [-74.22320, 40.78757],
  [-74.23048, 40.78233], [-74.23695, 40.77849], [-74.23950, 40.77378],
  [-74.24421, 40.76797], [-74.24990, 40.76660], [-74.25209, 40.76249],
  [-74.25514, 40.75838]
];

export const QUESTS = [
  {
    id: "daily-first-capture",
    cadence: "daily",
    title: "Field Notes",
    description: "Capture one tree today.",
    rewardXp: 120,
    target: 1
  },
  {
    id: "daily-coverage",
    cadence: "daily",
    title: "Fill the Gap",
    description: "Map a tree in a low-coverage cell.",
    rewardXp: 180,
    target: 1
  },
  {
    id: "weekly-diversity",
    cadence: "weekly",
    title: "Species Scout",
    description: "Confirm three different species this week.",
    rewardXp: 400,
    target: 3
  }
];

export function sanitizeDisplayName(value) {
  return String(value || "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
}

export function pointInPolygon(latitude, longitude, polygon = ORANGE_BOUNDARY) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = ((yi > latitude) !== (yj > latitude))
      && (longitude < (xj - xi) * (latitude - yi) / ((yj - yi) || Number.EPSILON) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

export function distanceMeters(first, second) {
  const radians = value => value * Math.PI / 180;
  const earth = 6371000;
  const lat1 = radians(Number(first.latitude));
  const lat2 = radians(Number(second.latitude));
  const dLat = lat2 - lat1;
  const dLon = radians(Number(second.longitude) - Number(first.longitude));
  const value = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * earth * Math.asin(Math.sqrt(value));
}

export function levelForXp(xp) {
  return Math.floor(Math.sqrt(Math.max(0, Number(xp) || 0) / 250)) + 1;
}

export function validCapture(capture) {
  if (!capture || typeof capture !== "object") return false;
  if (typeof capture.id !== "string" || capture.id.length < 8 || capture.id.length > 100) return false;
  if (typeof capture.playerId !== "string" || capture.playerId.length < 8 || capture.playerId.length > 100) return false;
  if (!Number.isFinite(Number(capture.latitude)) || !Number.isFinite(Number(capture.longitude))) return false;
  if (!Number.isFinite(Number(capture.gpsAccuracy)) || Number(capture.gpsAccuracy) < 0 || Number(capture.gpsAccuracy) > 5000) return false;
  if (typeof capture.capturedAt !== "string" || !Number.isFinite(Date.parse(capture.capturedAt))) return false;
  if (typeof capture.aiModel !== "string" || capture.aiModel.length > 100) return false;
  if (typeof capture.aiModelVersion !== "string" || capture.aiModelVersion.length > 50) return false;
  if (!Number.isFinite(Number(capture.speciesConfidence)) || Number(capture.speciesConfidence) < 0 || Number(capture.speciesConfidence) > 1) return false;
  return true;
}

export function captureRisk(capture, previousCapture = null, duplicateImage = false) {
  const flags = [];
  const species = String(capture.confirmedSpecies || capture.speciesPrediction || "Unknown").trim().toLowerCase();
  const leafHash = capture.imageMetadata?.leafPhotoHash;
  if (species === "unknown" || Number(capture.speciesConfidence) < 0.8 || !leafHash) {
    flags.push("unconfirmed-species");
  }
  if (!pointInPolygon(Number(capture.latitude), Number(capture.longitude))) flags.push("outside-boundary");
  if (Number(capture.gpsAccuracy) > 50) flags.push("low-gps-confidence");
  if (duplicateImage) flags.push("repeated-image");
  if (previousCapture) {
    const elapsedSeconds = Math.abs(Date.parse(capture.capturedAt) - Date.parse(previousCapture.capturedAt)) / 1000;
    const distance = distanceMeters(capture, previousCapture);
    const speed = elapsedSeconds > 0 ? distance / elapsedSeconds : Infinity;
    if (distance > 250 && speed > 45) flags.push("impossible-speed");
    if (distance < 4 && elapsedSeconds < 600) flags.push("near-duplicate");
  }
  return {
    flags,
    verificationStatus: flags.length ? "review" : "unverified",
    validArea: !flags.includes("outside-boundary")
  };
}

export function nearestTreeMatch(capture, trees) {
  const threshold = Math.min(35, Math.max(8, Number(capture.gpsAccuracy || 8) * 1.5));
  const candidates = trees.map(tree => {
    const latitude = Number(tree.lat ?? tree.latitude);
    const longitude = Number(tree.lng ?? tree.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return {
      tree,
      distance: distanceMeters(capture, { latitude, longitude })
    };
  }).filter(Boolean).filter(candidate => candidate.distance <= threshold)
    .sort((left, right) => left.distance - right.distance);
  if (!candidates[0]) return null;
  return {
    ...candidates[0],
    confidence: Math.max(0.5, Math.min(0.99, 1 - candidates[0].distance / (threshold * 1.6)))
  };
}

export function rewardForCapture({ isNewSpecies = false, matchedTree = false, userCorrected = false }) {
  const items = [{ reason: "valid-capture", amount: 120 }];
  if (isNewSpecies) items.push({ reason: "new-species", amount: 60 });
  if (matchedTree) items.push({ reason: "inventory-match", amount: 30 });
  if (userCorrected) items.push({ reason: "field-correction", amount: 20 });
  return {
    items,
    xp: items.reduce((total, item) => total + item.amount, 0)
  };
}
