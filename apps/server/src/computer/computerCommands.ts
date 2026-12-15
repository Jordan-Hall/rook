/**
 * Pure command construction for the computer tools: the sandbox image, the docker calls that run
 * it, and how each action maps to xdotool (sandbox, X11) or ydotool (host, Wayland uinput).
 */
import type { ComputerToolActInput } from "@t3tools/contracts";

/** A validated `computer_act` input. */
export type ComputerAction =
  | {
      readonly action: "click";
      readonly x: number;
      readonly y: number;
      readonly button: ComputerButton;
      readonly clickCount: number;
    }
  | { readonly action: "move"; readonly x: number; readonly y: number }
  | { readonly action: "type"; readonly text: string }
  | { readonly action: "key"; readonly keys: ReadonlyArray<ComputerKey> }
  | {
      readonly action: "scroll";
      readonly at: { readonly x: number; readonly y: number } | undefined;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | {
      readonly action: "drag";
      readonly x: number;
      readonly y: number;
      readonly toX: number;
      readonly toY: number;
    };

type ComputerButton = "left" | "right" | "middle";

/** One key of a combination, as an X keysym and a Linux evdev code. */
export interface ComputerKey {
  readonly keysym: string;
  readonly code: number;
}

const MAX_TYPE_CHARS = 4000;
const MAX_SCROLL_STEPS = 50;

const LETTER_CODES: Readonly<Record<string, number>> = {
  q: 16,
  w: 17,
  e: 18,
  r: 19,
  t: 20,
  y: 21,
  u: 22,
  i: 23,
  o: 24,
  p: 25,
  a: 30,
  s: 31,
  d: 32,
  f: 33,
  g: 34,
  h: 35,
  j: 36,
  k: 37,
  l: 38,
  z: 44,
  x: 45,
  c: 46,
  v: 47,
  b: 48,
  n: 49,
  m: 50,
};

const key = (keysym: string, code: number): ComputerKey => ({ keysym, code });

const NAMED_KEYS: Readonly<Record<string, ComputerKey>> = {
  ctrl: key("Control_L", 29),
  control: key("Control_L", 29),
  alt: key("Alt_L", 56),
  shift: key("Shift_L", 42),
  super: key("Super_L", 125),
  meta: key("Super_L", 125),
  cmd: key("Super_L", 125),
  win: key("Super_L", 125),
  enter: key("Return", 28),
  return: key("Return", 28),
  tab: key("Tab", 15),
  escape: key("Escape", 1),
  esc: key("Escape", 1),
  backspace: key("BackSpace", 14),
  delete: key("Delete", 111),
  del: key("Delete", 111),
  insert: key("Insert", 110),
  home: key("Home", 102),
  end: key("End", 107),
  pageup: key("Prior", 104),
  pagedown: key("Next", 109),
  up: key("Up", 103),
  down: key("Down", 108),
  left: key("Left", 105),
  right: key("Right", 106),
  space: key("space", 57),
  minus: key("minus", 12),
  "-": key("minus", 12),
  equal: key("equal", 13),
  "=": key("equal", 13),
  "[": key("bracketleft", 26),
  "]": key("bracketright", 27),
  ";": key("semicolon", 39),
  "'": key("apostrophe", 40),
  "`": key("grave", 41),
  "\\": key("backslash", 43),
  ",": key("comma", 51),
  comma: key("comma", 51),
  ".": key("period", 52),
  period: key("period", 52),
  "/": key("slash", 53),
  slash: key("slash", 53),
};

const FUNCTION_KEY_CODES = [59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 87, 88];

function parseKey(name: string): ComputerKey | undefined {
  const lower = name.toLowerCase().replaceAll("_", "");
  const named = NAMED_KEYS[lower];
  if (named) return named;
  const letter = LETTER_CODES[lower];
  if (letter !== undefined) return key(lower, letter);
  if (/^[0-9]$/.test(lower)) return key(lower, lower === "0" ? 11 : Number(lower) + 1);
  const fn = /^f([1-9]|1[0-2])$/.exec(lower);
  if (fn) return key(`F${fn[1]}`, FUNCTION_KEY_CODES[Number(fn[1]) - 1]!);
  return undefined;
}

/** Parses `ctrl+shift+t`, `Enter` or `alt+F4`; the error names the key it does not know. */
export function parseKeyCombo(combo: string): ReadonlyArray<ComputerKey> | string {
  const names = combo.split("+").map((part) => part.trim());
  if (names.length === 0 || names.some((name) => name === "")) {
    return `Key '${combo.slice(0, 40)}' is empty or malformed. Use names joined by '+', such as ctrl+l or Enter.`;
  }
  const keys: Array<ComputerKey> = [];
  for (const name of names) {
    const parsed = parseKey(name);
    if (!parsed) {
      return `Unknown key '${name.slice(0, 40)}'. Use letters, digits, F1-F12, Enter, Tab, Escape, Backspace, Delete, Home, End, PageUp, PageDown, arrow names, Space and the modifiers ctrl, alt, shift and super. Use action type for text.`;
    }
    keys.push(parsed);
  }
  return keys;
}

const point = (input: ComputerToolActInput, field: string) =>
  input.x === undefined || input.y === undefined ? `${field} needs x and y.` : undefined;

/** Checks the fields each action needs. Returns the error text for the agent when they are wrong. */
export function toComputerAction(input: ComputerToolActInput): ComputerAction | string {
  switch (input.action) {
    case "click": {
      const missing = point(input, "click");
      if (missing) return missing;
      const clickCount = input.clickCount ?? 1;
      if (clickCount < 1 || clickCount > 3) return "clickCount must be 1, 2 or 3.";
      return {
        action: "click",
        x: input.x!,
        y: input.y!,
        button: input.button ?? "left",
        clickCount,
      };
    }
    case "move": {
      const missing = point(input, "move");
      return missing ?? { action: "move", x: input.x!, y: input.y! };
    }
    case "type": {
      if (input.text === undefined || input.text === "") return "type needs non-empty text.";
      if (input.text.length > MAX_TYPE_CHARS) {
        return `type takes at most ${MAX_TYPE_CHARS} characters at a time; split the text.`;
      }
      return { action: "type", text: input.text };
    }
    case "key": {
      if (input.key === undefined) return "key needs key, such as ctrl+l or Enter.";
      const keys = parseKeyCombo(input.key);
      return typeof keys === "string" ? keys : { action: "key", keys };
    }
    case "scroll": {
      const deltaX = input.deltaX ?? 0;
      const deltaY = input.deltaY ?? 0;
      if (deltaX === 0 && deltaY === 0) return "scroll needs a non-zero deltaX or deltaY.";
      if (Math.abs(deltaX) > MAX_SCROLL_STEPS || Math.abs(deltaY) > MAX_SCROLL_STEPS) {
        return `scroll moves at most ${MAX_SCROLL_STEPS} wheel steps each way.`;
      }
      if ((input.x === undefined) !== (input.y === undefined)) return "Pass x and y together.";
      return {
        action: "scroll",
        at: input.x === undefined ? undefined : { x: input.x, y: input.y! },
        deltaX,
        deltaY,
      };
    }
    case "drag": {
      if (
        input.x === undefined ||
        input.y === undefined ||
        input.toX === undefined ||
        input.toY === undefined
      ) {
        return "drag needs x, y, toX and toY.";
      }
      return { action: "drag", x: input.x, y: input.y, toX: input.toX, toY: input.toY };
    }
  }
}

const X_BUTTONS: Readonly<Record<ComputerButton, string>> = { left: "1", middle: "2", right: "3" };

/** The xdotool arguments for one action, run inside the sandbox's X display. */
export function xdotoolArgs(action: ComputerAction): ReadonlyArray<string> {
  const move = (x: number, y: number) => ["mousemove", "--sync", String(x), String(y)];
  switch (action.action) {
    case "click":
      return [
        ...move(action.x, action.y),
        "click",
        "--repeat",
        String(action.clickCount),
        X_BUTTONS[action.button],
      ];
    case "move":
      return move(action.x, action.y);
    case "type":
      return ["type", "--delay", "12", "--", action.text];
    case "key":
      return ["key", "--clearmodifiers", "--", action.keys.map((k) => k.keysym).join("+")];
    case "scroll": {
      // X maps wheel steps to buttons 4 (up), 5 (down), 6 (left) and 7 (right).
      const steps = (delta: number, negative: string, positive: string) =>
        delta === 0
          ? []
          : ["click", "--repeat", String(Math.abs(delta)), delta < 0 ? negative : positive];
      return [
        ...(action.at ? move(action.at.x, action.at.y) : []),
        ...steps(action.deltaY, "4", "5"),
        ...steps(action.deltaX, "6", "7"),
      ];
    }
    case "drag": {
      const midX = Math.round((action.x + action.toX) / 2);
      const midY = Math.round((action.y + action.toY) / 2);
      return [
        ...move(action.x, action.y),
        "mousedown",
        "1",
        ...move(midX, midY),
        ...move(action.toX, action.toY),
        "mouseup",
        "1",
      ];
    }
  }
}

const UINPUT_BUTTONS: Readonly<Record<ComputerButton, number>> = {
  left: 0x00,
  right: 0x01,
  middle: 0x02,
};
const BUTTON_DOWN = 0x40;
const BUTTON_UP = 0x80;
const hex = (value: number) => `0x${value.toString(16).toUpperCase()}`;

/** One ydotool call; `stdin` carries text so ydotool reads it without escape processing. */
export interface YdotoolCall {
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
}

/** The ydotool calls for one action on the host. ydotool does not chain, so this is a list. */
export function ydotoolCalls(action: ComputerAction): ReadonlyArray<YdotoolCall> {
  const move = (x: number, y: number): YdotoolCall => ({
    args: ["mousemove", "--absolute", "-x", String(x), "-y", String(y)],
  });
  switch (action.action) {
    case "click":
      return [
        move(action.x, action.y),
        {
          args: [
            "click",
            "--repeat",
            String(action.clickCount),
            "--next-delay",
            "40",
            hex(UINPUT_BUTTONS[action.button] | BUTTON_DOWN | BUTTON_UP),
          ],
        },
      ];
    case "move":
      return [move(action.x, action.y)];
    case "type":
      return [{ args: ["type", "--key-delay", "12", "--file", "-"], stdin: action.text }];
    case "key":
      return [
        {
          args: [
            "key",
            ...action.keys.map((k) => `${k.code}:1`),
            ...[...action.keys].reverse().map((k) => `${k.code}:0`),
          ],
        },
      ];
    case "scroll":
      // uinput wheels count up and right as positive; deltaY counts down as positive.
      return [
        ...(action.at ? [move(action.at.x, action.at.y)] : []),
        {
          args: ["mousemove", "--wheel", "-x", String(action.deltaX), "-y", String(-action.deltaY)],
        },
      ];
    case "drag":
      return [
        move(action.x, action.y),
        { args: ["click", hex(UINPUT_BUTTONS.left | BUTTON_DOWN)] },
        move(Math.round((action.x + action.toX) / 2), Math.round((action.y + action.toY) / 2)),
        move(action.toX, action.toY),
        { args: ["click", hex(UINPUT_BUTTONS.left | BUTTON_UP)] },
      ];
  }
}

/** The sandbox image. Its tag hashes this text, so editing it builds a new image. */
export const SANDBOX_DOCKERFILE = `FROM debian:bookworm-slim
RUN apt-get update \\
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \\
    xvfb jwm xterm xdotool scrot x11-utils firefox-esr fonts-dejavu-core ca-certificates \\
  && rm -rf /var/lib/apt/lists/* \\
  && useradd -m -s /bin/bash agent
USER agent
WORKDIR /home/agent
ENV DISPLAY=:0
CMD ["sh", "-c", "Xvfb :0 -screen 0 \${T3_SCREEN:-1280x800x24} -nolisten tcp & for i in $(seq 1 100); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done; jwm & xterm -fa 'DejaVu Sans Mono' -fs 12 & exec sleep infinity"]
`;

const SANDBOX_LABEL = "t3code.computer";

/** `docker run` arguments for a thread's sandbox. Nothing from the host is mounted. */
export function sandboxRunArgs(input: {
  readonly image: string;
  readonly name: string;
  readonly threadId: string;
}): ReadonlyArray<string> {
  return [
    "run",
    "--detach",
    "--rm",
    "--init",
    "--name",
    input.name,
    "--label",
    `${SANDBOX_LABEL}=${input.threadId}`,
    "--shm-size",
    "512m",
    "--security-opt",
    "no-new-privileges",
    input.image,
  ];
}

/** Waits for the X display and initial window, then prints its size as `<width> <height>`. */
export const SANDBOX_READY_SCRIPT =
  "for i in $(seq 1 100); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done; for i in $(seq 1 50); do xdotool search --onlyvisible --name . >/dev/null 2>&1 && break; sleep 0.1; done; xdotool getdisplaygeometry";

/** Captures the display and prints the PNG as base64, since docker exec output is read as text. */
export const SANDBOX_SCREENSHOT_SCRIPT =
  'f=$(mktemp --suffix=.png) && scrot --overwrite "$f" && base64 -w0 "$f"; s=$?; rm -f "$f"; exit $s';

export function parseGeometry(
  output: string,
): { readonly width: number; readonly height: number } | undefined {
  const match = /^(\d+)\s+(\d+)\s*$/.exec(output.trim());
  return match ? { width: Number(match[1]), height: Number(match[2]) } : undefined;
}

export function pngDimensions(png: Uint8Array): { width: number; height: number } | undefined {
  if (png.length < 24) return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const isPng =
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452;
  return isPng ? { width: view.getUint32(16), height: view.getUint32(20) } : undefined;
}
