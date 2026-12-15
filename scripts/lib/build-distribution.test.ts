import { describe, expect, it } from "vite-plus/test";

import { DISTRIBUTIONS } from "../../packages/shared/src/distribution.ts";
import { distributionDefine, replaceProductNameInText } from "./build-distribution.ts";

describe("build-distribution", () => {
  it("bakes the selected distribution id for Vite define", () => {
    expect(distributionDefine({})).toEqual({
      __T3CODE_BUILD_DISTRIBUTION__: '"t3code"',
    });
    expect(distributionDefine({ T3CODE_DISTRIBUTION: "rook" })).toEqual({
      __T3CODE_BUILD_DISTRIBUTION__: '"rook"',
    });
  });

  it("replaces user-facing T3 Code copy while preserving attribution notices, URLs, and keys", () => {
    const sample = [
      "Welcome to T3 Code",
      "Install update and restart T3 Code?",
      "T3 Code's logs",
      "Threads are deleted from T3 Code.",
      "Unofficial fork of T3 Code; not affiliated with T3 Tools, Inc.",
      "An unofficial fork based on the T3 Code source code",
      "Derived from T3 Code",
      "https://github.com/pingdotgg/t3code",
      "https://t3.codes/download",
      "t3code:themes:v1",
    ].join("\n");

    expect(replaceProductNameInText(sample, DISTRIBUTIONS.t3code)).toBe(sample);
    expect(replaceProductNameInText(sample, DISTRIBUTIONS.rook)).toBe(
      [
        "Welcome to Rook",
        "Install update and restart Rook?",
        "Rook's logs",
        "Threads are deleted from Rook.",
        "Unofficial fork of T3 Code; not affiliated with T3 Tools, Inc.",
        "An unofficial fork based on the T3 Code source code",
        "Derived from T3 Code",
        "https://github.com/pingdotgg/t3code",
        "https://t3.codes/download",
        "t3code:themes:v1",
      ].join("\n"),
    );
  });
});
