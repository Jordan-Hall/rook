import { ServerNpmReleaseError, type ServerNpmRelease } from "@t3tools/contracts";
import { cliReleaseIndexPageUrl, newestCliReleaseVersion } from "@t3tools/shared/cliRelease";
import { BUILD_DISTRIBUTION, type Distribution } from "@t3tools/shared/distribution";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

const ReleaseEntry = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optional(Schema.Boolean),
});
const decodeReleaseEntry = Schema.decodeUnknownOption(Schema.fromJsonString(ReleaseEntry));
const decodeReleaseIndex = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(ReleaseEntry)),
);
const MAX_PAGES = 5;
const PAGE_SIZE = 100;

/**
 * Release lookup for distributions whose npm registry needs auth to read (GitHub Packages).
 * Public GitHub Releases carry the same versions; they do not carry `databaseMigration`.
 */
export const lookupGitHubRelease = Effect.fn("lookupGitHubRelease")(function* (
  spec: string,
  distribution: Distribution = BUILD_DISTRIBUTION,
) {
  const http = yield* HttpClient.HttpClient;
  const unreachable = new ServerNpmReleaseError({
    reason: "GitHub releases could not be reached.",
  });
  const get = Effect.fn("lookupGitHubRelease.get")(
    function* (url: string) {
      const response = yield* http.execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
          HttpClientRequest.setHeader("User-Agent", distribution.executableName),
        ),
      );
      if (response.status === 404) return Option.none<string>();
      if (response.status < 200 || response.status >= 300) return yield* unreachable;
      return Option.some(yield* response.text);
    },
    Effect.timeout(Duration.seconds(15)),
    Effect.mapError(() => unreachable),
  );

  if (spec !== "latest" && spec !== "nightly") {
    const body = yield* get(
      `https://api.github.com/repos/${distribution.releaseRepository}/releases/tags/v${encodeURIComponent(spec)}`,
    );
    if (Option.isNone(body)) return null;
    const release = Option.getOrUndefined(decodeReleaseEntry(body.value));
    if (!release) {
      return yield* new ServerNpmReleaseError({
        reason: "GitHub returned unexpected release metadata.",
      });
    }
    if (release.draft === true) return null;
    return { version: spec } satisfies ServerNpmRelease;
  }

  const channel = spec === "latest" ? "stable" : "nightly";
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = yield* get(cliReleaseIndexPageUrl(page, distribution.releaseRepository));
    if (Option.isNone(body)) return null;
    const releases = Option.getOrUndefined(decodeReleaseIndex(body.value));
    if (!releases) {
      return yield* new ServerNpmReleaseError({
        reason: "GitHub returned an unexpected release list.",
      });
    }
    const version = newestCliReleaseVersion(releases, channel);
    if (version !== undefined) return { version } satisfies ServerNpmRelease;
    if (releases.length < PAGE_SIZE) break;
  }
  return null;
});
