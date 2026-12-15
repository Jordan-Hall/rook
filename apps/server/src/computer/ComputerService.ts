/**
 * Gives a thread a desktop to see and drive: a disposable container (sandbox) or, when the user
 * allows it, their own Wayland desktop (host). Access checks live in the MCP handlers; this
 * service only runs the engine and tracks which containers it started.
 */
import type { ComputerTarget, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import {
  type ComputerAction,
  SANDBOX_DOCKERFILE,
  SANDBOX_READY_SCRIPT,
  SANDBOX_SCREENSHOT_SCRIPT,
  parseGeometry,
  pngDimensions,
  sandboxRunArgs,
  xdotoolArgs,
  ydotoolCalls,
} from "./computerCommands.ts";

/** The target cannot run here. `reason` is written for the agent. */
export class ComputerUnavailableError extends Schema.TaggedError<ComputerUnavailableError>()(
  "ComputerUnavailableError",
  {
    target: Schema.Literals(["sandbox", "host"]),
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export class ComputerNotOpenError extends Schema.TaggedError<ComputerNotOpenError>()(
  "ComputerNotOpenError",
  {},
) {
  override get message(): string {
    return "No computer is open in this thread. Call computer_open first.";
  }
}

export class ComputerCommandError extends Schema.TaggedError<ComputerCommandError>()(
  "ComputerCommandError",
  {
    target: Schema.Literals(["sandbox", "host"]),
    operation: Schema.String,
    exitCode: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.exitCode === undefined
      ? `Computer ${this.operation} failed.`
      : `Computer ${this.operation} failed with exit code ${this.exitCode}.`;
  }
}

export type ComputerError = ComputerUnavailableError | ComputerNotOpenError | ComputerCommandError;

export interface ComputerSession {
  readonly target: ComputerTarget;
  /** The sandbox container's name. */
  readonly container?: string;
  readonly width: number;
  readonly height: number;
}

export interface ComputerScreenshot {
  readonly target: ComputerTarget;
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export class ComputerService extends Context.Service<
  ComputerService,
  {
    /** Opens the thread's computer, or returns the one already open on that target. */
    readonly open: (input: {
      readonly threadId: ThreadId;
      readonly target: ComputerTarget;
    }) => Effect.Effect<ComputerSession, ComputerError>;
    readonly session: (threadId: ThreadId) => Effect.Effect<Option.Option<ComputerSession>>;
    readonly screenshot: (threadId: ThreadId) => Effect.Effect<ComputerScreenshot, ComputerError>;
    readonly act: (
      threadId: ThreadId,
      action: ComputerAction,
    ) => Effect.Effect<ComputerSession, ComputerError>;
    /** Closes the thread's computer; the sandbox container is removed. Returns what was open. */
    readonly close: (threadId: ThreadId) => Effect.Effect<Option.Option<ComputerTarget>>;
  }
>()("t3/computer/ComputerService") {}

interface SandboxSession extends ComputerSession {
  readonly target: "sandbox";
  readonly container: string;
  readonly containerId: string;
}

interface HostSession extends ComputerSession {
  readonly target: "host";
  readonly screenshotTool: "grim" | "cosmic-screenshot";
  readonly env: NodeJS.ProcessEnv;
}

type Session = SandboxSession | HostSession;

const IMAGE_REPOSITORY = "t3code-computer";
const BUILD_TIMEOUT = "15 minutes";
const COMMAND_TIMEOUT = "30 seconds";

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const image = `${IMAGE_REPOSITORY}:${(yield* (yield* Digest.Digest).digestHex(Digest.sha256, new TextEncoder().encode(SANDBOX_DOCKERFILE))).slice(0, 12)}`;
  const sessions = yield* Ref.make(new Map<ThreadId, Session>());
  // Opening and closing change the map and start or stop containers; acting only reads it.
  const lifecycle = yield* Semaphore.make(1);

  const run = Effect.fn("ComputerService.run")(function* (
    target: ComputerTarget,
    operation: string,
    input: ProcessRunner.ProcessRunInput,
  ) {
    const output = yield* runner
      .run({ timeout: COMMAND_TIMEOUT, ...input })
      .pipe(Effect.mapError((cause) => new ComputerCommandError({ target, operation, cause })));
    if (output.code !== 0) {
      return yield* new ComputerCommandError({
        target,
        operation,
        ...(output.code === null ? {} : { exitCode: output.code }),
      });
    }
    return output.stdout;
  });

  const docker = (
    operation: string,
    args: ReadonlyArray<string>,
    extra?: Partial<ProcessRunner.ProcessRunInput>,
  ) => run("sandbox", operation, { ...extra, command: "docker", args });

  const which = (command: string, env?: NodeJS.ProcessEnv) =>
    resolveCommandPath(command, env === undefined ? {} : { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const requireDocker = Effect.fn("ComputerService.requireDocker")(function* () {
    if ((yield* which("docker")) === null) {
      return yield* new ComputerUnavailableError({
        target: "sandbox",
        reason:
          "The sandbox needs Docker (or a Docker-compatible engine with the docker CLI) on the machine running T3 Code, and none is installed. Ask the user to install it.",
      });
    }
    yield* docker("docker check", ["version", "--format", "{{.Server.Version}}"]).pipe(
      Effect.mapError(
        (cause) =>
          new ComputerUnavailableError({
            target: "sandbox",
            reason:
              "The docker CLI is installed, but its engine did not answer. Ask the user to start Docker.",
            cause,
          }),
      ),
    );
  });

  const ensureImage = Effect.fn("ComputerService.ensureImage")(function* () {
    const present = yield* runner
      .run({ command: "docker", args: ["image", "inspect", image], timeout: COMMAND_TIMEOUT })
      .pipe(
        Effect.map((output) => output.code === 0),
        Effect.orElseSucceed(() => false),
      );
    if (!present) {
      yield* Effect.logInfo("Building the computer sandbox image", { image });
      yield* docker("image build", ["build", "--tag", image, "-"], {
        stdin: SANDBOX_DOCKERFILE,
        timeout: BUILD_TIMEOUT,
        outputMode: "truncate",
      });
    }
    return image;
  });

  const stopContainer = (containerId: string) =>
    runner
      .run({
        command: "docker",
        args: ["stop", "--time", "1", containerId],
        timeout: COMMAND_TIMEOUT,
      })
      .pipe(
        Effect.flatMap((output) =>
          output.code === 0
            ? Effect.void
            : Effect.logWarning("Could not stop a computer sandbox", {
                containerId,
                exitCode: output.code,
              }),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Could not stop a computer sandbox", { containerId, cause }),
        ),
      );

  const openSandbox = Effect.fn("ComputerService.openSandbox")(function* (threadId: ThreadId) {
    yield* requireDocker();
    const image = yield* ensureImage();
    const name = `t3code-computer-${Buffer.from(yield* random.randomBytes(4)).toString("hex")}`;
    const containerId = (yield* docker("start", sandboxRunArgs({ image, name, threadId }))).trim();
    const geometry = yield* Effect.gen(function* () {
      const parsed = parseGeometry(
        yield* docker("display check", ["exec", containerId, "sh", "-c", SANDBOX_READY_SCRIPT]),
      );
      if (!parsed) {
        return yield* new ComputerCommandError({ target: "sandbox", operation: "display check" });
      }
      return parsed;
    }).pipe(Effect.onError(() => stopContainer(containerId)));
    return {
      target: "sandbox",
      container: name,
      containerId,
      ...geometry,
    } satisfies SandboxSession;
  });

  const ydotoolSocket = (env: NodeJS.ProcessEnv, uid: number | undefined) =>
    env.YDOTOOL_SOCKET ??
    (env.XDG_RUNTIME_DIR
      ? path.join(env.XDG_RUNTIME_DIR, ".ydotool_socket")
      : uid === undefined
        ? "/tmp/.ydotool_socket"
        : `/run/user/${uid}/.ydotool_socket`);

  const hostUnsupported = (reason: string) =>
    new ComputerUnavailableError({
      target: "host",
      reason: `${reason} Use the sandbox (target sandbox) instead.`,
    });

  const captureHost = Effect.fn("ComputerService.captureHost")(function* (session: HostSession) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const directory = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-computer-" })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ComputerCommandError({ target: "host", operation: "screenshot", cause }),
            ),
          );
        let file = path.join(directory, "screen.png");
        if (session.screenshotTool === "grim") {
          yield* run("host", "screenshot", {
            command: "grim",
            args: [file],
            env: session.env,
          });
        } else {
          // Saves without a prompt or notification and prints the file it wrote.
          const printed = yield* run("host", "screenshot", {
            command: "cosmic-screenshot",
            args: [
              "--interactive=false",
              "--modal=false",
              "--notify=false",
              "--save-dir",
              directory,
            ],
            env: session.env,
          });
          file = printed.trim() || file;
          if (path.dirname(file) !== directory) {
            return yield* new ComputerCommandError({ target: "host", operation: "screenshot" });
          }
        }
        return yield* fs
          .readFile(file)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ComputerCommandError({ target: "host", operation: "screenshot", cause }),
            ),
          );
      }),
    );
  });

  const openHost = Effect.fn("ComputerService.openHost")(function* () {
    if ((yield* HostProcess.Platform) !== "linux") {
      return yield* hostUnsupported("Host computer control supports Linux Wayland desktops only.");
    }
    const env = yield* HostProcess.Environment;
    if (env.XDG_SESSION_TYPE !== "wayland" || !env.WAYLAND_DISPLAY) {
      return yield* hostUnsupported(
        "Host computer control needs T3 Code running inside a Wayland desktop session, and this server has no WAYLAND_DISPLAY.",
      );
    }
    if ((yield* which("ydotool", env)) === null) {
      return yield* hostUnsupported(
        "Host computer control needs ydotool and a running ydotoold for input, and ydotool is not installed.",
      );
    }
    const socket = ydotoolSocket(env, yield* HostProcess.UserId);
    if (!(yield* fs.exists(socket).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* hostUnsupported(
        `Host computer control needs ydotoold running, and its socket ${socket} does not exist.`,
      );
    }
    const screenshotTool =
      (yield* which("grim", env)) !== null
        ? ("grim" as const)
        : (yield* which("cosmic-screenshot", env)) !== null
          ? ("cosmic-screenshot" as const)
          : undefined;
    if (!screenshotTool) {
      return yield* hostUnsupported(
        "Host computer control needs grim (wlroots desktops) or cosmic-screenshot (COSMIC) for screenshots, and neither is installed.",
      );
    }
    const base = {
      target: "host" as const,
      screenshotTool,
      env: { ...env, YDOTOOL_SOCKET: socket },
    };
    const size = pngDimensions(yield* captureHost({ ...base, width: 0, height: 0 }));
    if (!size) {
      return yield* new ComputerCommandError({ target: "host", operation: "screenshot" });
    }
    return { ...base, ...size } satisfies HostSession;
  });

  const publicSession = (session: Session): ComputerSession =>
    session.target === "sandbox"
      ? {
          target: "sandbox",
          container: session.container,
          width: session.width,
          height: session.height,
        }
      : { target: "host", width: session.width, height: session.height };

  const current = (threadId: ThreadId) =>
    Ref.get(sessions).pipe(Effect.map((map) => Option.fromNullishOr(map.get(threadId))));

  const requireSession = (threadId: ThreadId) =>
    current(threadId).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new ComputerNotOpenError()),
          onSome: Effect.succeed,
        }),
      ),
    );

  const closeSession = (session: Session) =>
    session.target === "sandbox" ? stopContainer(session.containerId) : Effect.void;

  const close: ComputerService["Service"]["close"] = Effect.fn("ComputerService.close")(
    function* (threadId) {
      return yield* lifecycle.withPermits(1)(
        Effect.gen(function* () {
          const open = yield* current(threadId);
          if (Option.isNone(open)) return Option.none();
          yield* Ref.update(sessions, (map) => {
            const next = new Map(map);
            next.delete(threadId);
            return next;
          });
          yield* closeSession(open.value);
          return Option.some(open.value.target);
        }),
      );
    },
  );

  const open: ComputerService["Service"]["open"] = Effect.fn("ComputerService.open")(
    function* (input) {
      return yield* lifecycle.withPermits(1)(
        Effect.gen(function* () {
          const existing = yield* current(input.threadId);
          if (Option.isSome(existing)) {
            if (existing.value.target === input.target) return publicSession(existing.value);
            yield* Ref.update(sessions, (map) => {
              const next = new Map(map);
              next.delete(input.threadId);
              return next;
            });
            yield* closeSession(existing.value);
          }
          const session: Session = yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const opened: Session =
                input.target === "sandbox"
                  ? yield* restore(openSandbox(input.threadId))
                  : yield* restore(openHost());
              yield* Ref.update(sessions, (map) => new Map(map).set(input.threadId, opened));
              return opened;
            }),
          );
          return publicSession(session);
        }),
      );
    },
  );

  const screenshot: ComputerService["Service"]["screenshot"] = Effect.fn(
    "ComputerService.screenshot",
  )(function* (threadId) {
    const session = yield* requireSession(threadId);
    const png =
      session.target === "sandbox"
        ? Buffer.from(
            yield* docker(
              "screenshot",
              ["exec", session.containerId, "sh", "-c", SANDBOX_SCREENSHOT_SCRIPT],
              { maxOutputBytes: 32 * 1024 * 1024 },
            ),
            "base64",
          )
        : yield* captureHost(session);
    const size = pngDimensions(png);
    if (!size) {
      return yield* new ComputerCommandError({ target: session.target, operation: "screenshot" });
    }
    return { target: session.target, png, ...size };
  });

  const act: ComputerService["Service"]["act"] = Effect.fn("ComputerService.act")(
    function* (threadId, action) {
      const session = yield* requireSession(threadId);
      if (session.target === "sandbox") {
        yield* docker(action.action, [
          "exec",
          session.containerId,
          "xdotool",
          ...xdotoolArgs(action),
        ]);
      } else {
        for (const call of ydotoolCalls(action)) {
          yield* run("host", action.action, {
            command: "ydotool",
            args: call.args,
            env: session.env,
            ...(call.stdin === undefined ? {} : { stdin: call.stdin }),
          });
        }
      }
      return publicSession(session);
    },
  );

  // Stop only the containers this server started, by id.
  yield* Effect.addFinalizer(() =>
    Ref.get(sessions).pipe(
      Effect.flatMap((map) =>
        Effect.forEach(
          [...map.values()].flatMap((session) =>
            session.target === "sandbox" ? [session.containerId] : [],
          ),
          stopContainer,
          { concurrency: "unbounded", discard: true },
        ),
      ),
    ),
  );

  return ComputerService.of({
    open,
    session: Effect.fn("ComputerService.session")(function* (threadId) {
      return Option.map(yield* current(threadId), publicSession);
    }),
    screenshot,
    act,
    close,
  });
});

export const layer = Layer.effect(ComputerService, make);
