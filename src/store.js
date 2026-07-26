import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import {
  QUESTS,
  captureRisk,
  levelForXp,
  nearestTreeMatch,
  rewardForCapture
} from "./game.js";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const sql = neon(process.env.DATABASE_URL);

export const ready = sql`
  CREATE TABLE IF NOT EXISTS trees (
    id TEXT PRIMARY KEY,
    payload JSONB NOT NULL,
    source TEXT NOT NULL,
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`.then(() => sql`
  CREATE TABLE IF NOT EXISTS findings (
    id UUID PRIMARY KEY,
    tree_id TEXT REFERENCES trees(id) ON DELETE SET NULL,
    source TEXT NOT NULL,
    category TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`).then(() => sql`
  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
    level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
    current_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
    longest_streak INTEGER NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
    last_active_at TIMESTAMPTZ,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    moderation_status TEXT NOT NULL DEFAULT 'active',
    source TEXT NOT NULL DEFAULT 'canopyquest',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`).then(() => sql`
  CREATE TABLE IF NOT EXISTS captures (
    id TEXT PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
    tree_id TEXT REFERENCES trees(id) ON DELETE SET NULL,
    finding_id UUID REFERENCES findings(id) ON DELETE SET NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    gps_accuracy DOUBLE PRECISION NOT NULL,
    heading DOUBLE PRECISION,
    captured_at TIMESTAMPTZ NOT NULL,
    image_hash TEXT,
    confirmed_species TEXT,
    species_confidence DOUBLE PRECISION,
    verification_status TEXT NOT NULL DEFAULT 'unverified',
    idempotency_key TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL DEFAULT 'canopyquest',
    payload JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`).then(() => sql`
  CREATE TABLE IF NOT EXISTS xp_transactions (
    id UUID PRIMARY KEY,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    capture_id TEXT REFERENCES captures(id) ON DELETE SET NULL,
    amount INTEGER NOT NULL,
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (capture_id, reason)
  );
`).then(() => sql`
  CREATE TABLE IF NOT EXISTS player_quests (
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    quest_id TEXT NOT NULL,
    period_start DATE NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    target INTEGER NOT NULL,
    reward_xp INTEGER NOT NULL,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (player_id, quest_id, period_start)
  );
`).then(() => sql`
  CREATE TABLE IF NOT EXISTS player_achievements (
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    achievement_id TEXT NOT NULL,
    awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (player_id, achievement_id)
  );
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_trees_archived ON trees(archived);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_findings_tree_id ON findings(tree_id);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_findings_created_at ON findings(created_at DESC);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_captures_player_time ON captures(player_id, captured_at DESC);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_captures_image_hash ON captures(image_hash, captured_at DESC);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_xp_player_time ON xp_transactions(player_id, created_at DESC);
`);

function safeText(value, maximum = 500) {
  return String(value || "").replace(/[<>]/g, "").trim().slice(0, maximum);
}

function parseTree(row) {
  if (!row) return null;
  return {
    ...row.payload,
    archived: Boolean(row.archived),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parseFinding(row) {
  if (!row) return null;
  return {
    ...row.payload,
    id: row.id,
    treeId: row.tree_id,
    source: row.source,
    category: row.category,
    notes: row.notes,
    latitude: row.latitude,
    longitude: row.longitude,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parsePlayer(row) {
  if (!row) return null;
  return {
    id: row.id,
    displayName: row.display_name,
    xp: Number(row.xp),
    level: Number(row.level),
    currentStreak: Number(row.current_streak),
    longestStreak: Number(row.longest_streak),
    lastActiveAt: row.last_active_at,
    settings: row.settings || {},
    moderationStatus: row.moderation_status,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parseCapture(row) {
  if (!row) return null;
  return {
    ...row.payload,
    id: row.id,
    playerId: row.player_id,
    treeId: row.tree_id,
    findingId: row.finding_id,
    latitude: row.latitude,
    longitude: row.longitude,
    gpsAccuracy: row.gps_accuracy,
    heading: row.heading,
    capturedAt: row.captured_at,
    imageHash: row.image_hash,
    confirmedSpecies: row.confirmed_species,
    speciesConfidence: row.species_confidence,
    verificationStatus: row.verification_status,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function listTrees(includeArchived = false) {
  await ready;
  const rows = includeArchived
    ? await sql`SELECT * FROM trees ORDER BY id`
    : await sql`SELECT * FROM trees WHERE archived = FALSE ORDER BY id`;
  return rows.map(parseTree);
}

export async function getTree(id) {
  await ready;
  const rows = await sql`SELECT * FROM trees WHERE id = ${id}`;
  return parseTree(rows[0]);
}

export async function saveTree(tree, source) {
  await ready;
  const archived = Boolean(tree.archived || tree.status === "Removed");
  const payload = JSON.stringify(tree);
  const rows = await sql`
    INSERT INTO trees (id, payload, source, archived)
    VALUES (${tree.id}, ${payload}::jsonb, ${source}, ${archived})
    ON CONFLICT(id) DO UPDATE SET
      payload = EXCLUDED.payload,
      source = EXCLUDED.source,
      archived = EXCLUDED.archived,
      updated_at = NOW()
    RETURNING *
  `;
  return parseTree(rows[0]);
}

export async function archiveTree(id) {
  await ready;
  const rows = await sql`
    UPDATE trees SET archived = TRUE, updated_at = NOW()
    WHERE id = ${id}
    RETURNING id
  `;
  return rows.length > 0;
}

export async function listFindings(treeId = null, verificationStatus = null) {
  await ready;
  let rows;
  if (treeId && verificationStatus) {
    rows = await sql`
      SELECT * FROM findings
      WHERE tree_id = ${treeId} AND payload->>'verificationStatus' = ${verificationStatus}
      ORDER BY created_at DESC
    `;
  } else if (treeId) {
    rows = await sql`SELECT * FROM findings WHERE tree_id = ${treeId} ORDER BY created_at DESC`;
  } else if (verificationStatus) {
    rows = await sql`
      SELECT * FROM findings
      WHERE payload->>'verificationStatus' = ${verificationStatus}
      ORDER BY created_at DESC
    `;
  } else {
    rows = await sql`SELECT * FROM findings ORDER BY created_at DESC`;
  }
  return rows.map(parseFinding);
}

export async function saveFinding(finding, source) {
  await ready;
  const id = finding.id || randomUUID();
  const cleaned = {
    ...finding,
    notes: safeText(finding.notes, 1000)
  };
  const payload = JSON.stringify(cleaned);
  const rows = await sql`
    INSERT INTO findings (
      id, tree_id, source, category, notes, latitude, longitude, payload
    ) VALUES (
      ${id}, ${finding.treeId || null}, ${source}, ${safeText(finding.category, 60)},
      ${cleaned.notes}, ${finding.latitude ?? null}, ${finding.longitude ?? null},
      ${payload}::jsonb
    )
    ON CONFLICT (id) DO UPDATE SET
      tree_id = EXCLUDED.tree_id,
      source = EXCLUDED.source,
      category = EXCLUDED.category,
      notes = EXCLUDED.notes,
      latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude,
      payload = EXCLUDED.payload,
      updated_at = NOW()
    RETURNING *
  `;
  return parseFinding(rows[0]);
}

export async function verifyFinding(id, status, reviewer = "orangetrees") {
  await ready;
  const rows = await sql`
    UPDATE findings
    SET payload = payload || ${JSON.stringify({
      verificationStatus: status,
      verifiedBy: safeText(reviewer, 100),
      verifiedAt: new Date().toISOString()
    })}::jsonb,
    updated_at = NOW()
    WHERE id = ${id}
    RETURNING *
  `;
  if (rows[0]) {
    await sql`
      UPDATE captures SET verification_status = ${status}, updated_at = NOW()
      WHERE finding_id = ${id}
    `;
  }
  return parseFinding(rows[0]);
}

export async function savePlayer(player) {
  await ready;
  const payload = JSON.stringify(player.settings || {});
  const rows = await sql`
    INSERT INTO players (id, display_name, settings, source)
    VALUES (${player.id}, ${player.displayName}, ${payload}::jsonb, ${player.source || "canopyquest"})
    ON CONFLICT (id) DO UPDATE SET
      display_name = EXCLUDED.display_name,
      settings = EXCLUDED.settings,
      updated_at = NOW()
    RETURNING *
  `;
  return parsePlayer(rows[0]);
}

export async function getPlayer(id) {
  await ready;
  const rows = await sql`SELECT * FROM players WHERE id = ${id}`;
  return parsePlayer(rows[0]);
}

function streakAfter(lastActiveAt, currentStreak, now = new Date()) {
  if (!lastActiveAt) return 1;
  const last = new Date(lastActiveAt);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const previous = Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate());
  const difference = Math.round((today - previous) / 86400000);
  if (difference <= 0) return Number(currentStreak || 0);
  if (difference === 1) return Number(currentStreak || 0) + 1;
  return 1;
}

async function updatePlayerQuests(playerId) {
  const dailyRows = await sql`
    SELECT COUNT(*)::int AS capture_count
    FROM captures
    WHERE player_id = ${playerId} AND captured_at >= DATE_TRUNC('day', NOW())
  `;
  const diversityRows = await sql`
    SELECT COUNT(DISTINCT confirmed_species)::int AS species_count
    FROM captures
    WHERE player_id = ${playerId}
      AND captured_at >= DATE_TRUNC('week', NOW())
      AND confirmed_species IS NOT NULL
      AND LOWER(confirmed_species) <> 'unknown'
  `;
  const dailyCount = Number(dailyRows[0]?.capture_count || 0);
  const diversityCount = Number(diversityRows[0]?.species_count || 0);
  const progressById = {
    "daily-first-capture": Math.min(1, dailyCount),
    "daily-coverage": Math.min(1, dailyCount),
    "weekly-diversity": Math.min(3, diversityCount)
  };
  for (const quest of QUESTS) {
    const periodStart = quest.cadence === "weekly"
      ? new Date(Date.now() - ((new Date().getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
    const progress = progressById[quest.id] || 0;
    await sql`
      INSERT INTO player_quests (
        player_id, quest_id, period_start, progress, target, reward_xp, completed_at
      ) VALUES (
        ${playerId}, ${quest.id}, ${periodStart}, ${progress}, ${quest.target},
        ${quest.rewardXp}, ${progress >= quest.target ? new Date().toISOString() : null}
      )
      ON CONFLICT (player_id, quest_id, period_start) DO UPDATE SET
        progress = EXCLUDED.progress,
        completed_at = COALESCE(player_quests.completed_at, EXCLUDED.completed_at),
        updated_at = NOW()
    `;
  }
}

async function updateAchievements(playerId) {
  const totals = await sql`
    SELECT
      COUNT(*)::int AS captures,
      COUNT(DISTINCT confirmed_species) FILTER (
        WHERE confirmed_species IS NOT NULL AND LOWER(confirmed_species) <> 'unknown'
      )::int AS species,
      COUNT(*) FILTER (WHERE verification_status = 'verified')::int AS verified
    FROM captures WHERE player_id = ${playerId}
  `;
  const values = totals[0] || {};
  const earned = [];
  if (Number(values.captures) >= 1) earned.push(["first-leaf", { captures: Number(values.captures) }]);
  if (Number(values.species) >= 3) earned.push(["species-scout", { species: Number(values.species) }]);
  if (Number(values.verified) >= 5) earned.push(["trusted-naturalist", { verified: Number(values.verified) }]);
  for (const [achievementId, metadata] of earned) {
    await sql`
      INSERT INTO player_achievements (player_id, achievement_id, metadata)
      VALUES (${playerId}, ${achievementId}, ${JSON.stringify(metadata)}::jsonb)
      ON CONFLICT (player_id, achievement_id) DO NOTHING
    `;
  }
}

export async function saveCapture(capture, idempotencyKey) {
  await ready;
  const existingRows = await sql`
    SELECT * FROM captures
    WHERE idempotency_key = ${idempotencyKey} OR id = ${capture.id}
    LIMIT 1
  `;
  if (existingRows[0]) {
    return {
      capture: parseCapture(existingRows[0]),
      player: await getPlayer(existingRows[0].player_id),
      finding: existingRows[0].finding_id
        ? parseFinding((await sql`SELECT * FROM findings WHERE id = ${existingRows[0].finding_id}`)[0])
        : null,
      reward: { xp: 0, items: [], idempotent: true }
    };
  }

  const player = await getPlayer(capture.playerId);
  if (!player) {
    const error = new Error("Player profile not found");
    error.status = 404;
    throw error;
  }

  const previousRows = await sql`
    SELECT * FROM captures
    WHERE player_id = ${capture.playerId}
    ORDER BY captured_at DESC
    LIMIT 1
  `;
  const duplicateRows = capture.imageHash
    ? await sql`
        SELECT id FROM captures
        WHERE image_hash = ${capture.imageHash}
          AND captured_at >= NOW() - INTERVAL '24 hours'
        LIMIT 1
      `
    : [];
  const risk = captureRisk(capture, parseCapture(previousRows[0]), duplicateRows.length > 0);
  if (!risk.validArea) {
    const error = new Error("Capture is outside the City of Orange boundary");
    error.status = 422;
    error.code = "OUTSIDE_BOUNDARY";
    throw error;
  }

  const trees = await listTrees(false);
  const match = capture.treeId
    ? { tree: trees.find(tree => tree.id === capture.treeId) || null, confidence: Number(capture.existingTreeMatchConfidence || 0) }
    : nearestTreeMatch(capture, trees);
  const treeId = match?.tree?.id || null;
  const confirmedSpecies = safeText(capture.confirmedSpecies || capture.speciesPrediction || "Unknown", 120);
  const priorSpeciesRows = await sql`
    SELECT id FROM captures
    WHERE player_id = ${capture.playerId}
      AND LOWER(confirmed_species) = LOWER(${confirmedSpecies})
    LIMIT 1
  `;
  const reward = rewardForCapture({
    isNewSpecies: priorSpeciesRows.length === 0 && confirmedSpecies !== "Unknown",
    matchedTree: Boolean(treeId),
    userCorrected: Boolean(capture.userCorrected)
  });
  const storedCapture = {
    ...capture,
    treeId,
    confirmedSpecies,
    existingTreeMatchConfidence: Number(match?.confidence || 0),
    verificationStatus: risk.verificationStatus,
    moderationFlags: risk.flags,
    notes: safeText(capture.notes, 500)
  };
  const insertedRows = await sql`
    INSERT INTO captures (
      id, player_id, tree_id, latitude, longitude, gps_accuracy, heading,
      captured_at, image_hash, confirmed_species, species_confidence,
      verification_status, idempotency_key, source, payload
    ) VALUES (
      ${capture.id}, ${capture.playerId}, ${treeId}, ${capture.latitude},
      ${capture.longitude}, ${capture.gpsAccuracy}, ${capture.heading ?? null},
      ${capture.capturedAt}, ${capture.imageHash || null}, ${confirmedSpecies},
      ${capture.speciesConfidence}, ${risk.verificationStatus}, ${idempotencyKey},
      ${capture.source || "canopyquest"}, ${JSON.stringify(storedCapture)}::jsonb
    )
    RETURNING *
  `;

  const finding = await saveFinding({
    id: randomUUID(),
    treeId,
    captureId: capture.id,
    playerId: capture.playerId,
    category: "tree-capture",
    notes: storedCapture.notes,
    latitude: capture.latitude,
    longitude: capture.longitude,
    speciesPrediction: capture.speciesPrediction,
    speciesConfidence: capture.speciesConfidence,
    confirmedSpecies,
    estimatedHeight: capture.estimatedHeight,
    estimatedCanopyDiameter: capture.estimatedCanopyDiameter,
    estimatedCanopyArea: capture.estimatedCanopyArea,
    estimatedDbh: capture.estimatedDbh,
    estimatedCondition: capture.estimatedCondition,
    aiModel: capture.aiModel,
    aiModelVersion: capture.aiModelVersion,
    userCorrected: Boolean(capture.userCorrected),
    verificationStatus: risk.verificationStatus,
    moderationFlags: risk.flags,
    capturedAt: capture.capturedAt
  }, "canopyquest");
  await sql`
    UPDATE captures SET finding_id = ${finding.id}, updated_at = NOW()
    WHERE id = ${capture.id}
  `;

  for (const item of reward.items) {
    await sql`
      INSERT INTO xp_transactions (id, player_id, capture_id, amount, reason)
      VALUES (${randomUUID()}, ${capture.playerId}, ${capture.id}, ${item.amount}, ${item.reason})
      ON CONFLICT (capture_id, reason) DO NOTHING
    `;
  }
  const nextXp = player.xp + reward.xp;
  const nextStreak = streakAfter(player.lastActiveAt, player.currentStreak);
  const playerRows = await sql`
    UPDATE players SET
      xp = ${nextXp},
      level = ${levelForXp(nextXp)},
      current_streak = ${nextStreak},
      longest_streak = GREATEST(longest_streak, ${nextStreak}),
      last_active_at = NOW(),
      updated_at = NOW()
    WHERE id = ${capture.playerId}
    RETURNING *
  `;
  await updatePlayerQuests(capture.playerId);
  await updateAchievements(capture.playerId);
  const finalCaptureRows = await sql`SELECT * FROM captures WHERE id = ${capture.id}`;
  return {
    capture: parseCapture(finalCaptureRows[0] || insertedRows[0]),
    finding,
    player: parsePlayer(playerRows[0]),
    reward
  };
}

export async function listCaptures(playerId = null) {
  await ready;
  const rows = playerId
    ? await sql`SELECT * FROM captures WHERE player_id = ${playerId} ORDER BY captured_at DESC LIMIT 200`
    : await sql`SELECT * FROM captures ORDER BY captured_at DESC LIMIT 200`;
  return rows.map(parseCapture);
}

export async function getPlayerDashboard(playerId) {
  await ready;
  const player = await getPlayer(playerId);
  if (!player) return null;
  await updatePlayerQuests(playerId);
  const questRows = await sql`
    SELECT DISTINCT ON (quest_id) *
    FROM player_quests
    WHERE player_id = ${playerId}
    ORDER BY quest_id, period_start DESC
  `;
  const achievementRows = await sql`
    SELECT * FROM player_achievements
    WHERE player_id = ${playerId}
    ORDER BY awarded_at DESC
  `;
  const speciesRows = await sql`
    SELECT confirmed_species, COUNT(*)::int AS captures
    FROM captures
    WHERE player_id = ${playerId}
      AND confirmed_species IS NOT NULL
      AND LOWER(confirmed_species) <> 'unknown'
    GROUP BY confirmed_species
    ORDER BY captures DESC, confirmed_species
  `;
  const quests = QUESTS.map(quest => {
    const row = questRows.find(candidate => candidate.quest_id === quest.id);
    return {
      ...quest,
      progress: Number(row?.progress || 0),
      completedAt: row?.completed_at || null,
      periodStart: row?.period_start || null
    };
  });
  return {
    player,
    quests,
    achievements: achievementRows.map(row => ({
      id: row.achievement_id,
      awardedAt: row.awarded_at,
      metadata: row.metadata
    })),
    species: speciesRows.map(row => ({
      name: row.confirmed_species,
      captures: Number(row.captures)
    }))
  };
}

export async function listLeaderboard(period = "weekly", metric = "xp") {
  await ready;
  const periodStart = period === "daily"
    ? "day"
    : period === "all-time"
      ? null
      : "week";
  let rows;
  if (metric === "species-diversity") {
    rows = periodStart === "day"
      ? await sql`
          SELECT p.id, p.display_name, COUNT(DISTINCT c.confirmed_species) FILTER (
            WHERE c.confirmed_species IS NOT NULL AND LOWER(c.confirmed_species) <> 'unknown'
          )::int AS value
          FROM players p LEFT JOIN captures c ON c.player_id = p.id AND c.captured_at >= DATE_TRUNC('day', NOW())
          WHERE p.moderation_status = 'active'
          GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
        `
      : periodStart === "week"
        ? await sql`
            SELECT p.id, p.display_name, COUNT(DISTINCT c.confirmed_species) FILTER (
              WHERE c.confirmed_species IS NOT NULL AND LOWER(c.confirmed_species) <> 'unknown'
            )::int AS value
            FROM players p LEFT JOIN captures c ON c.player_id = p.id AND c.captured_at >= DATE_TRUNC('week', NOW())
            WHERE p.moderation_status = 'active'
            GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
          `
        : await sql`
            SELECT p.id, p.display_name, COUNT(DISTINCT c.confirmed_species) FILTER (
              WHERE c.confirmed_species IS NOT NULL AND LOWER(c.confirmed_species) <> 'unknown'
            )::int AS value
            FROM players p LEFT JOIN captures c ON c.player_id = p.id
            WHERE p.moderation_status = 'active'
            GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
          `;
  } else if (metric === "verified-findings") {
    rows = await sql`
      SELECT p.id, p.display_name,
        COUNT(c.id) FILTER (WHERE c.verification_status = 'verified')::int AS value
      FROM players p LEFT JOIN captures c ON c.player_id = p.id
      WHERE p.moderation_status = 'active'
      GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
    `;
  } else if (metric === "mapped-area") {
    rows = await sql`
      SELECT p.id, p.display_name,
        COUNT(DISTINCT ROUND(c.latitude::numeric, 3) || ':' || ROUND(c.longitude::numeric, 3))::int AS value
      FROM players p LEFT JOIN captures c ON c.player_id = p.id
      WHERE p.moderation_status = 'active'
      GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
    `;
  } else {
    rows = periodStart === "day"
      ? await sql`
          SELECT p.id, p.display_name, COALESCE(SUM(x.amount) FILTER (WHERE x.created_at >= DATE_TRUNC('day', NOW())), 0)::int AS value
          FROM players p LEFT JOIN xp_transactions x ON x.player_id = p.id
          WHERE p.moderation_status = 'active'
          GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
        `
      : periodStart === "week"
        ? await sql`
            SELECT p.id, p.display_name, COALESCE(SUM(x.amount) FILTER (WHERE x.created_at >= DATE_TRUNC('week', NOW())), 0)::int AS value
            FROM players p LEFT JOIN xp_transactions x ON x.player_id = p.id
            WHERE p.moderation_status = 'active'
            GROUP BY p.id ORDER BY value DESC, p.created_at LIMIT 50
          `
        : await sql`
            SELECT id, display_name, xp::int AS value
            FROM players WHERE moderation_status = 'active'
            ORDER BY xp DESC, created_at LIMIT 50
          `;
  }
  return rows.map(row => ({
    playerId: row.id,
    displayName: row.display_name,
    value: Number(row.value || 0)
  }));
}
