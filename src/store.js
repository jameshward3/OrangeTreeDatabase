import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";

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
  CREATE INDEX IF NOT EXISTS idx_trees_archived ON trees(archived);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_findings_tree_id ON findings(tree_id);
`).then(() => sql`
  CREATE INDEX IF NOT EXISTS idx_findings_created_at ON findings(created_at DESC);
`);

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

export async function listFindings(treeId = null) {
  await ready;
  const rows = treeId
    ? await sql`SELECT * FROM findings WHERE tree_id = ${treeId} ORDER BY created_at DESC`
    : await sql`SELECT * FROM findings ORDER BY created_at DESC`;
  return rows.map(parseFinding);
}

export async function saveFinding(finding, source) {
  await ready;
  const id = finding.id || randomUUID();
  const payload = JSON.stringify(finding);
  const rows = await sql`
    INSERT INTO findings (
      id, tree_id, source, category, notes, latitude, longitude, payload
    ) VALUES (
      ${id}, ${finding.treeId || null}, ${source}, ${finding.category},
      ${finding.notes || ""}, ${finding.latitude ?? null},
      ${finding.longitude ?? null}, ${payload}::jsonb
    )
    RETURNING *
  `;
  return parseFinding(rows[0]);
}
