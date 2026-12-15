import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts";
import { DISTRIBUTIONS } from "@t3tools/shared/distribution";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Result from "effect/Result";

import { lookupGitHubRelease } from "./githubReleaseLookup.ts";

it.effect("resolves exact versions and skips drafts from the fork's GitHub Releases", () =>
  Effect.gen(function* () {
    const seen: Array<{ readonly url: string; readonly userAgent: string | undefined }> = [];
    const client = HttpClient.make((request) => {
      seen.push({ url: request.url, userAgent: request.headers["user-agent"] });
      if (request.url.endsWith("/tags/v1.2.3")) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ tag_name: "v1.2.3", draft: false })),
          ),
        );
      }
      if (request.url.endsWith("/tags/v1.2.4")) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ tag_name: "v1.2.4", draft: true })),
          ),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response("{}", { status: 404 })),
      );
    });

    const run = (spec: string) =>
      lookupGitHubRelease(spec, DISTRIBUTIONS.rook).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );

    expect(yield* run("1.2.3")).toEqual({ version: "1.2.3" });
    expect(yield* run("1.2.4")).toBeNull();
    expect(yield* run("9.9.9")).toBeNull();
    expect(seen).toEqual([
      {
        url: "https://api.github.com/repos/Jordan-Hall/rook/releases/tags/v1.2.3",
        userAgent: "rook",
      },
      {
        url: "https://api.github.com/repos/Jordan-Hall/rook/releases/tags/v1.2.4",
        userAgent: "rook",
      },
      {
        url: "https://api.github.com/repos/Jordan-Hall/rook/releases/tags/v9.9.9",
        userAgent: "rook",
      },
    ]);
  }),
);

it.effect("resolves latest and nightly channels from paginated fork GitHub Releases", () =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const page1 = [
      ...Array.from({ length: 99 }, (_, index) => ({
        tag_name: `v0.1.17-nightly.20261215.${200 - index}`,
        draft: false,
      })),
      { tag_name: "v0.1.17-preview.20261215.1", draft: false },
    ];
    const page2 = [
      { tag_name: "v0.1.17", draft: true },
      { tag_name: "v0.1.16", draft: false },
    ];
    const client = HttpClient.make((request) => {
      urls.push(request.url);
      const body = request.url.endsWith("page=1") ? page1 : page2;
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body))),
      );
    });

    const run = (spec: string) =>
      lookupGitHubRelease(spec, DISTRIBUTIONS.rook).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );

    expect(yield* run("nightly")).toEqual({ version: "0.1.17-nightly.20261215.200" });
    expect(yield* run("latest")).toEqual({ version: "0.1.16" });
    expect(urls).toEqual([
      "https://api.github.com/repos/Jordan-Hall/rook/releases?per_page=100&page=1",
      "https://api.github.com/repos/Jordan-Hall/rook/releases?per_page=100&page=1",
      "https://api.github.com/repos/Jordan-Hall/rook/releases?per_page=100&page=2",
    ]);
  }),
);

it.effect("surfaces HTTP failures as ServerNpmReleaseError", () =>
  Effect.gen(function* () {
    const client = HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response("boom", { status: 503 }))),
    );
    const result = yield* lookupGitHubRelease("latest", DISTRIBUTIONS.rook).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.result,
    );
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure).toBeInstanceOf(ServerNpmReleaseError);
    }
  }),
);
