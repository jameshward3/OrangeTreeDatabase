const PLANTNET_ORIGIN = "https://my-api.plantnet.org";

export function normalizePlantNetResponse(payload) {
  const result = payload?.results?.[0];
  if (!result?.species || !Number.isFinite(Number(result.score))) {
    return {
      provider: "Pl@ntNet",
      model: "Pl@ntNet recognition API",
      version: payload?.version || null,
      indexSource: "plantnet:all",
      rejected: true,
      result: null
    };
  }
  return {
    provider: "Pl@ntNet",
    model: "Pl@ntNet recognition API",
    version: payload.version || null,
    indexSource: "plantnet:all",
    rejected: false,
    result: {
      score: Number(result.score),
      species: {
        scientificName: result.species.scientificName || null,
        scientificNameWithoutAuthor: result.species.scientificNameWithoutAuthor || null,
        commonNames: Array.isArray(result.species.commonNames) ? result.species.commonNames : []
      }
    }
  };
}

export async function identifyLeaf(imageBuffer, {
  apiKey = process.env.PLANTNET_API_KEY,
  fetchImpl = fetch
} = {}) {
  if (!apiKey) {
    const error = new Error("Leaf identification is not configured");
    error.status = 503;
    error.code = "LEAF_INDEX_UNAVAILABLE";
    throw error;
  }
  if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
    const error = new Error("A JPEG or PNG leaf photo is required");
    error.status = 400;
    throw error;
  }

  const body = new FormData();
  body.append("images", new Blob([imageBuffer]), "leaf.jpg");
  body.append("organs", "leaf");
  const url = new URL("/v2/identify/all", PLANTNET_ORIGIN);
  url.searchParams.set("api-key", apiKey);
  url.searchParams.set("lang", "en");
  url.searchParams.set("nb-results", "5");

  const result = await fetchImpl(url, {
    method: "POST",
    body,
    signal: AbortSignal.timeout(15000)
  });
  if (!result.ok) {
    const error = new Error(result.status === 429
      ? "Leaf identification quota reached"
      : "Leaf identification service failed");
    error.status = result.status === 429 ? 429 : 502;
    error.code = "LEAF_INDEX_ERROR";
    throw error;
  }
  return normalizePlantNetResponse(await result.json());
}
