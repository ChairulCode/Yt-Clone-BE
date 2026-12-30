function parsePositiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseLimit(value, defaultValue = 12, maxValue = 50) {
  if (value == null) return defaultValue;
  if (!/^\d+$/.test(String(value))) return null;
  const limit = Number(value);
  return limit > 0 && limit <= maxValue ? limit : null;
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  if (typeof cursor !== "string" || cursor.length > 256) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      !Number.isSafeInteger(parsed.rank) ||
      !Number.isFinite(parsed.popularity) ||
      !Number.isSafeInteger(parsed.id) ||
      parsed.id < 1
    ) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

function encodeCursor(video) {
  return Buffer.from(
    JSON.stringify({
      rank: Number(video.rank_score),
      popularity: Number(video.popularity_score),
      id: Number(video.id),
    })
  ).toString("base64url");
}

module.exports = { parsePositiveId, parseLimit, decodeCursor, encodeCursor };
