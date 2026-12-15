import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  TEST_MODEL_SELECTION,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitedThreadCommand, limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
    modelSelection: TEST_MODEL_SELECTION,
    projectId: ProjectId.make("project:limited"),
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            orchestrator.streamDomainEvents.pipe(
              Stream.filter(predicate),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          });
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          assert.equal(cancelled, cancelStatus);
          yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

describe("limitedThreadCommand failover", () => {
  const fallback = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-fable-5-1",
  };
  const fallbackProvider = {
    instanceId: fallback.instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-19T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as const;

  it.each([
    ["switches to the fallback model", true, [fallbackProvider], "message.dispatch"],
    ["waits for the reset when no model is free", true, [], "thread.metadata.update"],
    ["waits for the reset with failover off", false, [fallbackProvider], "thread.metadata.update"],
  ] as const)("%s", (_name, failoverLimitedThreads, providers, expected) => {
    const command = limitedThreadCommand(
      failedThread(HOUR_MS, -HOUR_MS),
      {
        ...DEFAULT_SERVER_SETTINGS,
        autoResumeLimitedThreads: true,
        failoverLimitedThreads,
        fallbackModelSelection: fallback,
      },
      providers,
      nowMs,
    );
    assert.equal(command?.type, expected);
    if (command?.type === "message.dispatch") assert.deepEqual(command.modelSelection, fallback);
  });
});

it.effect(
  "dispatches failover through Orchestrator for armed and resetAt-less usage-limited threads",
  () =>
    Effect.gen(function* () {
      const startMs = Date.parse("2026-07-01T09:00:00.000Z");
      yield* TestClock.setTime(startMs);
      const startAt = DateTime.makeUnsafe(startMs);
      const resetAt = DateTime.formatIso(DateTime.makeUnsafe(startMs + HOUR_MS));
      const fallback = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-fable-5-1",
      };
      const fallbackProvider = {
        instanceId: fallback.instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready" as const,
        auth: { status: "authenticated" as const },
        checkedAt: DateTime.formatIso(startAt),
        models: [],
        slashCommands: [],
        skills: [],
      };
      const settings = {
        autoResumeLimitedThreads: true,
        failoverLimitedThreads: true,
        fallbackModelSelection: fallback,
        snoozeLimitedThreads: false,
      };

      const stubAdapter = (instanceId: ProviderInstanceId, driver: ProviderDriverKind) =>
        ({
          instanceId,
          driver,
          getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
          openSession: () => Effect.die("No provider process needed for failover dispatch test"),
        }) as ProviderAdapter.ProviderAdapter["Service"];
      const databaseLayer = SqlitePersistence.layerMemory;
      const baseRuntime = ProviderReplayHarness.layerWithRegistry(
        { name: "usage-limit-failover-e2e" },
        ProviderAdapterRegistry.layerFromAdapters([
          stubAdapter(TEST_MODEL_SELECTION.instanceId, ProviderDriverKind.make("codex")),
          stubAdapter(fallback.instanceId, ProviderDriverKind.make("claudeAgent")),
        ]),
        { databaseLayer, runEffectWorker: false, settings },
      );
      const providerRegistryLayer = Layer.succeed(
        ProviderRegistry.ProviderRegistry,
        ProviderRegistry.ProviderRegistry.of({
          getProviders: Effect.succeed([fallbackProvider]),
          refresh: Effect.fn("test.refresh")(() => Effect.succeed([fallbackProvider])),
          refreshInstance: Effect.fn("test.refreshInstance")(() =>
            Effect.succeed([fallbackProvider]),
          ),
          reloadSecretsAndRefresh: Effect.fn("test.reloadSecretsAndRefresh")(() =>
            Effect.succeed([fallbackProvider]),
          ),
          rebuildMissingAndRefresh: Effect.succeed([fallbackProvider]),
          applySecretAndRefresh: Effect.fn("test.applySecretAndRefresh")(() =>
            Effect.succeed([fallbackProvider]),
          ),
          prepareUpdate: Effect.fn("test.prepareUpdate")(() => Effect.void),
          refreshAfterUpdate: Effect.fn("test.refreshAfterUpdate")(() =>
            Effect.succeed([fallbackProvider]),
          ),
          refreshWorkspaceSnapshot: Effect.fn("test.refreshWorkspaceSnapshot")(() =>
            Effect.succeed([fallbackProvider]),
          ),
          runtimeModeLimits: Effect.fn("test.runtimeModeLimits")(() => Effect.succeed([])),
          invalidateModelCaches: Effect.fn("test.invalidateModelCaches")(() => Effect.void),
          refreshModelCatalog: Effect.void,
          refreshUsageLimits: Effect.fn("test.refreshUsageLimits")(() => Effect.void),
          getProviderMaintenanceCapabilitiesForInstance: Effect.fn("test.maint")(() =>
            Effect.die("unused"),
          ),
          setProviderMaintenanceActionState: Effect.fn("test.maintState")(() => Effect.succeed([])),
          streamChanges: Stream.empty,
        }),
      );
      const workerDeps = Layer.mergeAll(
        baseRuntime,
        providerRegistryLayer,
        Scheduler.layer,
        ServerSettings.layerTest(settings),
      );

      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        const orchestrator = yield* Orchestrator.OrchestratorV2;

        // 1) Already armed waiting for a future resetAt.
        const armedThreadId = ThreadId.make("thread:failover-armed");
        const armedRunId = RunId.make("run:failover-armed");
        const armedRun = makeRun(armedThreadId, armedRunId, startAt, {
          status: "failed",
          completedAt: startAt,
        });
        yield* sink.write({
          events: [
            threadCreatedEvent(
              "event:failover-armed:thread",
              makeThread(armedThreadId, startAt, {
                limitRecovery: { runId: armedRunId, resetAt, autoResume: true },
              }),
              startAt,
            ),
            runEvent("event:failover-armed:run", "run.created", armedRun, startAt),
            turnItemUpdatedEvent(
              "event:failover-armed:err",
              {
                id: TurnItemId.make("item:failover-armed:err"),
                threadId: armedThreadId,
                runId: armedRunId,
                nodeId: armedRun.rootNodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "failed",
                title: null,
                startedAt: startAt,
                completedAt: startAt,
                updatedAt: startAt,
                type: "error",
                failure: {
                  class: "usage_limit",
                  message: "Rate limit hit",
                  code: "usageLimitExceeded",
                  retryable: null,
                  resetAt,
                },
              },
              startAt,
            ),
          ],
        });

        // 2) Fresh usage-limit failure without a resetAt timestamp.
        const noResetThreadId = ThreadId.make("thread:failover-no-reset");
        const noResetRunId = RunId.make("run:failover-no-reset");
        const noResetRun = makeRun(noResetThreadId, noResetRunId, startAt, {
          status: "failed",
          completedAt: startAt,
        });
        yield* sink.write({
          events: [
            threadCreatedEvent(
              "event:failover-no-reset:thread",
              makeThread(noResetThreadId, startAt),
              startAt,
            ),
            runEvent("event:failover-no-reset:run", "run.created", noResetRun, startAt),
            turnItemUpdatedEvent(
              "event:failover-no-reset:err",
              {
                id: TurnItemId.make("item:failover-no-reset:err"),
                threadId: noResetThreadId,
                runId: noResetRunId,
                nodeId: noResetRun.rootNodeId,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "failed",
                title: null,
                startedAt: startAt,
                completedAt: startAt,
                updatedAt: startAt,
                type: "error",
                failure: {
                  class: "usage_limit",
                  message: "Quota exhausted",
                  code: "usageLimitExceeded",
                  retryable: null,
                  resetAt: null,
                },
              },
              startAt,
            ),
          ],
        });

        yield* Layer.build(UsageLimitRecoveryWorker.layer);
        yield* TestClock.adjust("5 seconds");

        for (const threadId of [armedThreadId, noResetThreadId]) {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(projection.thread.modelSelection, fallback);
          assert.equal(projection.runs.length, 2);
          assert.deepEqual(projection.runs[1]?.modelSelection, fallback);
          assert.equal(projection.runs[1]?.usageLimitContinuationOfRunId, projection.runs[0]?.id);
        }
      }).pipe(Effect.provide(workerDeps));
    }),
);
