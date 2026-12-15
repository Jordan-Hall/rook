import {
  ComputerToolActInput,
  ComputerToolActResult,
  ComputerToolCloseInput,
  ComputerToolCloseResult,
  ComputerToolOpenInput,
  ComputerToolOpenResult,
  ComputerToolScreenshotResult,
  ComputerToolUnavailableError,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ComputerService from "../../../computer/ComputerService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  ServerSettings.ServerSettingsService,
  ComputerService.ComputerService,
];

export const ComputerToolFailure = Schema.Union([
  ComputerToolUnavailableError,
  OrchestratorMcpFailure,
]);

const ComputerOpenTool = Tool.make("computer_open", {
  description:
    "Open a desktop for this thread to see with `computer_screenshot` and drive with `computer_act`. Default `sandbox`: a new Linux desktop in a container with Firefox and a terminal; nothing from this machine is in it, and `computer_close` deletes it. `host` drives the user's real desktop: use it only when the user asks, and only after they turn it on in Settings. For pages you serve use `preview_*`; for commands use your shell.",
  parameters: ComputerToolOpenInput,
  success: ComputerToolOpenResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Open computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ComputerScreenshotTool = Tool.make("computer_screenshot", {
  description:
    "Get a PNG of the open computer's screen. `computer_act` coordinates are pixels in this image.",
  // An empty struct serializes as `anyOf [object, array]`, which some
  // providers reject and then drop every tool on the server with it.
  parameters: Schema.Struct({
    reason: Schema.optional(
      Schema.String.annotate({ description: "Optional note on what you are checking." }),
    ),
  }),
  success: ComputerToolScreenshotResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Screenshot computer")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerActTool = Tool.make("computer_act", {
  description:
    "Use the open computer's mouse and keyboard, then call `computer_screenshot` to check the result. click: `x`, `y`, optional `button`, `clickCount` 1 to 3. move: `x`, `y`. type: literal `text` into the focused window. key: one combination in `key`, such as `ctrl+l`, `Enter` or `alt+F4`. scroll: wheel steps, positive `deltaY` down and positive `deltaX` right, at `x`, `y` if given. drag: left button from `x`, `y` to `toX`, `toY`.",
  parameters: ComputerToolActInput,
  success: ComputerToolActResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Act on computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ComputerCloseTool = Tool.make("computer_close", {
  description:
    "Close this thread's computer. A sandbox is deleted with everything in it; the host desktop is only released.",
  parameters: ComputerToolCloseInput,
  success: ComputerToolCloseResult,
  failure: ComputerToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Close computer")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ComputerStandardToolkit = Toolkit.make(
  ComputerOpenTool,
  ComputerActTool,
  ComputerCloseTool,
);
export const ComputerScreenshotToolkit = Toolkit.make(ComputerScreenshotTool);
export const ComputerToolkit = Toolkit.make(
  ComputerOpenTool,
  ComputerScreenshotTool,
  ComputerActTool,
  ComputerCloseTool,
);
