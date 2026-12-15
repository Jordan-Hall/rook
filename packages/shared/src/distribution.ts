/**
 * Who publishes a build: product name, app identity, release repository and npm package.
 * Builds pick one with T3CODE_DISTRIBUTION; Vite bakes the id in as __T3CODE_BUILD_DISTRIBUTION__.
 */
export interface Distribution {
  readonly id: DistributionId;
  readonly productName: string;
  readonly appId: string;
  readonly linuxDesktopEntryId: string;
  readonly executableName: string;
  readonly cliBinName: string;
  readonly artifactPrefix: string;
  readonly npmPackageName: string;
  readonly npmRegistry: string;
  readonly releaseRepository: string;
  readonly downloadPageUrl: string;
  readonly nightlyDownloadPageUrl: string;
  readonly homepage: string;
  readonly author: string;
  readonly maintainer: string;
  readonly upstreamNotice: string | null;
  readonly iconDirectory: string | null;
}

export type DistributionId = "t3code" | "rook";

const UPSTREAM: Distribution = {
  id: "t3code",
  productName: "T3 Code",
  appId: "com.t3tools.t3code",
  linuxDesktopEntryId: "com.t3tools.T3Code",
  executableName: "t3code",
  cliBinName: "t3",
  artifactPrefix: "T3-Code",
  npmPackageName: "t3",
  npmRegistry: "https://registry.npmjs.org",
  releaseRepository: "pingdotgg/t3code",
  downloadPageUrl: "https://t3.codes/download",
  nightlyDownloadPageUrl: "https://t3.codes/download?channel=nightly",
  homepage: "https://t3.codes",
  author: "T3 Tools",
  maintainer: "T3 Tools <hello@t3.codes>",
  upstreamNotice: null,
  iconDirectory: null,
};

const ROOK: Distribution = {
  id: "rook",
  productName: "Rook",
  appId: "dev.jordanhall.rook",
  linuxDesktopEntryId: "dev.jordanhall.Rook",
  executableName: "rook",
  cliBinName: "rook",
  artifactPrefix: "Rook",
  // GitHub Packages requires the lowercase owner as the scope.
  npmPackageName: "@jordan-hall/rook",
  npmRegistry: "https://npm.pkg.github.com",
  releaseRepository: "Jordan-Hall/rook",
  downloadPageUrl: "https://github.com/Jordan-Hall/rook/releases/latest",
  nightlyDownloadPageUrl: "https://github.com/Jordan-Hall/rook/releases",
  homepage: "https://github.com/Jordan-Hall/rook",
  author: "Jordan Hall",
  maintainer: "Rook <https://github.com/Jordan-Hall/rook>",
  upstreamNotice: "Unofficial fork of T3 Code; not affiliated with T3 Tools, Inc.",
  iconDirectory: "branding/rook",
};

export const DISTRIBUTIONS: Readonly<Record<DistributionId, Distribution>> = {
  t3code: UPSTREAM,
  rook: ROOK,
};

export const DISTRIBUTION_ENV = "T3CODE_DISTRIBUTION";

/** Empty selects upstream; an unknown id is undefined so build tooling can fail on a typo. */
export function findDistribution(value: string | undefined): Distribution | undefined {
  const id = value?.trim() ?? "";
  if (id === "") return UPSTREAM;
  return Object.hasOwn(DISTRIBUTIONS, id) ? DISTRIBUTIONS[id as DistributionId] : undefined;
}

export function unknownDistributionMessage(value: string): string {
  return `Unknown ${DISTRIBUTION_ENV} "${value}". Expected one of: ${Object.keys(DISTRIBUTIONS).join(", ")}.`;
}

/** For Vite configs and other plain build code: throws on an unknown id. */
export function requireDistribution(value: string | undefined): Distribution {
  const distribution = findDistribution(value);
  if (distribution === undefined) throw new Error(unknownDistributionMessage(value ?? ""));
  return distribution;
}

declare const __T3CODE_BUILD_DISTRIBUTION__: string | undefined;

/** The distribution this bundle was built as. Unbundled code (tests, dev) is upstream. */
export const BUILD_DISTRIBUTION: Distribution =
  typeof __T3CODE_BUILD_DISTRIBUTION__ === "string" && __T3CODE_BUILD_DISTRIBUTION__ === "rook"
    ? ROOK
    : UPSTREAM;

export function isUpstreamDistribution(distribution: Distribution): boolean {
  return distribution.id === UPSTREAM.id;
}

export function releaseRepositoryParts(distribution: Distribution): {
  readonly owner: string;
  readonly repo: string;
} {
  const [owner = "", repo = ""] = distribution.releaseRepository.split("/");
  return { owner, repo };
}

/** Whether an electron-updater GitHub feed is this distribution's own release feed. */
export function isDistributionReleaseFeed(
  feed: { readonly provider?: string; readonly owner?: string; readonly repo?: string },
  distribution: Distribution,
): boolean {
  const { owner, repo } = releaseRepositoryParts(distribution);
  return feed.provider === "github" && feed.owner === owner && feed.repo === repo;
}

export function releasesPageUrl(distribution: Distribution): string {
  return `https://github.com/${distribution.releaseRepository}/releases`;
}

export function releaseDownloadBaseUrl(distribution: Distribution): string {
  return `https://github.com/${distribution.releaseRepository}/releases/download`;
}
