const assert = require("node:assert/strict");
const { test } = require("node:test");

const { selectStableTagToMirror } = require("./fork-sync.cjs");

test("selectStableTagToMirror picks only the single newest unmirrored merged vX.Y.Z tag", () => {
  const result = selectStableTagToMirror({
    upstreamMergedTags: [
      "v0.1.14",
      "v0.1.15",
      "v0.1.16",
      "v0.1.17",
      "v0.1.18-nightly.20261216.1",
      "v0.1.18-preview.20261216.2",
    ],
    originTags: ["v0.1.14", "v0.1.15", "v0.1.16"],
    originReleaseTags: [],
  });

  assert.deepEqual(result, { tag: "v0.1.17", version: "0.1.17" });
});

test("selectStableTagToMirror skips historical upstream tags already copied onto origin", () => {
  const result = selectStableTagToMirror({
    upstreamMergedTags: ["v0.1.15", "v0.1.16"],
    originTags: ["v0.1.16"],
    originReleaseTags: [],
  });

  assert.equal(result, null);
});

test("selectStableTagToMirror skips tags that already have a GitHub Release on origin", () => {
  const result = selectStableTagToMirror({
    upstreamMergedTags: ["v0.1.16", "v0.1.17"],
    originTags: ["v0.1.16"],
    originReleaseTags: ["v0.1.17"],
  });

  assert.equal(result, null);
});

test("selectStableTagToMirror compares semver numerically rather than lexicographically", () => {
  const result = selectStableTagToMirror({
    upstreamMergedTags: ["v0.1.9", "v0.1.10", "v0.2.0"],
    originTags: ["v0.1.9", "v0.1.10"],
    originReleaseTags: [],
  });

  assert.deepEqual(result, { tag: "v0.2.0", version: "0.2.0" });
});
