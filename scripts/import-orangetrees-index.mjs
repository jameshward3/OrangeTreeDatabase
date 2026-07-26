import fs from "node:fs";
import vm from "node:vm";
import { pathToFileURL } from "node:url";

function parseArray(html, startPattern, endPattern, label) {
  const start = html.search(startPattern);
  if (start < 0) throw new Error(`${label} was not found in the OrangeTrees source`);
  const source = html.slice(start);
  const assignmentEnd = source.search(endPattern);
  if (assignmentEnd < 0) throw new Error(`${label} did not have a readable closing marker`);
  const assignment = source.slice(0, assignmentEnd);
  const equals = assignment.indexOf("=");
  return vm.runInNewContext(`(${assignment.slice(equals + 1).trim().replace(/;$/, "")})`, Object.create(null), {
    timeout: 1000
  });
}

function deterministicRandom(seed = 20260726) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let mixed = value;
    mixed = Math.imul(mixed ^ mixed >>> 15, mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

function metersPerDegreeLongitude(latitude) {
  return 111320 * Math.cos(latitude * Math.PI / 180);
}

function distanceMeters(left, right) {
  const dy = (left[0] - right[0]) * 111320;
  const dx = (left[1] - right[1]) * metersPerDegreeLongitude((left[0] + right[0]) / 2);
  return Math.hypot(dx, dy);
}

function interpolate(left, right, amount) {
  return [
    left[0] + (right[0] - left[0]) * amount,
    left[1] + (right[1] - left[1]) * amount
  ];
}

function inBoundary(point, boundary) {
  const [latitude, longitude] = point;
  let inside = false;
  for (let index = 0, previous = boundary.length - 1; index < boundary.length; previous = index++) {
    const [leftLatitude, leftLongitude] = boundary[index];
    const [rightLatitude, rightLongitude] = boundary[previous];
    const intersects = ((leftLongitude > longitude) !== (rightLongitude > longitude))
      && latitude < (rightLatitude - leftLatitude) * (longitude - leftLongitude)
        / ((rightLongitude - leftLongitude) || Number.EPSILON) + leftLatitude;
    if (intersects) inside = !inside;
  }
  return inside;
}

function assignWard(latitude, longitude) {
  const latitudeOffset = latitude - 40.76730;
  const longitudeOffset = (longitude - (-74.23905)) * Math.cos(40.76730 * Math.PI / 180);
  if (Math.abs(latitudeOffset) >= Math.abs(longitudeOffset)) {
    return latitudeOffset >= 0 ? "North" : "South";
  }
  return longitudeOffset >= 0 ? "East" : "West";
}

export function buildAwaitingConfirmationIndex(html) {
  const boundary = parseArray(
    html,
    /const BOUNDARY\s*=/,
    /\/\*\s*---- 2\./,
    "BOUNDARY"
  );
  const streets = parseArray(
    html,
    /const STREET_DATA\s*=/,
    /const STREETS\s*=/,
    "STREET_DATA"
  );
  const random = deterministicRandom();
  const counters = new Map();
  const trees = [];
  const nextId = abbreviation => {
    const next = (counters.get(abbreviation) || 0) + 1;
    counters.set(abbreviation, next);
    return `ORG-${abbreviation}-${String(next).padStart(6, "0")}`;
  };

  for (const street of streets) {
    for (let segment = 0; segment < street.g.length - 1; segment += 1) {
      const left = street.g[segment];
      const right = street.g[segment + 1];
      const length = distanceMeters(left, right);
      if (length < 8) continue;
      const perpendicular = [right[1] - left[1], -(right[0] - left[0])];
      const magnitude = Math.hypot(perpendicular[0], perpendicular[1]) || 1;
      const steps = Math.max(1, Math.round(length / 34));
      for (let step = 1; step <= steps; step += 1) {
        const center = interpolate(left, right, (step - .5) / steps);
        for (const side of [-1, 1]) {
          if (random() < .42) continue;
          const offset = .00013 * side;
          const latitude = center[0] + perpendicular[1] / magnitude * offset + (random() * .00006 - .00003);
          const longitude = center[1] + perpendicular[0] / magnitude * offset + (random() * .00006 - .00003);
          if (!inBoundary([latitude, longitude], boundary)) continue;
          trees.push({
            id: nextId(street.a),
            street: street.n,
            abbr: street.a,
            ward: assignWard(latitude, longitude),
            lat: Number(latitude.toFixed(6)),
            lng: Number(longitude.toFixed(6)),
            species: "Unknown",
            speciesConf: 0,
            canopy: 0,
            canopyArea: 0,
            dbh: 0,
            height: 0,
            maturity: "Unknown",
            condition: "Unknown",
            status: "Needs Review",
            verificationStatus: "awaiting-confirmation",
            indexSource: "OrangeTrees street-grid index",
            updated: new Date().toISOString().slice(0, 10),
            notes: "Imported from OrangeTrees; awaiting an on-site CanopyQuest confirmation.",
            history: []
          });
        }
      }
    }
  }
  return trees;
}

async function importIndex() {
  const sourcePath = process.argv[2];
  if (!sourcePath) {
    throw new Error("Usage: node scripts/import-orangetrees-index.mjs /path/to/OrangeTrees/Tree Inventory/index.html");
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const html = fs.readFileSync(sourcePath, "utf8");
  const trees = buildAwaitingConfirmationIndex(html);
  if (!trees.length) throw new Error("The OrangeTrees index generated no records");
  if (trees.some(tree => tree.species !== "Unknown" || tree.status !== "Needs Review")) {
    throw new Error("The import must remain Unknown and awaiting confirmation");
  }

  const [{ neon }, { ready }] = await Promise.all([
    import("@neondatabase/serverless"),
    import("../src/store.js")
  ]);
  await ready;
  const sql = neon(process.env.DATABASE_URL);
  let inserted = 0;
  for (let offset = 0; offset < trees.length; offset += 200) {
    const records = trees.slice(offset, offset + 200).map(tree => ({
      id: tree.id,
      payload: tree,
      source: "orangetrees-index",
      archived: false
    }));
    const rows = await sql`
      INSERT INTO trees (id, payload, source, archived)
      SELECT item.id, item.payload, item.source, item.archived
      FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb)
        AS item(id TEXT, payload JSONB, source TEXT, archived BOOLEAN)
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `;
    inserted += rows.length;
  }
  const totals = await sql`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE payload->>'verificationStatus' = 'awaiting-confirmation')::int AS awaiting
    FROM trees
    WHERE archived = FALSE
  `;
  const result = {
    generated: trees.length,
    inserted,
    total: Number(totals[0]?.total || 0),
    awaitingConfirmation: Number(totals[0]?.awaiting || 0)
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  importIndex().catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
