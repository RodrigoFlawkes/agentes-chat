import { and, type Executor, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { rootMessageId } from "../authority";
import { caches } from "../cache";
import { callAskOf } from "../notices";

const { agentRuns, callMeetings, callParticipants, calls, messages } = schema;

type RunRef = { orgId: string; agentId: string; triggerMessageId: string };

/**
 * The ask said out loud in a call that a run works on: its own trigger (`call_ask`), or the one its work began with
 * when another agent's reply woke it (`consult_reply`), in the same conversation. The second counts only
 * while the call hears the agent, and never in an outside meeting, whose people were promised only the answer to what
 * they asked. `meta`: the trigger's, when the caller has it: any other message costs no read. `unheard`: also when the
 * call no longer hears the agent.
 */
export async function callAskBehind(
  db: Executor,
  run: RunRef,
  meta?: Record<string, unknown> | null,
  options: { unheard?: boolean } = {},
) {
  if (meta !== undefined && !callAskOf(meta) && !isReply(meta)) return null;
  const ask = await caches.callAsks.getOrLoad(`${run.orgId}:${run.triggerMessageId}`, () => follow(db, run));
  if (ask?.agentId !== run.agentId) return null;
  if (ask.later && !options.unheard && !(await stillHeard(db, ask.callId, run.agentId))) return null;
  return { callId: ask.callId, personId: ask.personId };
}

function isReply(meta: Record<string, unknown> | null | undefined) {
  return (meta?.notice as { kind?: unknown } | undefined)?.kind === "consult_reply";
}

async function follow(db: Executor, run: RunRef) {
  const read = async (id: string) => {
    const [m] = await db
      .select({ agentId: messages.authorAgentId, channelId: messages.channelId, meta: messages.meta })
      .from(messages)
      .where(and(eq(messages.orgId, run.orgId), eq(messages.id, id)));
    return m;
  };
  const trigger = await read(run.triggerMessageId);
  const later = isReply(trigger?.meta);
  const rootId = later ? await rootMessageId(db, run.orgId, run.triggerMessageId) : null;
  const root = later ? rootId && (await read(rootId)) : trigger;
  const ask = root ? callAskOf(root.meta) : null;
  // A notice is its agent's own; asked in another conversation, it is that one's to answer.
  if (!root || !ask || !root.agentId || root.agentId !== trigger?.agentId || root.channelId !== trigger.channelId)
    return null;
  return { ...ask, agentId: root.agentId, later };
}

async function stillHeard(db: Executor, callId: string, agentId: string) {
  if (!(await callHears(db, callId, agentId))) return false;
  const [meeting] = await db.select({ id: callMeetings.id }).from(callMeetings).where(eq(callMeetings.callId, callId));
  return !meeting;
}

/** Whether the call can say an agent's answer now: it is live, and the agent is in it. */
export async function callHears(db: Executor, callId: string, agentId: string) {
  const [p] = await db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .innerJoin(calls, eq(calls.id, callParticipants.callId))
    .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId), eq(calls.state, "live")));
  return p?.state === "in";
}

/** Another run of the agent at work, or about to be, in the conversation; with `callId`, on what that call asked. */
export async function otherWork(
  db: Executor,
  run: { orgId: string; agentId: string; channelId: string; runId: string },
  callId?: string,
): Promise<string | null> {
  const busy = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      agentId: agentRuns.agentId,
      triggerMessageId: agentRuns.triggerMessageId,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, run.orgId),
        eq(agentRuns.agentId, run.agentId),
        eq(agentRuns.channelId, run.channelId),
        ne(agentRuns.id, run.runId),
        inArray(agentRuns.status, ["queued", "running"]),
      ),
    )
    .orderBy(sql`${agentRuns.createdAt} desc`)
    .limit(20);
  for (const r of busy) if (!callId || (await callAskBehind(db, r))?.callId === callId) return r.id;
  return null;
}
