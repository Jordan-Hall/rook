import { describe, expect, it } from "@effect/vitest";
import {
  type ComputerTarget,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  type ProviderInteractionMode,
  RunId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ComputerService from "../computer/ComputerService.ts";
import type { ComputerAction } from "../computer/computerCommands.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const EPOCH = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const environmentId = EnvironmentId.make("environment-computer-test");
const projectId = ProjectId.make("project:computer-test");
const codexInstanceId = ProviderInstanceId.make("codex");
const fullAccessThreadId = ThreadId.make("thread:computer-full");
const autoThreadId = ThreadId.make("thread:computer-auto");
const planThreadId = ThreadId.make("thread:computer-plan");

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

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const threadScope = (
  threadId: ThreadId,
  extra?: { readonly runtimeModeCeiling?: RuntimeMode },
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider-session-${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session-${threadId}`,
    providerInstanceId: codexInstanceId,
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
  ...(extra?.runtimeModeCeiling === undefined
    ? {}
    : { runtimeModeCeiling: extra.runtimeModeCeiling }),
});

const outsideClientScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "outside-client",
  thread: undefined,
  client: {
    sessionId: "session:outside",
    label: "Outside MCP",
    access: "full-access",
    linked: false,
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const seedThread = (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
  options: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
  },
) => {
  const runId = RunId.make(`run:${threadId}`);
  return Effect.gen(function* () {
    yield* projections.apply({
      id: EventId.make(`thread:${threadId}`),
      type: "thread.created",
      threadId,
      occurredAt: EPOCH,
      payload: McpToolAccessTestkit.idleThreadProjection({
        ...McpToolAccessTestkit.liveThreadShell(threadId, options),
        projectId,
      }).thread,
    });
    yield* projections.apply({
      id: EventId.make(`run:${threadId}`),
      type: "run.updated",
      threadId,
      runId,
      occurredAt: EPOCH,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: codexInstanceId,
        modelSelection: { instanceId: codexInstanceId, model: "gpt-5" },
        providerThreadId: null,
        userMessageId: MessageId.make(`msg:${threadId}`),
        rootNodeId: null,
        activeAttemptId: null,
        status: "running",
        requestedAt: EPOCH,
        startedAt: EPOCH,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
  });
};

const makeToolkitLayer = (recordedActions?: Array<ComputerAction>) => {
  const layerSupport = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-computer-toolkit-test-",
    name: "mcp-computer-toolkit",
    environmentDescriptor: descriptorOf(environmentId, "Computer Test"),
  });
  const layerFakeComputer = Layer.effect(
    ComputerService.ComputerService,
    Effect.gen(function* () {
      const sessions = yield* Ref.make(new Map<ThreadId, ComputerService.ComputerSession>());
      const png = makePng(1280, 800);
      return ComputerService.ComputerService.of({
        open: ({ threadId, target }) =>
          Effect.gen(function* () {
            const session: ComputerService.ComputerSession =
              target === "sandbox"
                ? {
                    target: "sandbox",
                    container: "t3code-computer-deadbeef",
                    width: 1280,
                    height: 800,
                  }
                : { target: "host", width: 1280, height: 800 };
            yield* Ref.update(sessions, (map) => new Map(map).set(threadId, session));
            return session;
          }),
        session: (threadId) =>
          Ref.get(sessions).pipe(Effect.map((map) => Option.fromNullishOr(map.get(threadId)))),
        screenshot: (threadId) =>
          Ref.get(sessions).pipe(
            Effect.flatMap((map) => {
              const found = map.get(threadId);
              return found
                ? Effect.succeed({
                    target: found.target,
                    png,
                    width: found.width,
                    height: found.height,
                  })
                : Effect.fail(new ComputerService.ComputerNotOpenError());
            }),
          ),
        act: (threadId, action) =>
          Ref.get(sessions).pipe(
            Effect.flatMap((map) => {
              const found = map.get(threadId);
              if (!found) return Effect.fail(new ComputerService.ComputerNotOpenError());
              recordedActions?.push(action);
              return Effect.succeed(found);
            }),
          ),
        close: (threadId) =>
          Ref.modify(
            sessions,
            (
              map,
            ): [Option.Option<ComputerTarget>, Map<ThreadId, ComputerService.ComputerSession>] => {
              const found = map.get(threadId);
              if (!found) return [Option.none(), map];
              const next = new Map(map);
              next.delete(threadId);
              return [Option.some(found.target), next];
            },
          ),
      });
    }),
  );
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* seedThread(projections, fullAccessThreadId, { runtimeMode: "full-access" });
      yield* seedThread(projections, autoThreadId, { runtimeMode: "auto" });
      yield* seedThread(projections, planThreadId, {
        runtimeMode: "full-access",
        interactionMode: "plan",
      });
    }),
  );
  return McpHttpServer.layerComputerToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layerSeed),
    Layer.provideMerge(layerFakeComputer),
    Layer.provideMerge(layerSupport),
  );
};

const callTool = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown> = {},
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const textOf = (result: McpSchema.CallToolResult) =>
  result.content
    .filter(
      (block): block is Extract<typeof block, { readonly type: "text" }> => block.type === "text",
    )
    .map((block) => block.text)
    .join("\n");

describe("McpComputerToolkit", () => {
  it.effect("registers the four computer tools for threads and refuses outside MCP clients", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      expect(server.tools.map(({ tool }) => tool.name).toSorted()).toEqual([
        "computer_act",
        "computer_close",
        "computer_open",
        "computer_screenshot",
      ]);

      const outsideError = yield* callTool(outsideClientScope, "computer_open", {
        target: "sandbox",
      }).pipe(Effect.flip);
      expect(outsideError).toMatchObject({ _tag: "InvalidParams" });
    }).pipe(Effect.provide(makeToolkitLayer())),
  );

  it.effect("runs sandbox open, image screenshot, coordinate validation, act, and close", () => {
    const recorded: Array<ComputerAction> = [];
    return Effect.gen(function* () {
      const scope = threadScope(autoThreadId);
      const opened = yield* callTool(scope, "computer_open");
      expect(opened.isError).not.toBe(true);
      expect(JSON.parse(textOf(opened))).toMatchObject({
        target: "sandbox",
        width: 1280,
        height: 800,
        container: "t3code-computer-deadbeef",
      });

      const shot = yield* callTool(scope, "computer_screenshot");
      expect(shot.isError).toBe(false);
      const imageBlock = shot.content.find((block) => block.type === "image");
      expect(imageBlock).toBeDefined();
      expect(shot.structuredContent).toEqual({
        target: "sandbox",
        screenshot: { mimeType: "image/png", width: 1280, height: 800 },
      });

      // Bounds checks cover click, drag destinations, and scroll coordinates.
      for (const badArgs of [
        { action: "click", x: 1280, y: 10 },
        { action: "drag", x: 10, y: 10, toX: 20, toY: 800 },
        { action: "scroll", x: 1280, y: 50, deltaY: 2 },
      ]) {
        const outOfBounds = yield* callTool(scope, "computer_act", badArgs);
        expect(outOfBounds.isError).toBe(true);
        expect(textOf(outOfBounds)).toContain("1280x800");
      }

      const acted = yield* callTool(scope, "computer_act", {
        action: "click",
        x: 100,
        y: 200,
      });
      expect(acted.isError).not.toBe(true);
      expect(recorded).toEqual([
        { action: "click", x: 100, y: 200, button: "left", clickCount: 1 },
      ]);

      const closed = yield* callTool(scope, "computer_close");
      expect(closed.isError).not.toBe(true);
      expect(JSON.parse(textOf(closed))).toEqual({ closed: "sandbox" });
    }).pipe(Effect.provide(makeToolkitLayer(recorded)));
  });

  it.effect(
    "gates host target by setting (with project overrides), full-access mode, managed ceiling, and re-checks live",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const fullScope = threadScope(fullAccessThreadId);

        // Default setting is off -> denied even in full-access mode.
        const deniedByDefault = yield* callTool(fullScope, "computer_open", { target: "host" });
        expect(deniedByDefault.isError).toBe(true);
        expect(textOf(deniedByDefault)).toContain("Host computer control is off");

        // Enable via project override while global stays off.
        yield* settings.updateSettings({
          projectSettingsOverrides: { [projectId]: { enableAgentHostComputerControl: true } },
        });

        // Non-full-access runtime mode, plan mode, and capped ceiling must still be denied.
        for (const deniedScope of [
          threadScope(autoThreadId),
          threadScope(planThreadId),
          threadScope(fullAccessThreadId, { runtimeModeCeiling: "auto" }),
        ]) {
          const denied = yield* callTool(deniedScope, "computer_open", { target: "host" });
          expect(denied.isError).toBe(true);
          expect(textOf(denied)).toContain("full access");
        }

        // Full-access default thread with setting enabled opens host cleanly.
        const opened = yield* callTool(fullScope, "computer_open", { target: "host" });
        expect(opened.isError).not.toBe(true);
        expect(JSON.parse(textOf(opened))).toMatchObject({
          target: "host",
          width: 1280,
          height: 800,
        });

        // Turning off the setting takes effect on the very next screenshot and act call.
        yield* settings.updateSettings({
          projectSettingsOverrides: { [projectId]: { enableAgentHostComputerControl: false } },
        });
        const deniedShot = yield* callTool(fullScope, "computer_screenshot");
        expect(deniedShot.isError).toBe(true);
        expect(textOf(deniedShot)).toContain("Host computer control is off");

        const deniedAct = yield* callTool(fullScope, "computer_act", {
          action: "type",
          text: "nope",
        });
        expect(deniedAct.isError).toBe(true);
        expect(textOf(deniedAct)).toContain("Host computer control is off");

        // computer_close still releases the open host session even after turning the setting off.
        const closed = yield* callTool(fullScope, "computer_close");
        expect(closed.isError).not.toBe(true);
        expect(JSON.parse(textOf(closed))).toEqual({ closed: "host" });
      }).pipe(Effect.provide(makeToolkitLayer())),
  );
});
