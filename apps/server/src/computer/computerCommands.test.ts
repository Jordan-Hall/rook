import { describe, expect, it } from "vite-plus/test";

import {
  type ComputerAction,
  parseGeometry,
  parseKeyCombo,
  pngDimensions,
  sandboxRunArgs,
  toComputerAction,
  xdotoolArgs,
  ydotoolCalls,
} from "./computerCommands.ts";

const action = (input: Parameters<typeof toComputerAction>[0]): ComputerAction => {
  const parsed = toComputerAction(input);
  if (typeof parsed === "string") throw new Error(parsed);
  return parsed;
};

describe("toComputerAction", () => {
  it("names the field an action is missing", () => {
    expect(toComputerAction({ action: "click", x: 3 })).toBe("click needs x and y.");
    expect(toComputerAction({ action: "drag", x: 1, y: 1, toX: 2 })).toBe(
      "drag needs x, y, toX and toY.",
    );
    expect(toComputerAction({ action: "type", text: "" })).toBe("type needs non-empty text.");
    expect(toComputerAction({ action: "scroll", x: 4 })).toBe(
      "scroll needs a non-zero deltaX or deltaY.",
    );
    expect(toComputerAction({ action: "scroll", x: 4, deltaY: 2 })).toBe("Pass x and y together.");
    expect(toComputerAction({ action: "click", x: 1, y: 1, clickCount: 4 })).toBe(
      "clickCount must be 1, 2 or 3.",
    );
  });

  it("rejects a key it cannot press", () => {
    expect(toComputerAction({ action: "key", key: "ctrl+hyper" })).toMatch(/^Unknown key 'hyper'/);
    expect(toComputerAction({ action: "key", key: "ctrl+" })).toMatch(/empty or malformed/);
  });
});

describe("parseKeyCombo", () => {
  it("maps names to X keysyms and evdev codes, case-insensitively", () => {
    expect(parseKeyCombo("Ctrl+Shift+T")).toEqual([
      { keysym: "Control_L", code: 29 },
      { keysym: "Shift_L", code: 42 },
      { keysym: "t", code: 20 },
    ]);
    expect(parseKeyCombo("alt+F4")).toEqual([
      { keysym: "Alt_L", code: 56 },
      { keysym: "F4", code: 62 },
    ]);
    expect(parseKeyCombo("page_down")).toEqual([{ keysym: "Next", code: 109 }]);
    expect(parseKeyCombo("0")).toEqual([{ keysym: "0", code: 11 }]);
    expect(parseKeyCombo("F12")).toEqual([{ keysym: "F12", code: 88 }]);
  });
});

describe("xdotoolArgs", () => {
  it("moves before clicking and repeats the button", () => {
    expect(
      xdotoolArgs(action({ action: "click", x: 10, y: 20, button: "right", clickCount: 2 })),
    ).toEqual(["mousemove", "--sync", "10", "20", "click", "--repeat", "2", "3"]);
  });

  it("types text after -- so a leading dash is not an option", () => {
    expect(xdotoolArgs(action({ action: "type", text: "-rf hello" }))).toEqual([
      "type",
      "--delay",
      "12",
      "--",
      "-rf hello",
    ]);
  });

  it("presses a combination by keysym", () => {
    expect(xdotoolArgs(action({ action: "key", key: "ctrl+l" }))).toEqual([
      "key",
      "--clearmodifiers",
      "--",
      "Control_L+l",
    ]);
  });

  it("scrolls with wheel buttons: 4 up, 5 down, 6 left, 7 right", () => {
    expect(xdotoolArgs(action({ action: "scroll", x: 5, y: 6, deltaY: 3, deltaX: -2 }))).toEqual([
      "mousemove",
      "--sync",
      "5",
      "6",
      "click",
      "--repeat",
      "3",
      "5",
      "click",
      "--repeat",
      "2",
      "6",
    ]);
    expect(xdotoolArgs(action({ action: "scroll", deltaY: -1 }))).toEqual([
      "click",
      "--repeat",
      "1",
      "4",
    ]);
  });

  it("drags with the left button held through a midpoint", () => {
    expect(xdotoolArgs(action({ action: "drag", x: 0, y: 0, toX: 100, toY: 50 }))).toEqual([
      "mousemove",
      "--sync",
      "0",
      "0",
      "mousedown",
      "1",
      "mousemove",
      "--sync",
      "50",
      "25",
      "mousemove",
      "--sync",
      "100",
      "50",
      "mouseup",
      "1",
    ]);
  });
});

describe("ydotoolCalls", () => {
  it("clicks at an absolute position with a down-and-up button code", () => {
    expect(ydotoolCalls(action({ action: "click", x: 7, y: 8, button: "middle" }))).toEqual([
      { args: ["mousemove", "--absolute", "-x", "7", "-y", "8"] },
      { args: ["click", "--repeat", "1", "--next-delay", "40", "0xC2"] },
    ]);
  });

  it("presses keys in order and releases them in reverse", () => {
    expect(ydotoolCalls(action({ action: "key", key: "ctrl+shift+t" }))).toEqual([
      { args: ["key", "29:1", "42:1", "20:1", "20:0", "42:0", "29:0"] },
    ]);
  });

  it("types from stdin, where ydotool does not process escapes", () => {
    expect(ydotoolCalls(action({ action: "type", text: "a\\nb" }))).toEqual([
      { args: ["type", "--key-delay", "12", "--file", "-"], stdin: "a\\nb" },
    ]);
  });

  it("inverts deltaY, since uinput counts wheel up as positive", () => {
    expect(ydotoolCalls(action({ action: "scroll", deltaY: 3, deltaX: 1 }))).toEqual([
      { args: ["mousemove", "--wheel", "-x", "1", "-y", "-3"] },
    ]);
  });

  it("drags with separate left-button down and up events", () => {
    expect(
      ydotoolCalls(action({ action: "drag", x: 0, y: 0, toX: 10, toY: 10 })).map((call) =>
        call.args.join(" "),
      ),
    ).toEqual([
      "mousemove --absolute -x 0 -y 0",
      "click 0x40",
      "mousemove --absolute -x 5 -y 5",
      "mousemove --absolute -x 10 -y 10",
      "click 0x80",
    ]);
  });
});

describe("sandboxRunArgs", () => {
  it("labels the container with its thread and mounts nothing from the host", () => {
    const args = sandboxRunArgs({ image: "t3code-computer:abc", name: "box", threadId: "t-1" });
    expect(args).toEqual([
      "run",
      "--detach",
      "--rm",
      "--init",
      "--name",
      "box",
      "--label",
      "t3code.computer=t-1",
      "--shm-size",
      "512m",
      "--security-opt",
      "no-new-privileges",
      "t3code-computer:abc",
    ]);
    expect(args.some((arg) => /^(-v|--volume|--mount|--privileged)/.test(arg))).toBe(false);
  });
});

describe("parseGeometry", () => {
  it("reads xdotool getdisplaygeometry output", () => {
    expect(parseGeometry("1280 800\n")).toEqual({ width: 1280, height: 800 });
    expect(parseGeometry("Error: Can't open display")).toBeUndefined();
  });
});

describe("pngDimensions", () => {
  it("reads the IHDR size and rejects other data", () => {
    const png = new Uint8Array(24);
    const view = new DataView(png.buffer);
    view.setUint32(0, 0x89504e47);
    view.setUint32(4, 0x0d0a1a0a);
    view.setUint32(12, 0x49484452);
    view.setUint32(16, 1920);
    view.setUint32(20, 1200);
    expect(pngDimensions(png)).toEqual({ width: 1920, height: 1200 });
    expect(pngDimensions(new Uint8Array(24))).toBeUndefined();
  });
});
