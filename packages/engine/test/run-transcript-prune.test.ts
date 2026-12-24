import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  CATCH_UP_CLOSE_AT_STRICT,
  catchUpBar,
  continuableEnd,
  continueRun,
  insertMessage,
  overruledHere,
  pruneEndedRunTranscripts,
  RUN_STOPPED_TRANSCRIPT_KEPT_DAYS,
  RUN_TRANSCRIPT_KEPT_DAYS,
  runAuthority,
  runAuthorityById,
} from "../src";
import { runItselfReadOutside } from "../src/outside";
import { type Fixture, setup } from "./fixtures";

const DAY_MS = 86_400_000;

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

async function seedRun(
  fx: Fixture,
  opts: {
    status: "queued" | "running" | "waiting_approval" | "waiting_input" | "done" | "failed" | "canceled";
    ageDays: number;
    finished?: boolean;
    transcript?: Record<string, unknown> | null;
  },
) {
  const trigger = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: `seed-${opts.status}-${opts.ageDays}`,
  });
  const at = new Date(Date.now() - opts.ageDays * DAY_MS);
  const [row] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: opts.status,
      transcript: opts.transcript ?? { messages: [{ role: "user", content: "big payload" }] },
      createdAt: at,
      finishedAt: opts.finished === false ? null : at,
    })
    .returning({ id: schema.agentRuns.id });
  if (!row) throw new Error("expected inserted agent_run row");
  return row.id;
}

const FULL = {
  messages: [{ role: "user", content: "big payload" }],
  savedTools: [{ id: "t1", text: "big result" }],
  system: [{ text: "big prompt" }, { text: "memory", refresh: true }],
  request: "a person's words",
  lastPosted: "a reply",
  harnessTried: ["Bash(ls curl )", "Read(notes)"],
};

const runOf = async (fx: Fixture, id: string) => {
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, id));
  if (!run) throw new Error(`missing agent_run ${id}`);
  return run;
};

test("drops the conversation of runs ended before the window, never of a recent, stopped or active one", async () => {
  f = await setup();
  const seed = (status: Parameters<typeof seedRun>[1]["status"], ageDays: number, finished = true) =>
    seedRun(f, { status, ageDays, finished, transcript: FULL });
  const pruned = [
    await seed("done", RUN_TRANSCRIPT_KEPT_DAYS + 2),
    await seed("failed", RUN_STOPPED_TRANSCRIPT_KEPT_DAYS + 1),
    await seed("canceled", RUN_STOPPED_TRANSCRIPT_KEPT_DAYS + 5, false),
    await seedRun(f, { status: "done", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 2, transcript: { system: FULL.system } }),
  ];
  const kept = [
    await seed("done", RUN_TRANSCRIPT_KEPT_DAYS - 1),
    await seed("canceled", RUN_TRANSCRIPT_KEPT_DAYS + 2),
    await seed("failed", RUN_TRANSCRIPT_KEPT_DAYS + 2),
    await seed("waiting_input", RUN_STOPPED_TRANSCRIPT_KEPT_DAYS + 10, false),
    await seed("running", RUN_STOPPED_TRANSCRIPT_KEPT_DAYS + 10, false),
  ];

  expect(await pruneEndedRunTranscripts(f.db, { batch: 2 })).toBe(pruned.length);
  for (const id of pruned) {
    expect((await runOf(f, id)).transcript).toEqual({ pruned: true });
  }
  for (const id of kept) expect((await runOf(f, id)).transcript).toEqual(FULL);
  expect(await pruneEndedRunTranscripts(f.db)).toBe(0);
});

test("a pruned run keeps who is behind it and what holds its mission", async () => {
  f = await setup();
  const facts = {
    followThroughVerdict: "waiting",
    detachedWaits: [{ waitId: "w", kind: "consultation", from: "@ada", at: "2026-01-01T00:00:00.000Z" }],
    promptKey: "hash",
    repo: "owner/repo",
    deniedRepo: "owner/other",
    accountSwitch: { from: { id: "a", name: "A" }, to: { id: "b", name: "B" }, cause: "limit" },
    accountMove: { from: "a", to: "b", tried: ["a"] },
  };
  const id = await seedRun(f, {
    status: "done",
    ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 1,
    transcript: { ...FULL, steeredBy: f.owner.id, steeredRelayed: true, ...facts },
  });
  const app = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: "nobody is behind this",
  });
  await f.db.update(schema.agentRuns).set({ triggerMessageId: app.id }).where(eq(schema.agentRuns.id, id));
  const before = await runAuthority(f.db, await runOf(f, id));
  expect(before).toEqual({ kind: "person", personId: f.owner.id, relayed: true });

  expect(await pruneEndedRunTranscripts(f.db)).toBe(1);
  const after = await runOf(f, id);
  expect(await runAuthority(f.db, after)).toEqual(before);
  // Read without its transcript, as a list of consultations does.
  expect(await runAuthorityById(f.db, f.org.id, id)).toEqual(before);
  expect(after.transcript).toEqual({
    steeredBy: f.owner.id,
    steeredRelayed: true,
    ...facts,
    pruned: true,
  });
});

test("a pruned run that read from outside still counts as one, without its commands", async () => {
  f = await setup();
  for (const line of [
    "WebFetch(https://a.example)",
    "WebSearch",
    "Bash( curl -H 'Authorization: x' a.example)",
    "Bash(gh pr view)",
  ]) {
    const transcript = { ...FULL, harnessTried: ["Read(notes)", line] };
    const id = await seedRun(f, { status: "done", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 1, transcript });
    expect(await runItselfReadOutside(f.db, f.org.id, id)).toBe(true);
    expect(await pruneEndedRunTranscripts(f.db)).toBe(1);
    expect(await runItselfReadOutside(f.db, f.org.id, id)).toBe(true);
    expect((await runOf(f, id)).transcript).toEqual({ harnessTried: ["WebFetch"], pruned: true });
  }
});

test("a catch-up answered anyway still holds the check after its run is pruned", async () => {
  f = await setup();
  const overruledAt = new Date(Date.now() - 3 * DAY_MS).toISOString();
  const catchUpTriage = { calls: 1, outcome: "closed", overruledAt, brief: "a person's words", askers: [] };
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    ids.push(
      await seedRun(f, { status: "done", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 1, transcript: { catchUpTriage } }),
    );
  }
  const at = await runOf(f, ids[0] ?? "");
  const next = { ...at, id: crypto.randomUUID() };
  const read = async () => [await catchUpBar(f.db, f.org.id), await overruledHere(f.db, next)];
  expect(await read()).toEqual([CATCH_UP_CLOSE_AT_STRICT, true]);
  expect(await pruneEndedRunTranscripts(f.db)).toBe(ids.length);
  expect(await read()).toEqual([CATCH_UP_CLOSE_AT_STRICT, true]);
  expect((await runOf(f, at.id)).transcript).toEqual({
    pruned: true,
    catchUpTriage: { outcome: "closed", overruledAt },
  });
});

test("a stopped run can be continued until its conversation is dropped", async () => {
  f = await setup();
  const stopped = async () => {
    const id = await seedRun(f, { status: "canceled", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 1, transcript: FULL });
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: (await runOf(f, id)).threadRootId,
      author: { type: "agent", agentId: f.agent.id, runId: id, hop: 1 },
      body: "stopped",
      meta: { canceled: { byUserId: f.owner.id, text: "" } },
    });
    await f.db
      .update(schema.agentRuns)
      .set({ error: `canceled_by:${f.owner.id}`, replyMessageId: reply.id })
      .where(eq(schema.agentRuns.id, id));
    return id;
  };
  const first = await stopped();
  const id = await stopped();
  await pruneEndedRunTranscripts(f.db);
  expect(await continueRun(f.jobDeps, f.owner.id, f.org.id, first)).toHaveProperty("runId");
  expect(continuableEnd(await runOf(f, id))).toBe(true);
  await pruneEndedRunTranscripts(f.db, { stoppedDays: RUN_TRANSCRIPT_KEPT_DAYS });
  expect(continuableEnd(await runOf(f, id))).toBe(false);
  await expect(continueRun(f.jobDeps, f.owner.id, f.org.id, id)).rejects.toMatchObject({ code: "run.not_continuable" });
});

test("an answer cut off midway keeps its conversation as long as a stopped run", async () => {
  f = await setup();
  const seed = async (ageDays: number, meta: Record<string, unknown>) => {
    const id = await seedRun(f, { status: "done", ageDays, transcript: FULL });
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: (await runOf(f, id)).threadRootId,
      author: { type: "agent", agentId: f.agent.id, runId: id, hop: 1 },
      body: "half an answer",
      meta,
    });
    await f.db.update(schema.agentRuns).set({ replyMessageId: reply.id }).where(eq(schema.agentRuns.id, id));
    return id;
  };
  const past = RUN_TRANSCRIPT_KEPT_DAYS + 1;
  const cut = { brainInterrupted: { text: "half an answer", continuable: true } };
  const kept = [await seed(past, cut), await seed(past, { interrupted: { reason: "deploy", continuable: true } })];
  const deleted = await seed(past, cut);
  await f.db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.agentRunId, deleted));
  const gone = [
    deleted,
    await seed(past, {}),
    await seed(past, { brainInterrupted: { text: "" } }),
    await seed(past, { brainInterrupted: { text: "", continuable: true, continuedRunId: crypto.randomUUID() } }),
    await seed(RUN_STOPPED_TRANSCRIPT_KEPT_DAYS + 1, cut),
  ];
  expect(await pruneEndedRunTranscripts(f.db)).toBe(gone.length);
  for (const id of gone) expect((await runOf(f, id)).transcript).toEqual({ pruned: true });
  for (const id of kept) expect((await runOf(f, id)).transcript).toEqual(FULL);
  await expect(continueRun(f.jobDeps, f.owner.id, f.org.id, gone.at(-1) ?? "")).rejects.toMatchObject({
    code: "run.not_continuable",
  });
  expect(await continueRun(f.jobDeps, f.owner.id, f.org.id, kept[0] ?? "")).toHaveProperty("runId");
});
