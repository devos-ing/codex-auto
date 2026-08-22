import { describe, expect, test } from "bun:test";
import { runBenchmarkCli } from "../../src/app/benchmark-cli.ts";
import type { BenchmarkRequest } from "../../src/features/benchmark/benchmark-coordinator.ts";
import type { BenchmarkRun, BenchmarkTrial } from "../../src/features/benchmark/benchmark.ts";
import type { BenchmarkLedger } from "../../src/features/benchmark/benchmark-ledger.ts";

function createStatusFixture() {
  const run: BenchmarkRun = {
    id: "bench-status",
    task: "task",
    repoPath: "/repo",
    baseCommit: "abc",
    mode: "trial",
    repetitionCount: 1,
    orderSeed: 7,
    controllerVersion: "0.1",
    controllerCommit: "commit",
    codexVersion: "codex",
    baseline: { model: "model", effort: "high" },
    acceptanceCommands: ["check"],
    keepWorktrees: false,
    status: "running",
    createdAt: "2026-08-21T00:00:00.000Z",
    updatedAt: "2026-08-21T00:00:01.000Z",
  };
  const trials: BenchmarkTrial[] = [
    {
      id: "normal-0",
      benchmarkId: run.id,
      variant: "normal",
      repetition: 0,
      orderIndex: 1,
      status: "scheduled",
      autoRunId: null,
      attempts: [],
      participantMetrics: null,
      verification: null,
      quality: null,
      evaluatorMetrics: null,
      diffPatch: "",
      error: null,
      startedAt: null,
      completedAt: null,
    },
    {
      id: "auto-0",
      benchmarkId: run.id,
      variant: "auto",
      repetition: 0,
      orderIndex: 0,
      status: "running",
      autoRunId: "run-auto",
      attempts: [],
      participantMetrics: null,
      verification: null,
      quality: null,
      evaluatorMetrics: null,
      diffPatch: "",
      error: null,
      startedAt: "2026-08-21T00:00:00.000Z",
      completedAt: null,
    },
  ];
  const lines: string[] = [];
  const errors: string[] = [];
  const reads = { benchmark: 0, trials: 0 };
  const coordinator = {
    create: async (): Promise<BenchmarkRun> => run,
    approve: async (): Promise<BenchmarkRun> => run,
    resume: async (): Promise<BenchmarkRun> => run,
  };
  const ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials"> = {
    getBenchmark: () => {
      reads.benchmark += 1;
      return run;
    },
    listTrials: () => {
      reads.trials += 1;
      return trials;
    },
  };
  return {
    run,
    lines,
    errors,
    reads,
    dependencies: {
      coordinator,
      ledger,
      terminal: {
        write: (line: string) => lines.push(line),
        writeError: (line: string) => errors.push(line),
      },
    },
  };
}

describe("benchmark CLI", () => {
  test("accepts the short approval option and repeated verification commands", async () => {
    const requests: BenchmarkRequest[] = [];
    const coordinator = {
      create: async (input: BenchmarkRequest): Promise<BenchmarkRun> => {
        requests.push(input);
        return {
          id: "bench-1",
          task: input.task,
          repoPath: input.repoPath,
          baseCommit: "abc",
          mode: input.mode,
          repetitionCount: 1,
          orderSeed: input.orderSeed,
          controllerVersion: "0.1",
          controllerCommit: "commit",
          codexVersion: "codex",
          baseline: input.baseline,
          acceptanceCommands: input.acceptanceCommands,
          keepWorktrees: input.keepWorktrees,
          status: "created",
          createdAt: "2026-08-21T00:00:00.000Z",
          updatedAt: "2026-08-21T00:00:00.000Z",
        };
      },
      approve: async (): Promise<BenchmarkRun> => {
        throw new Error("not used");
      },
      resume: async (): Promise<BenchmarkRun> => {
        throw new Error("not used");
      },
    };
    const ledger = { getBenchmark: () => null, listTrials: () => [] } as Pick<
      BenchmarkLedger,
      "getBenchmark" | "listTrials"
    >;
    const terminal = { write: (): void => undefined, writeError: (): void => undefined };

    const exitCode = await runBenchmarkCli(
      ["task", "real task", "-y", "--verify", "bun test", "--verify", "bun run typecheck"],
      { coordinator, ledger, terminal },
    );

    expect(exitCode).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ approved: true, acceptanceCommands: ["bun test", "bun run typecheck"] });
  });

  test("creates an approval-gated benchmark with durable retention policy", async () => {
    const lines: string[] = [];
    const requests: string[] = [];
    const coordinator = {
      create: async (input: BenchmarkRequest): Promise<BenchmarkRun> => {
        requests.push(JSON.stringify(input));
        return {
          id: "bench-1",
          task: input.task,
          repoPath: input.repoPath,
          baseCommit: "abc",
          mode: input.mode,
          repetitionCount: 1,
          orderSeed: input.orderSeed,
          controllerVersion: "0.1",
          controllerCommit: "commit",
          codexVersion: "codex",
          baseline: input.baseline,
          acceptanceCommands: input.acceptanceCommands,
          keepWorktrees: input.keepWorktrees,
          status: "awaiting_approval",
          createdAt: "2026-08-21T00:00:00.000Z",
          updatedAt: "2026-08-21T00:00:00.000Z",
        };
      },
      approve: async (): Promise<BenchmarkRun> => {
        throw new Error("not used");
      },
      resume: async (): Promise<BenchmarkRun> => {
        throw new Error("not used");
      },
    };
    const ledger = { getBenchmark: () => null, listTrials: () => [] } as Pick<
      BenchmarkLedger,
      "getBenchmark" | "listTrials"
    >;
    const exitCode = await runBenchmarkCli(
      ["task", "real task", "--repo", "/repo", "--verify", "bun test", "--keep-worktrees"],
      { coordinator, ledger, terminal: { write: (line) => lines.push(line), writeError: (line) => lines.push(line) } },
    );
    expect(exitCode).toBe(0);
    expect(requests[0]).toContain("real task");
    expect(requests[0]).toContain('"keepWorktrees":true');
    expect(lines.join("\n")).toContain("benchmark approve bench-1");
  });

  test("supports approve, resume, status, and both report formats", async () => {
    const lines: string[] = [];
    let approvals = 0;
    let resumes = 0;
    const run: BenchmarkRun = {
      id: "bench-1",
      task: "task",
      repoPath: "/repo",
      baseCommit: "abc",
      mode: "trial",
      repetitionCount: 1,
      orderSeed: 7,
      controllerVersion: "0.1",
      controllerCommit: "commit",
      codexVersion: "codex",
      baseline: { model: "model", effort: "high" },
      acceptanceCommands: ["check"],
      keepWorktrees: false,
      status: "completed_with_invalid_trials",
      createdAt: "2026-08-21T00:00:00.000Z",
      updatedAt: "2026-08-21T00:00:01.000Z",
    };
    const coordinator = {
      create: async (): Promise<BenchmarkRun> => run,
      approve: async (): Promise<BenchmarkRun> => {
        approvals += 1;
        return run;
      },
      resume: async (): Promise<BenchmarkRun> => {
        resumes += 1;
        return run;
      },
    };
    const ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials"> = {
      getBenchmark: () => run,
      listTrials: () => [
        {
          id: "auto-0",
          benchmarkId: run.id,
          variant: "auto",
          repetition: 0,
          orderIndex: 0,
          status: "invalid",
          autoRunId: null,
          attempts: [],
          participantMetrics: null,
          verification: null,
          quality: null,
          evaluatorMetrics: null,
          diffPatch: "",
          error: "network failed",
          startedAt: null,
          completedAt: null,
        },
      ],
    };
    const terminal = { write: (line: string) => lines.push(line), writeError: (line: string) => lines.push(line) };

    for (const argv of [
      ["approve", run.id],
      ["resume", run.id],
      ["status", run.id],
      ["report", run.id, "--format", "markdown"],
      ["report", run.id, "--format", "json"],
    ]) {
      expect(await runBenchmarkCli(argv, { coordinator, ledger, terminal })).toBe(0);
    }
    expect(approvals).toBe(1);
    expect(resumes).toBe(1);
    expect(lines.join("\n")).toContain("# Real-task benchmark report");
    expect(lines.join("\n")).toContain('"benchmark"');
  });

  test("preserves the benchmark status text output byte for byte", async () => {
    const fixture = createStatusFixture();

    expect(await runBenchmarkCli(["status", fixture.run.id], fixture.dependencies)).toBe(0);

    expect(fixture.errors).toEqual([]);
    expect(fixture.lines).toEqual([
      "Benchmark bench-status: running",
      "normal repetition 0: scheduled",
      "auto repetition 0: running",
    ]);
  });

  test("renders one ordered and validated benchmark status JSON line", async () => {
    const fixture = createStatusFixture();

    expect(await runBenchmarkCli(["status", fixture.run.id, "--format", "json"], fixture.dependencies)).toBe(0);

    expect(fixture.errors).toEqual([]);
    expect(fixture.lines).toEqual([
      '{"id":"bench-status","status":"running","trials":[{"variant":"normal","repetition":0,"status":"scheduled"},{"variant":"auto","repetition":0,"status":"running"}]}',
    ]);
    expect(fixture.lines[0]).not.toContain("\n");
    expect(JSON.parse(fixture.lines[0]!)).toEqual({
      id: "bench-status",
      status: "running",
      trials: [
        { variant: "normal", repetition: 0, status: "scheduled" },
        { variant: "auto", repetition: 0, status: "running" },
      ],
    });
  });

  test("rejects malformed status arguments before reading the ledger", async () => {
    const invalidArguments = [["--format"], ["--format", "yaml"], ["extra"], ["--format", "json", "extra"]];

    for (const suffix of invalidArguments) {
      const fixture = createStatusFixture();
      expect(await runBenchmarkCli(["status", fixture.run.id, ...suffix], fixture.dependencies)).toBe(1);
      expect(fixture.reads).toEqual({ benchmark: 0, trials: 0 });
      expect(fixture.lines).toEqual([]);
      expect(fixture.errors).toEqual(["Benchmark command failed. Run with --help to inspect supported usage."]);
    }
  });

  test("preserves the text header when reading trials fails", async () => {
    const fixture = createStatusFixture();
    fixture.dependencies.ledger.listTrials = () => {
      throw new Error("trial read failed");
    };

    expect(await runBenchmarkCli(["status", fixture.run.id], fixture.dependencies)).toBe(1);

    expect(fixture.lines).toEqual(["Benchmark bench-status: running"]);
    expect(fixture.errors).toEqual(["Benchmark command failed. Run with --help to inspect supported usage."]);
  });

  test("writes no partial JSON when reading trials fails", async () => {
    const fixture = createStatusFixture();
    fixture.dependencies.ledger.listTrials = () => {
      throw new Error("trial read failed");
    };

    expect(await runBenchmarkCli(["status", fixture.run.id, "--format", "json"], fixture.dependencies)).toBe(1);

    expect(fixture.lines).toEqual([]);
    expect(fixture.errors).toEqual(["Benchmark command failed. Run with --help to inspect supported usage."]);
  });

  test("rejects a task without an acceptance command", async () => {
    const coordinator = {
      create: async (): Promise<BenchmarkRun> => {
        throw new Error("must not create");
      },
      approve: async (): Promise<BenchmarkRun> => {
        throw new Error("not used");
      },
      resume: async (): Promise<BenchmarkRun> => {
        throw new Error("not used");
      },
    };
    const ledger = { getBenchmark: () => null, listTrials: () => [] } as Pick<
      BenchmarkLedger,
      "getBenchmark" | "listTrials"
    >;
    const lines: string[] = [];
    expect(
      await runBenchmarkCli(["task", "missing verification"], {
        coordinator,
        ledger,
        terminal: { write: (line) => lines.push(line), writeError: (line) => lines.push(line) },
      }),
    ).toBe(1);
    expect(lines.join("\n")).toContain("failed");
  });

  test("completes a durable fake benchmark", async () => {
    const benchmarkId = "bench-durable";
    const lines: string[] = [];
    let run: BenchmarkRun | null = null;
    const trials: BenchmarkTrial[] = [];
    const coordinator = {
      create: async (input: BenchmarkRequest): Promise<BenchmarkRun> => {
        run = {
          id: benchmarkId,
          task: input.task,
          repoPath: input.repoPath,
          baseCommit: "abc",
          mode: input.mode,
          repetitionCount: 1,
          orderSeed: input.orderSeed,
          controllerVersion: "0.1",
          controllerCommit: "commit",
          codexVersion: "codex",
          baseline: input.baseline,
          acceptanceCommands: input.acceptanceCommands,
          keepWorktrees: input.keepWorktrees,
          status: "awaiting_approval",
          createdAt: "2026-08-21T00:00:00.000Z",
          updatedAt: "2026-08-21T00:00:00.000Z",
        };
        return run;
      },
      approve: async (id: string): Promise<BenchmarkRun> => {
        if (run === null || id !== run.id) throw new Error("benchmark missing");
        run = { ...run, status: "completed_with_invalid_trials", updatedAt: "2026-08-21T00:00:01.000Z" };
        if (trials.length === 0) {
          for (const [orderIndex, variant] of (["auto", "normal"] as const).entries())
            trials.push({
              id: `${variant}-0`,
              benchmarkId,
              variant,
              repetition: 0,
              orderIndex,
              status: "invalid",
              autoRunId: null,
              attempts: [],
              participantMetrics: null,
              verification: null,
              quality: null,
              evaluatorMetrics: null,
              diffPatch: "",
              error: "fake infrastructure failure",
              startedAt: null,
              completedAt: null,
            });
        }
        return run;
      },
      resume: async (id: string): Promise<BenchmarkRun> => {
        if (run === null || id !== run.id) throw new Error("benchmark missing");
        return run;
      },
    };
    const ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials"> = {
      getBenchmark: () => run,
      listTrials: () => trials,
    };
    const terminal = { write: (line: string) => lines.push(line), writeError: (line: string) => lines.push(line) };
    const commands = [
      ["task", "real task", "--repo", "/repo", "--verify", "bun run check"],
      ["approve", benchmarkId],
      ["status", benchmarkId],
      ["resume", benchmarkId],
      ["report", benchmarkId, "--format", "markdown"],
      ["report", benchmarkId, "--format", "json"],
    ];
    for (const command of commands) expect(await runBenchmarkCli(command, { coordinator, ledger, terminal })).toBe(0);
    expect(trials).toHaveLength(2);
    expect(new Set(trials.map((trial) => trial.id)).size).toBe(2);
    expect(lines.join("\n")).toContain(benchmarkId);
    expect(lines.join("\n")).toContain("# Real-task benchmark report");
  });
});
