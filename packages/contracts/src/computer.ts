import * as Schema from "effect/Schema";

import { NonNegativeInt } from "./baseSchemas.ts";

export const ComputerTarget = Schema.Literals(["sandbox", "host"]);
export type ComputerTarget = typeof ComputerTarget.Type;

export const ComputerToolOpenInput = Schema.Struct({
  target: Schema.optional(
    ComputerTarget.annotate({
      description:
        "`sandbox` (default): a disposable Linux desktop in a container, with Firefox and a terminal. `host`: the user's own desktop; only when they asked for it and turned it on in Settings.",
    }),
  ),
});
export type ComputerToolOpenInput = typeof ComputerToolOpenInput.Type;

export const ComputerToolOpenResult = Schema.Struct({
  target: ComputerTarget,
  width: Schema.Int,
  height: Schema.Int,
  /** The sandbox container, for `docker exec`. Absent on the host. */
  container: Schema.optional(Schema.String),
  quickStart: Schema.String,
});
export type ComputerToolOpenResult = typeof ComputerToolOpenResult.Type;

export const ComputerToolScreenshotResult = Schema.Struct({
  target: ComputerTarget,
  screenshot: Schema.Struct({
    mimeType: Schema.Literal("image/png"),
    data: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
  }),
});
export type ComputerToolScreenshotResult = typeof ComputerToolScreenshotResult.Type;

/** One flat shape for every action. The server checks the fields each action needs. */
export const ComputerToolActInput = Schema.Struct({
  action: Schema.Literals(["click", "move", "type", "key", "scroll", "drag"]),
  x: Schema.optional(NonNegativeInt),
  y: Schema.optional(NonNegativeInt),
  toX: Schema.optional(NonNegativeInt),
  toY: Schema.optional(NonNegativeInt),
  button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
  clickCount: Schema.optional(Schema.Int),
  text: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  deltaX: Schema.optional(Schema.Int),
  deltaY: Schema.optional(Schema.Int),
});
export type ComputerToolActInput = typeof ComputerToolActInput.Type;

export const ComputerToolActResult = Schema.Struct({
  target: ComputerTarget,
  action: ComputerToolActInput.fields.action,
});
export type ComputerToolActResult = typeof ComputerToolActResult.Type;

export const ComputerToolCloseInput = Schema.Struct({
  target: Schema.optional(
    ComputerTarget.annotate({ description: "Only close this target. Default: whatever is open." }),
  ),
});
export type ComputerToolCloseInput = typeof ComputerToolCloseInput.Type;

export const ComputerToolCloseResult = Schema.Struct({
  closed: Schema.optional(ComputerTarget),
});
export type ComputerToolCloseResult = typeof ComputerToolCloseResult.Type;

export class ComputerToolUnavailableError extends Schema.TaggedError<ComputerToolUnavailableError>()(
  "ComputerToolUnavailableError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}
