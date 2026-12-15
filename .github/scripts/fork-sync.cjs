const STABLE_TAG_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/;

function parseStableTag(tag) {
  const match = STABLE_TAG_PATTERN.exec(tag.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemverTuple(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * Picks the single highest upstream stable tag (`vX.Y.Z`) that is already merged into fork `main`
 * and does not yet exist on `origin` (tags or GitHub Releases). Ignoring tags already present on
 * `origin` prevents backfilling historical upstream tags copied when the fork was created.
 */
function selectStableTagToMirror({ upstreamMergedTags, originTags, originReleaseTags }) {
  const existing = new Set([...originTags, ...originReleaseTags]);
  const parsed = upstreamMergedTags
    .map((tag) => ({ tag, version: parseStableTag(tag) }))
    .filter((entry) => entry.version !== null)
    .sort((left, right) => compareSemverTuple(right.version, left.version));

  const newest = parsed[0];
  if (!newest) return null;
  if (existing.has(newest.tag)) return null;
  return { tag: newest.tag, version: newest.tag.slice(1) };
}

module.exports = {
  parseStableTag,
  compareSemverTuple,
  selectStableTagToMirror,
};
