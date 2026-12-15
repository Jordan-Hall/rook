import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { ChildProcessSpawner } from "effect/process";

import * as ProcessRunner from "../processRunner.ts";
import * as ComputerService from "./ComputerService.ts";
import { toComputerAction } from "./computerCommands.ts";

const threadId = ThreadId.make("thread:computer-service-test");

const makePng = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47);
  view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
};

const okOutput = (stdout = "", code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const makeStubBinDir = Effect.fn("test.makeStubBinDir")(function* (names: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-computer-bin-" });
  for (const name of names) {
    const file = path.join(dir, name);
    yield* fs.writeFileString(file, "#!/bin/sh\nexit 0\n");
    yield* fs.chmod(file, 0o755);
  }
  return dir;
});

const runWithService = <A, E>(
  options: {
    readonly platform?: NodeJS.Platform;
    readonly env?: NodeJS.ProcessEnv;
    readonly run: (
      input: ProcessRunner.ProcessRunInput,
    ) => Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>;
  },
  body: (service: ComputerService.ComputerService["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const layer = ComputerService.layer.pipe(
      Layer.provide(
        Layer.succeed(
          ProcessRunner.ProcessRunner,
          ProcessRunner.ProcessRunner.of({ run: options.run }),
        ),
      ),
    );
    const scope = yield* Scope.make();
    const ctx = yield* Layer.buildWithScope(layer, scope);
    const service = ctx.mapUnsafe.get(
      ComputerService.ComputerService.key,
    ) as ComputerService.ComputerService["Service"];
    return yield* body(service).pipe(Effect.ensuring(Scope.close(scope, Exit.void)));
  }).pipe(
    Effect.provideService(HostProcess.Platform, options.platform ?? "linux"),
    Effect.provideService(HostProcess.Environment, options.env ?? { PATH: "" }),
    Effect.provideService(HostProcess.UserId, 1000),
  );

const layerRuntime = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

describe("ComputerService", () => {
  it.layer(layerRuntime)("sandbox lifecycle", (it) => {
    it.effect("opens a sandbox, screenshots, acts, and stops the container by id on close", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const bin = yield* makeStubBinDir(["docker"]);
          const calls: Array<ProcessRunner.ProcessRunInput> = [];
          const pngBase64 = Buffer.from(makePng(1280, 800)).toString("base64");

          yield* runWithService(
            {
              env: { PATH: bin },
              run: (input) => {
                calls.push(input);
                const [sub, second] = input.args;
                if (sub === "version") return Effect.succeed(okOutput("27.5.1\n"));
                if (sub === "image" && second === "inspect") return Effect.succeed(okOutput("", 1));
                if (sub === "build") return Effect.succeed(okOutput("built\n"));
                if (sub === "run") return Effect.succeed(okOutput("cid-123456\n"));
                if (sub === "exec" && input.args[1] === "cid-123456") {
                  if (input.args[2] === "xdotool") return Effect.succeed(okOutput());
                  const script = input.args[4] ?? "";
                  return Effect.succeed(
                    okOutput(script.includes("scrot") ? pngBase64 : "1280 800\n"),
                  );
                }
                if (sub === "stop") return Effect.succeed(okOutput("cid-123456\n"));
                return Effect.succeed(okOutput("", 1));
              },
            },
            (computers) =>
              Effect.gen(function* () {
                const opened = yield* computers.open({ threadId, target: "sandbox" });
                expect(opened).toMatchObject({ target: "sandbox", width: 1280, height: 800 });
                expect(opened.container).toMatch(/^t3code-computer-[0-9a-f]{8}$/);

                const shot = yield* computers.screenshot(threadId);
                expect(shot).toMatchObject({ target: "sandbox", width: 1280, height: 800 });

                const click = toComputerAction({ action: "click", x: 50, y: 60 });
                if (typeof click === "string") throw new Error(click);
                yield* computers.act(threadId, click);

                expect(yield* computers.close(threadId)).toEqual(Option.some("sandbox"));
                expect(yield* computers.close(threadId)).toEqual(Option.none());
              }),
          );

          expect(calls.some((call) => call.args[0] === "build" && call.stdin !== undefined)).toBe(
            true,
          );
          expect(
            calls.find((call) => call.args[0] === "exec" && call.args[2] === "xdotool")?.args,
          ).toEqual([
            "exec",
            "cid-123456",
            "xdotool",
            "mousemove",
            "--sync",
            "50",
            "60",
            "click",
            "--repeat",
            "1",
            "1",
          ]);
          expect(calls.filter((call) => call.args[0] === "stop").map((call) => call.args)).toEqual([
            ["stop", "--time", "1", "cid-123456"],
          ]);
        }),
      ),
    );

    it.effect(
      "stops a sandbox container by id when display check fails or service shuts down",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const bin = yield* makeStubBinDir(["docker"]);
            const stopped: Array<string> = [];
            let nextId = 0;

            yield* runWithService(
              {
                env: { PATH: bin },
                run: (input) => {
                  const [sub] = input.args;
                  if (sub === "version") return Effect.succeed(okOutput("27.5.1\n"));
                  if (sub === "image") return Effect.succeed(okOutput("[]\n"));
                  if (sub === "run") return Effect.succeed(okOutput(`cid-${++nextId}\n`));
                  if (sub === "exec") {
                    return Effect.succeed(
                      input.args[1] === "cid-1" ? okOutput("", 1) : okOutput("1280 800\n"),
                    );
                  }
                  if (sub === "stop") {
                    stopped.push(input.args[3]!);
                    return Effect.succeed(okOutput());
                  }
                  return Effect.succeed(okOutput("", 1));
                },
              },
              (computers) =>
                Effect.gen(function* () {
                  const failed = yield* computers
                    .open({ threadId, target: "sandbox" })
                    .pipe(Effect.flip);
                  expect(failed._tag).toBe("ComputerCommandError");
                  expect(stopped).toEqual(["cid-1"]);

                  // Leave cid-2 open when the service scope closes; finalizer must stop it by id.
                  const opened = yield* computers.open({ threadId, target: "sandbox" });
                  expect(opened.target).toBe("sandbox");
                }),
            );

            expect(stopped).toEqual(["cid-1", "cid-2"]);
          }),
        ),
    );

    it.effect("reports ComputerUnavailableError when docker is missing or unreachable", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const emptyBin = yield* makeStubBinDir([]);
          const missing = yield* runWithService(
            { env: { PATH: emptyBin }, run: () => Effect.succeed(okOutput()) },
            (computers) => computers.open({ threadId, target: "sandbox" }).pipe(Effect.flip),
          );
          expect(missing._tag).toBe("ComputerUnavailableError");
          expect(missing.message).toContain("Docker");

          const dockerBin = yield* makeStubBinDir(["docker"]);
          const daemonDown = yield* runWithService(
            {
              env: { PATH: dockerBin },
              run: () => Effect.succeed(okOutput("", 1)),
            },
            (computers) => computers.open({ threadId, target: "sandbox" }).pipe(Effect.flip),
          );
          expect(daemonDown._tag).toBe("ComputerUnavailableError");
          expect(daemonDown.message).toContain("start Docker");
        }),
      ),
    );
  });

  it.layer(layerRuntime)("host backend", (it) => {
    it.effect("rejects unsupported platforms and missing Wayland or ydotool prerequisites", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const darwin = yield* runWithService(
            { platform: "darwin", env: { PATH: "" }, run: () => Effect.succeed(okOutput()) },
            (computers) => computers.open({ threadId, target: "host" }).pipe(Effect.flip),
          );
          expect(darwin._tag).toBe("ComputerUnavailableError");
          expect(darwin.message).toContain("Linux Wayland");

          const noWayland = yield* runWithService(
            { platform: "linux", env: { PATH: "" }, run: () => Effect.succeed(okOutput()) },
            (computers) => computers.open({ threadId, target: "host" }).pipe(Effect.flip),
          );
          expect(noWayland._tag).toBe("ComputerUnavailableError");
          expect(noWayland.message).toContain("WAYLAND_DISPLAY");

          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const binWithYdotool = yield* makeStubBinDir(["ydotool"]);
          const runtimeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-computer-rt-" });

          const noSocket = yield* runWithService(
            {
              platform: "linux",
              env: {
                PATH: binWithYdotool,
                XDG_SESSION_TYPE: "wayland",
                WAYLAND_DISPLAY: "wayland-1",
                XDG_RUNTIME_DIR: runtimeDir,
              },
              run: () => Effect.succeed(okOutput()),
            },
            (computers) => computers.open({ threadId, target: "host" }).pipe(Effect.flip),
          );
          expect(noSocket._tag).toBe("ComputerUnavailableError");
          expect(noSocket.message).toContain("ydotoold");

          yield* fs.writeFileString(path.join(runtimeDir, ".ydotool_socket"), "");
          const noScreenshot = yield* runWithService(
            {
              platform: "linux",
              env: {
                PATH: binWithYdotool,
                XDG_SESSION_TYPE: "wayland",
                WAYLAND_DISPLAY: "wayland-1",
                XDG_RUNTIME_DIR: runtimeDir,
              },
              run: () => Effect.succeed(okOutput()),
            },
            (computers) => computers.open({ threadId, target: "host" }).pipe(Effect.flip),
          );
          expect(noScreenshot._tag).toBe("ComputerUnavailableError");
          expect(noScreenshot.message).toContain("cosmic-screenshot");
        }),
      ),
    );

    it.effect(
      "uses cosmic-screenshot and ydotool on Linux Wayland and rejects out-of-dir paths",
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const bin = yield* makeStubBinDir(["ydotool", "cosmic-screenshot"]);
            const runtimeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-computer-rt-" });
            const socketPath = path.join(runtimeDir, ".ydotool_socket");
            yield* fs.writeFileString(socketPath, "");
            const png = makePng(1920, 1200);
            const calls: Array<ProcessRunner.ProcessRunInput> = [];
            let badPath = false;

            yield* runWithService(
              {
                platform: "linux",
                env: {
                  PATH: bin,
                  XDG_SESSION_TYPE: "wayland",
                  WAYLAND_DISPLAY: "wayland-1",
                  XDG_RUNTIME_DIR: runtimeDir,
                },
                run: (input) =>
                  Effect.gen(function* () {
                    calls.push(input);
                    if (input.command === "cosmic-screenshot") {
                      const saveDir = input.args[input.args.indexOf("--save-dir") + 1]!;
                      if (badPath) return okOutput("/etc/passwd\n");
                      const written = path.join(saveDir, "Screenshot_test.png");
                      yield* fs.writeFile(written, png).pipe(Effect.orDie);
                      return okOutput(`${written}\n`);
                    }
                    return okOutput();
                  }),
              },
              (computers) =>
                Effect.gen(function* () {
                  const opened = yield* computers.open({ threadId, target: "host" });
                  expect(opened).toEqual({ target: "host", width: 1920, height: 1200 });

                  const type = toComputerAction({ action: "type", text: "hello" });
                  if (typeof type === "string") throw new Error(type);
                  yield* computers.act(threadId, type);

                  badPath = true;
                  const rejected = yield* computers.screenshot(threadId).pipe(Effect.flip);
                  expect(rejected._tag).toBe("ComputerCommandError");

                  expect(yield* computers.close(threadId)).toEqual(Option.some("host"));
                }),
            );

            const ydotoolCall = calls.find((call) => call.command === "ydotool");
            expect(ydotoolCall?.args).toEqual(["type", "--key-delay", "12", "--file", "-"]);
            expect(ydotoolCall?.stdin).toBe("hello");
            expect(ydotoolCall?.env?.YDOTOOL_SOCKET).toBe(socketPath);
            expect(calls.some((call) => call.command === "docker")).toBe(false);
          }),
        ),
    );
  });
});
