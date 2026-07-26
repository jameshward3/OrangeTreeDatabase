import express from "express";
import {
  archiveTree,
  getPlayer,
  getPlayerDashboard,
  getTree,
  listCaptures,
  listFindings,
  listLeaderboard,
  listTrees,
  saveCapture,
  saveFinding,
  savePlayer,
  saveTree,
  verifyFinding
} from "./store.js";
import { sanitizeDisplayName, validCapture } from "./game.js";
import { identifyLeaf } from "./species.js";

const app = express();
const port = Number(process.env.PORT || 8787);
const writeToken = process.env.WRITE_TOKEN || "";
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean)
);
const rateBuckets = new Map();

app.disable("x-powered-by");
app.use(express.json({ limit: "256kb", strict: true }));
app.use((request, response, next) => {
  const origin = request.headers.origin;
  if (origin && (allowedOrigins.size === 0 || allowedOrigins.has(origin))) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  }
  response.setHeader("Cache-Control", request.method === "GET" ? "no-store" : "no-cache");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  if (request.method === "OPTIONS") return response.sendStatus(204);
  next();
});

function rateLimit(request, response, next) {
  const forwarded = String(request.headers["x-forwarded-for"] || request.ip || "unknown").split(",")[0].trim();
  const key = `${forwarded}:${request.method}`;
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + 5 * 60 * 1000 });
    return next();
  }
  bucket.count += 1;
  if (bucket.count > 60) {
    response.setHeader("Retry-After", String(Math.ceil((bucket.resetAt - now) / 1000)));
    return response.status(429).json({ error: "Submission limit reached. Please retry shortly." });
  }
  next();
}

function requireWriteAccess(request, response, next) {
  if (!writeToken) return next();
  if (request.headers.authorization === `Bearer ${writeToken}`) return next();
  return response.status(401).json({ error: "Write access denied" });
}

function validTree(tree) {
  return tree && typeof tree.id === "string" && tree.id.length <= 100
    && Number.isFinite(Number(tree.lat)) && Number.isFinite(Number(tree.lng));
}

function validInternalId(value) {
  return typeof value === "string" && value.length >= 8 && value.length <= 100
    && /^[a-zA-Z0-9_-]+$/.test(value);
}

app.get(["/", "/health"], (_request, response) => {
  response.json({
    ok: true,
    service: "OrangeTreeDatabase",
    version: 3,
    routes: ["/v1/trees", "/v1/findings", "/v1/players", "/v1/captures", "/v1/leaderboards", "/v1/identify/leaf"]
  });
});

app.post(
  "/v1/identify/leaf",
  rateLimit,
  express.raw({ type: ["image/jpeg", "image/png"], limit: "8mb" }),
  async (request, response, next) => {
    try {
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
        return response.status(400).json({ error: "A JPEG or PNG leaf photo is required" });
      }
      response.json(await identifyLeaf(request.body));
    } catch (error) { next(error); }
  }
);

app.get("/v1/trees", async (request, response, next) => {
  try {
    response.json({ trees: await listTrees(request.query.includeArchived === "true") });
  } catch (error) { next(error); }
});

app.get("/v1/trees/:id", async (request, response, next) => {
  try {
    const tree = await getTree(request.params.id);
    if (!tree) return response.status(404).json({ error: "Tree not found" });
    response.json({ tree });
  } catch (error) { next(error); }
});

app.put("/v1/trees/:id", rateLimit, requireWriteAccess, async (request, response, next) => {
  try {
    const tree = { ...request.body, id: request.params.id };
    if (!validTree(tree)) return response.status(400).json({ error: "A valid id, lat, and lng are required" });
    response.json({ tree: await saveTree(tree, request.body.source || "unknown") });
  } catch (error) { next(error); }
});

app.delete("/v1/trees/:id", rateLimit, requireWriteAccess, async (request, response, next) => {
  try {
    if (!await archiveTree(request.params.id)) return response.status(404).json({ error: "Tree not found" });
    response.sendStatus(204);
  } catch (error) { next(error); }
});

app.get("/v1/findings", async (request, response, next) => {
  try {
    response.json({
      findings: await listFindings(
        request.query.treeId || null,
        request.query.verificationStatus || null
      )
    });
  } catch (error) { next(error); }
});

app.post("/v1/findings", rateLimit, requireWriteAccess, async (request, response, next) => {
  try {
    if (!request.body || typeof request.body.category !== "string" || request.body.category.length > 60) {
      return response.status(400).json({ error: "A valid finding category is required" });
    }
    response.status(201).json({
      finding: await saveFinding(request.body, request.body.source || "canopyquest")
    });
  } catch (error) { next(error); }
});

app.patch("/v1/findings/:id/verification", rateLimit, requireWriteAccess, async (request, response, next) => {
  try {
    if (!["verified", "rejected", "review"].includes(request.body?.status)) {
      return response.status(400).json({ error: "Status must be verified, rejected, or review" });
    }
    const finding = await verifyFinding(request.params.id, request.body.status, request.body.reviewer);
    if (!finding) return response.status(404).json({ error: "Finding not found" });
    response.json({ finding });
  } catch (error) { next(error); }
});

app.post("/v1/players", rateLimit, requireWriteAccess, async (request, response, next) => {
  try {
    const displayName = sanitizeDisplayName(request.body?.displayName);
    if (!validInternalId(request.body?.id) || displayName.length < 2) {
      return response.status(400).json({ error: "A generated player id and 2–32 character display name are required" });
    }
    response.status(201).json({
      player: await savePlayer({
        id: request.body.id,
        displayName,
        settings: request.body.settings || {},
        source: "canopyquest"
      })
    });
  } catch (error) { next(error); }
});

app.get("/v1/players/:id", async (request, response, next) => {
  try {
    const player = await getPlayer(request.params.id);
    if (!player) return response.status(404).json({ error: "Player not found" });
    response.json({ player });
  } catch (error) { next(error); }
});

app.get("/v1/players/:id/dashboard", async (request, response, next) => {
  try {
    const dashboard = await getPlayerDashboard(request.params.id);
    if (!dashboard) return response.status(404).json({ error: "Player not found" });
    response.json(dashboard);
  } catch (error) { next(error); }
});

app.get("/v1/captures", async (request, response, next) => {
  try {
    response.json({ captures: await listCaptures(request.query.playerId || null) });
  } catch (error) { next(error); }
});

app.post("/v1/captures", rateLimit, requireWriteAccess, async (request, response, next) => {
  try {
    const idempotencyKey = String(request.headers["idempotency-key"] || request.body?.id || "").slice(0, 100);
    if (!validCapture(request.body) || idempotencyKey.length < 8) {
      return response.status(400).json({ error: "A valid capture and idempotency key are required" });
    }
    response.status(201).json(await saveCapture(request.body, idempotencyKey));
  } catch (error) { next(error); }
});

app.get("/v1/leaderboards", async (request, response, next) => {
  try {
    const period = ["daily", "weekly", "all-time"].includes(request.query.period)
      ? request.query.period
      : "weekly";
    const metric = ["xp", "species-diversity", "verified-findings", "mapped-area"].includes(request.query.metric)
      ? request.query.metric
      : "xp";
    response.json({ period, metric, leaders: await listLeaderboard(period, metric) });
  } catch (error) { next(error); }
});

app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(error.status || 500).json({
    error: error.status && error.status < 500 ? error.message : "Unexpected database error",
    ...(error.code ? { code: error.code } : {})
  });
});

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`OrangeTreeDatabase listening on port ${port}`);
  });
}

export default app;
