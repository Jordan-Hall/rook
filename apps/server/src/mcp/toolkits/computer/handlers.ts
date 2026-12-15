import {
  type ComputerTarget,
  ComputerToolUnavailableError,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ComputerService from "../../../computer/ComputerService.ts";
import { toComputerAction } from "../../../computer/computerCommands.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertFullAccessNamingLink } from "../../linkOrigin.ts";
import { assertLiveCaller, loadCaller } from "../../threadAccess.ts";
import { ComputerScreenshotToolkit, ComputerStandardToolkit, ComputerToolkit } from "./tools.ts";

/**
 * The host desktop is the user's own machine: every host call re-checks that the thread runs with
 * full access and that the user turned host control on for its project, so turning either off
 * takes effect on the next call.
 */
const requireHostControl = Effect.fn("computer.requireHostControl")(function* () {
  const context = yield* loadCaller();
  if (context.caller === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_credential_required",
      message: "Host computer control needs an agent running inside a T3 Code thread.",
    });
  }
  yield* assertLiveCaller(context);
  if (
    context.scope.runtimeModeCeiling !== undefined &&
    context.scope.runtimeModeCeiling !== "full-access"
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Host computer control needs full access mode, which this environment's managed policy caps. Use the sandbox instead.",
    });
  }
  yield* assertFullAccessNamingLink(
    context,
    "Host computer control needs this thread in full access mode. Use the sandbox, or ask the user to switch the thread to full access.",
    "control this machine's host desktop",
  );
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings.pipe(
    Effect.mapError(
      (cause) =>
        new ComputerToolUnavailableError({
          reason: "Could not read T3 Code settings, so host computer control stays off.",
          cause,
        }),
    ),
  );
  if (
    !resolveProjectSettings(settings, context.caller.projectId).settings
      .enableAgentHostComputerControl
  ) {
    return yield* new ComputerToolUnavailableError({
      reason:
        "Host computer control is off for this project. Use the sandbox, or ask the user to turn on Agent host computer control in Settings > Devices.",
    });
  }
});

const threadId = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "The computer tools")),
  Effect.map((scope) => scope.thread.threadId),
);

const toToolError = (error: ComputerService.ComputerError): ComputerToolUnavailableError => {
  switch (error._tag) {
    case "ComputerUnavailableError":
    case "ComputerNotOpenError":
      return new ComputerToolUnavailableError({ reason: error.message, cause: error });
    case "ComputerCommandError":
      return new ComputerToolUnavailableError({
        reason: [
          error.message,
          error.operation === "screenshot" || error.operation === "start"
            ? "Call computer_close, then computer_open, if it keeps failing."
            : "Take a screenshot to check the screen before retrying.",
        ].join(" "),
        cause: error,
      });
  }
};

const openedSession = Effect.fn("computer.openedSession")(function* () {
  const computers = yield* ComputerService.ComputerService;
  const session = yield* computers.session(yield* threadId);
  if (Option.isNone(session)) {
    return yield* new ComputerToolUnavailableError({
      reason: "No computer is open in this thread. Call computer_open first.",
    });
  }
  if (session.value.target === "host") yield* requireHostControl();
  return session.value;
});

const quickStart = (session: ComputerService.ComputerSession) =>
  session.target === "sandbox"
    ? [
        `A ${session.width}x${session.height} Linux desktop (JWM window manager) is open in container ${session.container}. It starts with a terminal; Firefox is installed (run firefox from the terminal, or docker exec ${session.container} sh -c 'firefox <url> &').`,
        "Call computer_screenshot to look, then computer_act to click, type, press keys, scroll and drag. Coordinates are screenshot pixels.",
        `For commands, prefer your shell: docker exec ${session.container} sh -c '<command>'. Copy files in with docker cp. Nothing from this machine is mounted.`,
        "Call computer_close when you are done; it deletes the container.",
      ].join("\n")
    : [
        `You are driving the user's own ${session.width}x${session.height} desktop. They can see and interrupt everything you do. Act only on what they asked for; do not open, read or change anything else.`,
        "Call computer_screenshot to look, then computer_act. Coordinates are screenshot pixels. Pointer moves can land off target when the desktop scales or accelerates the pointer: screenshot after each click, and prefer keyboard shortcuts.",
        "type assumes a US keyboard layout. Call computer_close when you are done.",
      ].join("\n");

const handlers = {
  computer_open: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const target: ComputerTarget = input.target ?? "sandbox";
      if (target === "host") yield* requireHostControl();
      const computers = yield* ComputerService.ComputerService;
      const session = yield* computers
        .open({ threadId: yield* threadId, target })
        .pipe(Effect.mapError(toToolError));
      return {
        target: session.target,
        width: session.width,
        height: session.height,
        ...(session.container === undefined ? {} : { container: session.container }),
        quickStart: quickStart(session),
      };
    }),
  ),
  computer_screenshot: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      yield* openedSession();
      const computers = yield* ComputerService.ComputerService;
      const shot = yield* computers.screenshot(yield* threadId).pipe(Effect.mapError(toToolError));
      return {
        target: shot.target,
        screenshot: {
          mimeType: "image/png" as const,
          data: Buffer.from(shot.png).toString("base64"),
          width: shot.width,
          height: shot.height,
        },
      };
    }),
  ),
  computer_act: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const action = toComputerAction(input);
      if (typeof action === "string") {
        return yield* new ComputerToolUnavailableError({ reason: action });
      }
      const session = yield* openedSession();
      if (
        ("x" in action && (action.x >= session.width || action.y >= session.height)) ||
        ("toX" in action && (action.toX >= session.width || action.toY >= session.height)) ||
        ("at" in action &&
          action.at !== undefined &&
          (action.at.x >= session.width || action.at.y >= session.height))
      ) {
        return yield* new ComputerToolUnavailableError({
          reason: `Coordinates must be inside the ${session.width}x${session.height} screen.`,
        });
      }
      const computers = yield* ComputerService.ComputerService;
      yield* computers.act(yield* threadId, action).pipe(Effect.mapError(toToolError));
      return { target: session.target, action: input.action };
    }),
  ),
  computer_close: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const computers = yield* ComputerService.ComputerService;
      const id = yield* threadId;
      const session = yield* computers.session(id);
      if (Option.isNone(session)) return {};
      if (input.target !== undefined && input.target !== session.value.target) return {};
      const closed = yield* computers.close(id);
      return Option.isSome(closed) ? { closed: closed.value } : {};
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ComputerToolkit.tools>;

const { computer_screenshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(ComputerStandardToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(ComputerScreenshotToolkit, {
  computer_screenshot,
});
