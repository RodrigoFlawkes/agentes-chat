/** A participant row of a call, as the server and the phone's own types both carry it. */
interface Participant {
  kind: string;
  id: string;
  state: string;
}

/** Already in the call, or on their way (a person it rings, an agent that joins): inviting them again would do nothing. */
export type InviteBusy = "in" | "ringing" | "joining";
const isBusy = (state: string): state is InviteBusy => state === "in" || state === "ringing" || state === "joining";

/**
 * Who "Invite" in a call offers (ADR 0298), on the web and the phone: the conversation's people, or everyone when I
 * may add people to it (`joins`: inviting adds them), and the agents, all but me and who is in the call or ringing.
 * Those are `here`, for the list to say why they can't be picked rather than leave someone out in silence. The server
 * checks it all again.
 */
export function callInvitees<P extends { userId: string }, A extends { id: string }>(input: {
  me: string;
  people: readonly P[];
  agents: readonly A[];
  /** The conversation's members (`{ type, id }`), or null while they load. */
  members: readonly { type: string; id: string }[] | null | undefined;
  /** I may add people to it: its creator or an admin (never a DM). */
  mayAdd: boolean;
  participants: readonly Participant[];
  /** Agents already in the call's media (before the call's row says so). */
  present?: ReadonlySet<string>;
}): {
  people: (P & { joins: boolean })[];
  agents: A[];
  here: { people: (P & { busy: InviteBusy })[]; agents: (A & { busy: InviteBusy })[] };
} {
  const busy = new Map(input.participants.flatMap((p) => (isBusy(p.state) ? [[`${p.kind}:${p.id}`, p.state]] : [])));
  const agentBusy = (id: string) => (input.present?.has(id) ? "in" : busy.get(`agent:${id}`));
  const members = new Set((input.members ?? []).filter((m) => m.type === "person").map((m) => m.id));
  const people = input.people
    .filter((p) => p.userId !== input.me && !busy.has(`person:${p.userId}`))
    .filter((p) => members.has(p.userId) || input.mayAdd)
    .map((p) => ({ ...p, joins: !members.has(p.userId) }));
  const agents = input.agents.filter((a) => !agentBusy(a.id));
  const here = <T>(list: readonly T[], of: (one: T) => InviteBusy | undefined) =>
    list.flatMap((one) => {
      const state = of(one);
      return state ? [{ ...one, busy: state }] : [];
    });
  return {
    people,
    agents,
    here: {
      people: here(input.people, (p) => (p.userId === input.me ? undefined : busy.get(`person:${p.userId}`))),
      agents: here(input.agents, (a) => agentBusy(a.id)),
    },
  };
}
