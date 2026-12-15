// oxlint-disable effecttsgo/node-builtin-import -- Build-time Vite/Rolldown plugins run outside an Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  DISTRIBUTION_ENV,
  isUpstreamDistribution,
  requireDistribution,
  type Distribution,
} from "../../packages/shared/src/distribution.ts";
import { resolveWebIconOverrides } from "./brand-assets.ts";

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(import.meta.url), "../../..");

// Preserves factual fork attribution notices ("Unofficial fork of T3 Code", "based on T3 Code",
// "Derived from T3 Code", "T3 Code source code") while replacing user-facing product mentions.
const UPSTREAM_PRODUCT_NAME_PATTERN =
  /(?<!\b(?:[Ff]ork|[Dd]erivative) of |\b[Dd]erived from |\b[Bb]ased on (?:the )?)T3 Code(?! source code\b)/g;

const UPSTREAM_APP_ICON_IMPORT_SUFFIX = "assets/prod/t3-black-web-apple-touch-180.png";

/** Vite `define` entries that bake the selected distribution into a bundle. */
export function distributionDefine(
  env: Readonly<Record<string, string | undefined>>,
): Record<"__T3CODE_BUILD_DISTRIBUTION__", string> {
  return { __T3CODE_BUILD_DISTRIBUTION__: JSON.stringify(buildDistribution(env).id) };
}

export function buildDistribution(env: Readonly<Record<string, string | undefined>>): Distribution {
  return requireDistribution(env[DISTRIBUTION_ENV]);
}

export function replaceProductNameInText(text: string, distribution: Distribution): string {
  if (isUpstreamDistribution(distribution) || !text.includes("T3 Code")) return text;
  return text.replace(UPSTREAM_PRODUCT_NAME_PATTERN, distribution.productName);
}

/**
 * Vite / Rolldown plugin that rewrites user-facing "T3 Code" copy and T3 app icon imports
 * in emitted bundles for non-upstream distributions. No-op for upstream builds.
 */
export function distributionBrandingPlugin(env: Readonly<Record<string, string | undefined>>) {
  const distribution = buildDistribution(env);
  if (isUpstreamDistribution(distribution)) return undefined;
  const iconReplacement =
    distribution.iconDirectory === null
      ? undefined
      : NodePath.join(REPO_ROOT, distribution.iconDirectory, "web-apple-touch-180.png");

  return {
    name: "t3code:distribution-branding",
    enforce: "pre" as const,
    resolveId(source: string, importer?: string) {
      if (!iconReplacement || !importer) return null;
      const normalized = source.replaceAll("\\", "/");
      if (!normalized.endsWith(UPSTREAM_APP_ICON_IMPORT_SUFFIX)) return null;
      const resolved = NodePath.resolve(NodePath.dirname(importer), source);
      if (resolved === NodePath.join(REPO_ROOT, UPSTREAM_APP_ICON_IMPORT_SUFFIX)) {
        return iconReplacement;
      }
      return null;
    },
    renderChunk(code: string) {
      const next = replaceProductNameInText(code, distribution);
      return next === code ? null : { code: next, map: null };
    },
  };
}

/**
 * Vite plugin that overlays distribution web icons and rewrites manifest.webmanifest into
 * the built web output directory for non-upstream builds.
 */
export function distributionWebAssetsPlugin(
  env: Readonly<Record<string, string | undefined>>,
  brand: "development" | "nightly" | "production" = "production",
) {
  const distribution = buildDistribution(env);
  if (isUpstreamDistribution(distribution)) return undefined;

  return {
    name: "t3code:distribution-web-assets",
    apply: "build" as const,
    writeBundle(options: { readonly dir?: string }) {
      if (!options.dir) return;
      for (const override of resolveWebIconOverrides(brand, options.dir, distribution)) {
        const source = NodePath.join(REPO_ROOT, override.sourceRelativePath);
        if (NodeFS.existsSync(source)) {
          NodeFS.copyFileSync(source, override.targetRelativePath);
        }
      }
      const manifestPath = NodePath.join(options.dir, "manifest.webmanifest");
      if (NodeFS.existsSync(manifestPath)) {
        const manifest = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8")) as Record<
          string,
          unknown
        >;
        const manifestName =
          brand === "nightly" ? `${distribution.productName} (Nightly)` : distribution.productName;
        manifest.name = manifestName;
        manifest.short_name = distribution.productName;
        NodeFS.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      }
    },
  };
}
