import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const databasePath = process.env.DATABASE_PATH || "./data/orange-trees.sqlite";
fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });

export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS trees (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    source TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS findings (
    id TEXT PRIMARY KEY,
    tree_id TEXT,
    source TEXT NOT NULL,
    category TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    latitude REAL,
    longitude REAL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(tree_id) REFERENCES trees(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_trees_archived ON trees(archived);
  CREATE INDEX IF NOT EXISTS idx_findings_tree_id ON findings(tree_id);
  CREATE INDEX IF NOT EXISTS idx_findings_created_at ON findings(created_at);
`);

const treeList = db.prepare("SELECT payload, archived, source, created_at, updated_at FROM trees WHERE (? = 1 OR archived = 0) ORDER BY id");
const treeGet = db.prepare("SELECT payload, archived, source, created_at, updated_at FROM trees WHERE id = ?");
const treePut = db.prepare(`
  INSERT INTO trees (id, payload, source, archived, created_at, updated_at)
  VALUES (@id, @payload, @source, @archived, @createdAt, @updatedAt)
  ON CONFLICT(id) DO UPDATE SET
    payload = excluded.payload,
    source = excluded.source,
    archived = excluded.archived,
    updated_at = excluded.updated_at
`);
const treeArchive = db.prepare("UPDATE trees SET archived = 1, updated_at = ? WHERE id = ?");

const findingList = db.prepare("SELECT * FROM findings WHERE (? IS NULL OR tree_id = ?) ORDER BY created_at DESC");
const findingPut = db.prepare(`
  INSERT INTO findings (id, tree_id, source, category, notes, latitude, longitude, payload, created_at, updated_at)
  VALUES (@id, @treeId, @source, @category, @notes, @latitude, @longitude, @payload, @createdAt, @updatedAt)
`);

function parseTree(row) {
  if (!row) return null;
  return {
    ...JSON.parse(row.payload),
    archived: Boolean(row.archived),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parseFinding(row) {
  return {
    ...JSON.parse(row.payload),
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

export function listTrees(includeArchived = false) {
  return treeList.all(includeArchived ? 1 : 0).map(parseTree);
}

export function getTree(id) {
  return parseTree(treeGet.get(id));
}

export function saveTree(tree, source) {
  const now = new Date().toISOString();
  const existing = treeGet.get(tree.id);
  const archived = tree.archived || tree.status === "Removed" ? 1 : 0;
  treePut.run({
    id: tree.id,
    payload: JSON.stringify(tree),
    source,
    archived,
    createdAt: existing?.created_at || now,
    updatedAt: now
  });
  return getTree(tree.id);
}

export function archiveTree(id) {
  const result = treeArchive.run(new Date().toISOString(), id);
  return result.changes > 0;
}

export function listFindings(treeId = null) {
  return findingList.all(treeId, treeId).map(parseFinding);
}

export function saveFinding(finding, source) {
  const now = new Date().toISOString();
  const id = finding.id || crypto.randomUUID();
  findingPut.run({
    id,
    treeId: finding.treeId || null,
    source,
    category: finding.category,
    notes: finding.notes || "",
    latitude: finding.latitude ?? null,
    longitude: finding.longitude ?? null,
    payload: JSON.stringify(finding),
    createdAt: now,
    updatedAt: now
  });
  return listFindings().find(item => item.id === id);
}
