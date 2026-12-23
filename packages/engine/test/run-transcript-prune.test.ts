import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { insertMessage, pruneEndedRunTranscripts, RUN_TRANSCRIPT_KEPT_DAYS } from "../src";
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

test("clears transcript only on ended runs older than the retention window", async () => {
  f = await setup();
  const oldDone = await seedRun(f, { status: "done", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 2 });
  const oldFailed = await seedRun(f, { status: "failed", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 1 });
  const oldCanceledNoFinish = await seedRun(f, {
    status: "canceled",
    ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 5,
    finished: false,
  });
  const recentDone = await seedRun(f, { status: "done", ageDays: RUN_TRANSCRIPT_KEPT_DAYS - 1 });
  const oldActive = await seedRun(f, {
    status: "waiting_input",
    ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 10,
    finished: false,
  });
  const oldRunning = await seedRun(f, { status: "running", ageDays: RUN_TRANSCRIPT_KEPT_DAYS + 10, finished: false });

  const cleared = await pruneEndedRunTranscripts(f.db, { batch: 2 });
  expect(cleared).toBe(3);

  const byId = async (id: string) => {
    const [found] = await f.db
      .select({ transcript: schema.agentRuns.transcript })
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, id));
    if (!found) throw new Error(`missing agent_run ${id}`);
    return found;
  };

  expect((await byId(oldDone)).transcript).toBeNull();
  expect((await byId(oldFailed)).transcript).toBeNull();
  expect((await byId(oldCanceledNoFinish)).transcript).toBeNull();
  expect((await byId(recentDone)).transcript).not.toBeNull();
  expect((await byId(oldActive)).transcript).not.toBeNull();
  expect((await byId(oldRunning)).transcript).not.toBeNull();

  // Running again is a no-op once cleared.
  expect(await pruneEndedRunTranscripts(f.db)).toBe(0);
});
