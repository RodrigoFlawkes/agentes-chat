import { type Database, rowsOf, sql } from "@agenteschat/db";

const DAY_MS = 86_400_000;

/**
 * Ended runs keep their full `transcript` this long so a recent canceled or failed run (or a catch-up the check
 * skipped) can still be continued (`continueRun`). Past this window, only `done`, `failed` and `canceled` runs have
 * `transcript` cleared to `null`: their `profiles`, `agent_run_steps` and messages stay intact, and the
 * `agent_runs_state` trigger keeps `state` empty. Active runs are never touched.
 */
export const RUN_TRANSCRIPT_KEPT_DAYS = 7;

/**
 * Clears `agent_runs.transcript` for ended runs finished (or created, when `finished_at` is null) more than `days` ago.
 * Runs in small keyset batches so a backlog never holds locks or stalls PGlite's event loop on a single statement.
 * Returns how many rows were cleared.
 */
export async function pruneEndedRunTranscripts(
  db: Database,
  options: { now?: Date; days?: number; batch?: number } = {},
): Promise<number> {
  const now = (options.now ?? new Date()).getTime();
  const days = options.days ?? RUN_TRANSCRIPT_KEPT_DAYS;
  const batch = options.batch ?? 500;
  const before = sql`${new Date(now - days * DAY_MS).toISOString()}::timestamptz`;

  let cleared = 0;
  for (;;) {
    const [res] = rowsOf<{ n: number }>(
      await db.execute(sql`with picked as (
          select id from agent_runs
          where status in ('done', 'failed', 'canceled')
            and transcript is not null
            and coalesce(finished_at, created_at) < ${before}
          order by created_at, id
          limit ${batch}
          for update skip locked
        ), gone as (
          update agent_runs r
          set transcript = null
          from picked p
          where r.id = p.id
          returning 1
        )
        select count(*)::int as n from gone`),
    );
    const n = res?.n ?? 0;
    if (n === 0) break;
    cleared += n;
  }
  return cleared;
}
