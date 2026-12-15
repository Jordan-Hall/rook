#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";
import {
  DISTRIBUTION_ENV,
  DISTRIBUTIONS,
  findDistribution,
  isUpstreamDistribution,
  unknownDistributionMessage,
  type Distribution,
} from "@t3tools/shared/distribution";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import {
  resolveWebAssetBrandForChannel,
  resolveWebIconOverrides,
  WEB_ASSET_CHANNELS,
  type WebAssetBrand,
} from "./lib/brand-assets.ts";

const WEB_ASSET_BRANDS = [
  "development",
  "nightly",
  "production",
] as const satisfies ReadonlyArray<WebAssetBrand>;

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeManifest = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

export class WebBrandUnknownDistributionError extends Schema.TaggedError<WebBrandUnknownDistributionError>()(
  "WebBrandUnknownDistributionError",
  { value: Schema.String },
) {
  override get message(): string {
    return unknownDistributionMessage(this.value);
  }
}

export const applyWebBrandAssets = Effect.fn("applyWebBrandAssets")(function* (
  brand: WebAssetBrand,
  targetDirectory: string,
  distribution: Distribution = DISTRIBUTIONS.t3code,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const resolvedTarget = path.resolve(repoRoot, targetDirectory);

  yield* Effect.forEach(
    resolveWebIconOverrides(brand, resolvedTarget, distribution),
    (override) =>
      fs.copyFile(path.join(repoRoot, override.sourceRelativePath), override.targetRelativePath),
    { concurrency: "unbounded" },
  );

  if (!isUpstreamDistribution(distribution)) {
    const manifestPath = path.join(resolvedTarget, "manifest.webmanifest");
    if (yield* fs.exists(manifestPath)) {
      const parsed = yield* decodeManifest(yield* fs.readFileString(manifestPath));
      const updated = {
        ...parsed,
        name:
          brand === "nightly" ? `${distribution.productName} (Nightly)` : distribution.productName,
        short_name: distribution.productName,
      };
      yield* fs.writeFileString(manifestPath, `${yield* encodeManifest(updated)}\n`);
    }
  }
});

export const applyWebBrandAssetsCommand = Command.make(
  "apply-web-brand-assets",
  {
    brand: Argument.Literals("brand", WEB_ASSET_BRANDS).pipe(
      Argument.withDescription("Asset brand to copy into the hosted web output directory."),
      Argument.optional,
    ),
    channel: Flag.Literals("channel", WEB_ASSET_CHANNELS).pipe(
      Flag.withDescription("Hosted release channel to map to a web asset brand."),
      Flag.optional,
    ),
    targetDirectory: Argument.String("target-directory").pipe(
      Argument.withDescription("Output directory that contains the hosted web build assets."),
      Argument.optional,
    ),
  },
  ({ brand, channel, targetDirectory }) =>
    Effect.gen(function* () {
      const id = yield* Config.String(DISTRIBUTION_ENV).pipe(Config.withDefault(""));
      const distribution = findDistribution(id);
      if (distribution === undefined) {
        return yield* new WebBrandUnknownDistributionError({ value: id });
      }
      return yield* applyWebBrandAssets(
        Option.getOrElse(brand, () =>
          Option.match(channel, {
            onNone: () => "production" as const,
            onSome: resolveWebAssetBrandForChannel,
          }),
        ),
        Option.getOrElse(targetDirectory, () => "apps/web/dist"),
        distribution,
      );
    }),
).pipe(Command.withDescription("Copy web brand assets into a built hosted web app."));

if (import.meta.main) {
  Command.run(applyWebBrandAssetsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
