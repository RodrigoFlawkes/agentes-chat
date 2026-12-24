# 0334. An old ended run keeps a few facts, not its conversation

Status: accepted

## Context

`agent_runs.transcript` holds a run's whole conversation: its messages, its tools' results and its system prompt. It is
needed while the run goes on, and for a while after. Nothing dropped it, so it grew to most of the database, and the
native install (ADR 0060) keeps that database inside the server's process.

## Decision

Once a day (`pruneEndedRunTranscripts`) the transcript of a run that ended long ago is cut to a short list of facts:

- **When.** 8 days for a finished run: a catch-up the check skipped can be answered for 7 (ADR 0136). 30 days for a
  failed or canceled one, or for one whose answer was cut off midway: its person may still press Continue.
- **What stays.** Named one by one (`KEPT_KEYS`), so a key added later is dropped unless someone decides otherwise: who
  is behind the run, what its mission waits on, the hash of the prompt its session had, its repository and its account.
  Of the catch-up check, its outcome and when a person overruled it. Of the commands a computer brain ran, only whether
  one read from outside (ADR 0117).
- **`pruned: true`** marks it. Such a run can't be continued.

### Rejected

- **Setting it to null.** Who was behind the run went with it, and a consultation hidden from that person showed again.
- **Naming what goes instead.** The request, the last reply and drafts stayed in keys nobody had listed.

## Consequences

- Continue on a run stopped or cut off more than 30 days ago is refused.
- An old tool result can no longer be opened again by a later run. Messages, steps and usage are untouched.
- A new reader of an old run's transcript has to add its key to the list.
