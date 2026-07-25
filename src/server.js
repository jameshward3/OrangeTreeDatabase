import express from "express";
import {
  archiveTree,
  getTree,
  listFindings,
  listTrees,
  saveFinding,
  saveTree
} from "./store.js";

const app = express();
const port = Number(process.env.PORT || 8787);
const writeToken = process.env.WRITE_TOKEN || "";
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean)
);

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use((request, response, next) => {
  const origin = request.headers.origin;
  if (origin && (allowedOrigins.size === 0 || allowedOrigins.has(origin))) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  }
  if (request.method === "OPTIONS") return response.sendStatus(204);
  next();
});

function requireWriteAccess(request, response, next) {
  if (!writeToken) return next();
  if (request.headers.authorization === `Bearer ${writeToken}`) return next();
  return response.status(401).json({ error: "Write access denied" });
}

function validTree(tree) {
  return tree && typeof tree.id === "string" && tree.id.length <= 100
    && Number.isFinite(Number(tree.lat)) && Number.isFinite(Number(tree.lng));
}

app.get("/health", (_request, response) => {
  response.json({ ok: true, service: "OrangeTreeDatabase", version: 1 });
});

app.get("/v1/trees", (request, response) => {
  response.json({ trees: listTrees(request.query.includeArchived === "true") });
});

app.get("/v1/trees/:id", (request, response) => {
  const tree = getTree(request.params.id);
  if (!tree) return response.status(404).json({ error: "Tree not found" });
  response.json({ tree });
});

app.put("/v1/trees/:id", requireWriteAccess, (request, response) => {
  const tree = { ...request.body, id: request.params.id };
  if (!validTree(tree)) return response.status(400).json({ error: "A valid id, lat, and lng are required" });
  response.json({ tree: saveTree(tree, request.body.source || "unknown") });
});

app.delete("/v1/trees/:id", requireWriteAccess, (request, response) => {
  if (!archiveTree(request.params.id)) return response.status(404).json({ error: "Tree not found" });
  response.sendStatus(204);
});

app.get("/v1/findings", (request, response) => {
  response.json({ findings: listFindings(request.query.treeId || null) });
});

app.post("/v1/findings", requireWriteAccess, (request, response) => {
  if (!request.body || typeof request.body.category !== "string") {
    return response.status(400).json({ error: "A finding category is required" });
  }
  response.status(201).json({
    finding: saveFinding(request.body, request.body.source || "canopyquest")
  });
});

app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ error: "Unexpected database error" });
});

app.listen(port, () => {
  console.log(`OrangeTreeDatabase listening on port ${port}`);
});
