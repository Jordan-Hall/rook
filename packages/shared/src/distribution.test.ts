import { describe, expect, it } from "vite-plus/test";

import {
  DISTRIBUTIONS,
  findDistribution,
  isDistributionReleaseFeed,
  isUpstreamDistribution,
  releaseDownloadBaseUrl,
  releaseRepositoryParts,
  releasesPageUrl,
  requireDistribution,
  unknownDistributionMessage,
} from "./distribution.ts";

describe("distribution", () => {
  it("defaults empty or missing distribution values to upstream t3code", () => {
    expect(findDistribution(undefined)).toBe(DISTRIBUTIONS.t3code);
    expect(findDistribution("")).toBe(DISTRIBUTIONS.t3code);
    expect(findDistribution("   ")).toBe(DISTRIBUTIONS.t3code);
    expect(requireDistribution(undefined)).toBe(DISTRIBUTIONS.t3code);
    expect(isUpstreamDistribution(DISTRIBUTIONS.t3code)).toBe(true);
  });

  it("resolves the Rook fork distribution with independent branding and GitHub Packages metadata", () => {
    const rook = requireDistribution("rook");
    expect(rook).toBe(DISTRIBUTIONS.rook);
    expect(isUpstreamDistribution(rook)).toBe(false);
    expect(rook).toMatchObject({
      id: "rook",
      productName: "Rook",
      appId: "dev.jordanhall.rook",
      linuxDesktopEntryId: "dev.jordanhall.Rook",
      executableName: "rook",
      cliBinName: "rook",
      artifactPrefix: "Rook",
      npmPackageName: "@jordan-hall/rook",
      npmRegistry: "https://npm.pkg.github.com",
      releaseRepository: "Jordan-Hall/rook",
      upstreamNotice: "Unofficial fork of T3 Code; not affiliated with T3 Tools, Inc.",
      iconDirectory: "branding/rook",
    });
    expect(releaseRepositoryParts(rook)).toEqual({ owner: "Jordan-Hall", repo: "rook" });
    expect(releasesPageUrl(rook)).toBe("https://github.com/Jordan-Hall/rook/releases");
    expect(releaseDownloadBaseUrl(rook)).toBe(
      "https://github.com/Jordan-Hall/rook/releases/download",
    );
  });

  it("rejects unknown distribution ids so typos fail builds", () => {
    expect(findDistribution("unknown")).toBeUndefined();
    expect(() => requireDistribution("unknown")).toThrow(unknownDistributionMessage("unknown"));
  });

  it("matches electron-updater GitHub feeds only for the matching distribution", () => {
    const upstreamFeed = { provider: "github", owner: "pingdotgg", repo: "t3code" };
    const rookFeed = { provider: "github", owner: "Jordan-Hall", repo: "rook" };

    expect(isDistributionReleaseFeed(upstreamFeed, DISTRIBUTIONS.t3code)).toBe(true);
    expect(isDistributionReleaseFeed(rookFeed, DISTRIBUTIONS.t3code)).toBe(false);
    expect(isDistributionReleaseFeed(rookFeed, DISTRIBUTIONS.rook)).toBe(true);
    expect(isDistributionReleaseFeed(upstreamFeed, DISTRIBUTIONS.rook)).toBe(false);
  });
});
