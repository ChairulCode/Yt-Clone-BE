const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  decodeCursor,
  encodeCursor,
  parseLimit,
  parsePositiveId,
} = require("../videoPagination");

test("parsePositiveId accepts positive safe integers only", () => {
  assert.equal(parsePositiveId("42"), 42);
  for (const value of [0, -1, 1.5, "invalid", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parsePositiveId(value), null);
  }
});

test("parseLimit applies defaults and rejects values outside the configured range", () => {
  assert.equal(parseLimit(undefined), 12);
  assert.equal(parseLimit("1"), 1);
  assert.equal(parseLimit("50"), 50);
  assert.equal(parseLimit("51"), null);
  assert.equal(parseLimit("1.5"), null);
  assert.equal(parseLimit("0"), null);
  assert.equal(parseLimit(null, 20, 50), 20);
});

test("cursor encoding round-trips valid pagination values", () => {
  const cursor = encodeCursor({
    rank_score: 3,
    popularity_score: 42.5,
    id: 9,
  });

  assert.deepEqual(decodeCursor(cursor), {
    rank: 3,
    popularity: 42.5,
    id: 9,
  });
});

test("decodeCursor rejects malformed and invalid cursor payloads", () => {
  assert.equal(decodeCursor(null), null);
  assert.equal(decodeCursor("not-base64-json"), undefined);
  assert.equal(decodeCursor(Buffer.from("{}").toString("base64url")), undefined);
  assert.equal(decodeCursor("x".repeat(257)), undefined);
});
