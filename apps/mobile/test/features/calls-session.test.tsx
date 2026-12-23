import { afterEach, expect, mock, test } from "bun:test";
import type { ApiClient, DesktopStatus, DesktopViewState } from "@agenteschat/client";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { environmentManager, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import type { RoomMember } from "../../src/features/calls/logic";
import type { RoomHandlers } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { CallView, MediaRequest } from "../../src/features/calls/types";
import { goTo } from "../native";
import {
  ADA_ID,
  ATLAS_ID,
  controls,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  until,
  words,
} from "../render";

/** The server as the screen asks it. */
let screenCalls: Partial<CallsApi> = {};
let connects: () => Promise<unknown> = async () => ({ disconnect: async () => undefined });
let signal: AbortSignal | undefined;
let media: (req: MediaRequest) => Promise<unknown> = async () => undefined;
let room: RoomHandlers | undefined;
/** How the last room was asked for my microphone. */
let mine: { mic: boolean; muted?: boolean } | undefined;
const order: string[] = [];
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: (o: { signal: AbortSignal; media: typeof media; mic: boolean; muted?: boolean }, h: RoomHandlers) => {
    order.push("connect");
    room = h;
    mine = { mic: o.mic, muted: o.muted };
    signal = o.signal;
    media = o.media;
    return connects();
  },
}));
/** What each agent's screen says of itself, by agent. */
const watching = new Map<string, (state: DesktopViewState) => void>();
mock.module("../../src/features/computer/ScreenWatch", () => ({
  ScreenWatch: (o: { agentId: string; onState: (state: DesktopViewState) => void }) => {
    watching.set(o.agentId, o.onState);
    return <p>{`the screen of ${o.agentId}${useSeat(o.agentId) ? ", its shared place" : ""}`}</p>;
  },
}));
mock.module("@livekit/react-native-webrtc", () => ({
  RTCView: (o: { streamURL: string }) => <p>video {o.streamURL}</p>,
}));
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => void order.push("service"),
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => screenCalls }));
/** A raised hand's own motion, which has no phone here. */
mock.module("../../src/features/calls/hand", () => ({
  HandFace: ({ children }: { children: ReactNode }) => children,
  HandChip: () => null,
}));
const { callLeft, callNow, forgetCall, joinCall, leaveCall, setMic } = await import("../../src/features/calls/session");
const { CallScreen } = await import("../../src/features/calls/CallScreen");
const { ControlTakenOver } = await import("../../src/features/calls/entry");
const { callKeys } = await import("../../src/features/calls/queries");
/** The person signed in. */
const ME = seedState().me?.user.id ?? "";

/** The server, where I am in the call from another device (`in`) or only on my way (`joining`). */
function server(state: "in" | "joining") {
  const asked: string[] = [];
  let answered: () => void = () => undefined;
  const calls = {
    media: async (_: string, __: string, req: MediaRequest) => ({ op: req.op }),
    get: async () => ({ participants: [{ kind: "person", id: "me", state }] }),
    activity: async () => undefined,
    leave: () => {
      asked.push("leave");
      return new Promise<void>((r) => {
        answered = r;
      });
    },
  } as unknown as CallsApi;
  return { asked, calls, answer: () => answered() };
}
const join = (calls: CallsApi, kind?: string) =>
  joinCall({
    calls,
    ...(kind ? { kind } : {}),
    orgId: "org",
    callId: "call",
    channelId: "channel",
    meId: "me",
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
  });

afterEach(async () => {
  void leaveCall();
  forgetCall();
});

test("leaving while it connects stops the join, and leaves my other device in the call", async () => {
  connects = () => new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(expect.arrayContaining(["Mute (off)", "Camera (off)", "Speaker (off)", "Leave"]));
  await press("Leave");
  await joining;
  expect(signal?.aborted).toBe(true);
  expect(callNow()?.end).toBe("left");
  expect(s.asked).toEqual([]);
});

test("a join that fails says so with Try again, which waits for the leave before asking for a seat", async () => {
  connects = async () => {
    throw new Error("The call's media didn't connect in time");
  };
  const s = server("joining");
  const joining = join(s.calls);
  await Bun.sleep(20);
  expect(callNow()?.end).toBe("failed");
  expect(s.asked).toEqual(["leave"]);
  let gone = false;
  void callLeft().then(() => {
    gone = true;
  });
  await Bun.sleep(5);
  expect(gone).toBe(false);
  s.answer();
  await joining;
  await callLeft();
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(["Try again", "Close"]);
});

test("left once this phone has the seat, though its media never came: the server is told at once", async () => {
  connects = async () => {
    await media({ op: "open" });
    return new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  };
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  void leaveCall("left");
  await joining;
  await Bun.sleep(5);
  expect(s.asked).toEqual(["leave"]);
  s.answer();
});

test("Android's call service starts before the media connects, while the app is still in view", async () => {
  order.length = 0;
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("joining");
  await join(s.calls);
  expect(order).toEqual(["service", "connect"]);
  void leaveCall("left");
  await Bun.sleep(5);
  s.answer();
});

test("Try again on a call I started starts it again: leaving it alone ended it", async () => {
  connects = async () => {
    throw new Error("The call's media didn't connect in time");
  };
  const s = server("joining");
  const joining = join(s.calls, "dm");
  await Bun.sleep(20);
  s.answer();
  await joining;
  const asked: string[] = [];
  screenCalls = {
    get: async () => new Promise<never>(() => undefined),
    start: async (_, channelId) => {
      asked.push(`start ${channelId}`);
      throw new Error("no server");
    },
    token: async () => {
      asked.push("token");
      throw new Error("ended");
    },
  };
  await show(<CallScreen callId="call" />);
  await press("Try again");
  expect(asked).toEqual(["start channel"]);
});

/** What has arrived of the others' videos, as `identity/name`. */
const sends = new Set<string>();

/** In the call, connected, its screen drawn, the room heard from by `room`. */
async function inCall(answers?: (api: ApiClient) => void) {
  connects = async () => ({
    disconnect: async () => undefined,
    setFacing: async () => undefined,
    setMic: async () => undefined,
    videoOf: (who: string, name?: string) => (sends.has(`${who}/${name}`) ? { streamURL: `${who}/${name}` } : null),
    watch: () => () => undefined,
  });
  const s = server("in");
  Object.assign(s.calls, { token: async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" }) });
  screenCalls = { get: async () => new Promise<never>(() => undefined) };
  await join(s.calls);
  room?.onStatus("connected");
  await show(<CallScreen callId="call" />, { ...(answers ? { server: answers } : {}) });
}
const there = (identity: string, more: Partial<RoomMember> = {}): RoomMember => ({
  identity,
  speaking: false,
  mic: true,
  camera: false,
  attributes: {},
  marks: NO_MARKS,
  ...more,
});

test("a microphone nobody hears says so with Try again, which opens it anew in the same call", async () => {
  await inCall();
  room?.onMicTrouble("silent");
  await settle();
  expect(on().getByRole("alert").textContent).toContain("We can't hear your microphone.");
  order.length = 0;
  await press("Try again");
  await until(() => expect(order).toEqual(["connect"]));
  room?.onStatus("connected");
  await settle();
  expect(on().queryByRole("alert")).toBeNull();
  expect(callNow()?.status).toBe("connected");
});

test("a person whose connection dropped shows as Reconnecting on their tile", async () => {
  await inCall();
  room?.onMembers([there("u:me"), there("u:u-joao", { reconnecting: true })]);
  await settle();
  expect(on().getByText("Reconnecting")).toBeTruthy();
});

test("a person's shared screen takes the main place, opening until its picture comes, with their name out of it", async () => {
  await inCall();
  const people = [there("u:me"), there("u:u-joao", { screen: true })];
  room?.onMembers(people);
  await settle();
  expect(on().getByText("Opening the screen…")).toBeTruthy();
  // Under the picture, and on their tile in the strip.
  expect(on().getAllByText("Sharing their screen")).toHaveLength(2);
  sends.add("u:u-joao/screen");
  room?.onMembers([...people]);
  await settle();
  expect(on().queryByText("Opening the screen…")).toBeNull();
  expect(on().getByText("video u:u-joao/screen")).toBeTruthy();
  room?.onMembers([there("u:me"), there("u:u-joao")]);
  await settle();
  expect(on().queryByText("video u:u-joao/screen")).toBeNull();
  expect(on().queryByText("Sharing their screen")).toBeNull();
});

/** The agent's screen in the main place: true; opening out of sight and out of reach: false; not drawn: null. */
const onStage = (agentId: string) => {
  const picture = on().queryByText(new RegExp(`^the screen of ${agentId}`));
  return picture && picture.closest("[data-untouchable][aria-hidden]") === null;
};
const showing = (agentId: string) => there(`a:${agentId}`, { marks: { ...NO_MARKS, screen: true } });

test("an agent's screen takes the main place once its picture is up; the one there keeps it until then", async () => {
  await inCall();
  room?.onMembers([there("u:me"), showing(ADA_ID)]);
  await settle();
  // The tiles have the stage: no strip of people yet.
  expect(onStage(ADA_ID)).toBe(false);
  expect(on().queryByLabelText("People in the call")).toBeNull();
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  expect(on().getByLabelText("People in the call")).toBeTruthy();
  room?.onMembers([there("u:me"), showing(ADA_ID), showing(ATLAS_ID)]);
  await settle();
  expect([onStage(ADA_ID), onStage(ATLAS_ID)]).toEqual([true, false]);
  watching.get(ATLAS_ID)?.("live");
  await settle();
  expect([onStage(ADA_ID), onStage(ATLAS_ID)]).toEqual([null, true]);
  // Back to the first: it opens anew, never on the stage from the time before.
  room?.onMembers([there("u:me"), showing(ADA_ID), there(`a:${ATLAS_ID}`)]);
  await settle();
  expect([onStage(ADA_ID), onStage(ATLAS_ID)]).toEqual([false, null]);
});

test("an agent's screen this person can't watch gives the stage back to the tiles until it is shared again", async () => {
  await inCall();
  const sharing = there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } });
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(onStage(ADA_ID)).toBe(false);
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  // One that drops keeps its place while it comes back.
  watching.get(ADA_ID)?.("connecting");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  watching.get(ADA_ID)?.("offline");
  await settle();
  expect(on().queryByText(`the screen of ${ADA_ID}`)).toBeNull();
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`)]);
  await settle();
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
});

test("a computer that couldn't show its agent's screen is woken, and the screen is back on the stage once it can", async () => {
  // The browser's globals come after React Query loads, which then takes this for a server and never polls.
  const server = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  let up = false;
  const asked: (boolean | undefined)[] = [];
  await inCall((api) => {
    api.desktop.status = async (_org, _agent, _seat, peek) => {
      asked.push(peek);
      return { available: up, reason: up ? null : "offline", running: up, controllerUserId: null } as DesktopStatus;
    };
  });
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } })]);
  await settle();
  watching.get(ADA_ID)?.("offline");
  await settle();
  expect(on().queryByText(`the screen of ${ADA_ID}`)).toBeNull();
  // Not a peek: this one wakes it.
  expect(asked.at(-1)).toBe(false);
  up = true;
  await until(() => expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy());
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  environmentManager.setIsServer(() => server);
}, 15_000);

test("a call that drops while I'm muted comes back muted, with a microphone to turn on", async () => {
  await inCall();
  await setMic(false);
  mine = undefined;
  room?.onStatus("lost");
  await until(() => expect(mine).toEqual({ mic: true, muted: true }));
  room?.onStatus("connected");
  await settle();
  expect(callNow()?.mic).toBe(false);
});

/** What the call's screen asked of its server, by route. */
const sent: unknown[][] = [];
/** The call's screen with Lodi showing its computer; `control`: what the server says of who is in control. */
async function lodiShowing(control: { controlledBy?: string | null }, others: object[] = [], more: ReactNode = null) {
  sent.length = 0;
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("in");
  screenCalls = {
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "channel",
        state: "live",
        participants: [
          { kind: "person", id: "me", state: "in", voice: null },
          { kind: "agent", id: LODI_ID, state: "in", voice: "on", ...control },
          ...others,
        ],
      }) as never,
    stopAgentScreen: async (...args) => void sent.push(["stopAgentScreen", ...args.slice(1)]),
  };
  await join(s.calls);
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`, { marks: { ...NO_MARKS, screen: true } })]);
  await show(
    <>
      <CallScreen callId="call" />
      <ControlTakenOver />
      {more}
    </>,
    { state: withRightHand(seedState()) },
  );
  await settle(4);
}

test("an agent's shown computer in someone's control says who; a tap opens the place this call shows, for this call", async () => {
  await lodiShowing({ controlledBy: "u-joao" });
  expect(words()).toContain("João is in control");
  // On its tile, beside that person's own face.
  expect(on().getByRole("img", { name: "João" }).parentElement?.textContent).toContain("João is in control");
  await press(/^Lodi, João is in control/);
  expect(phone.opened).toEqual([
    { pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared", call: "call" } },
  ]);
});

test("the right hand's screen on a channel call's stage is its shared place, never the viewer's own", async () => {
  await lodiShowing({});
  expect(words()).toContain(`the screen of ${LODI_ID}, its shared place`);
});

test("on a server whose calls share no control, a tap opens the computer for no call", async () => {
  await lodiShowing({});
  phone.opened.length = 0;
  await press(/^Lodi/);
  expect(phone.opened).toEqual([{ pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared" } }]);
});

test("anyone in the call takes an agent's screen off it from its tile's menu; no such choice with none shown", async () => {
  await lodiShowing({});
  await press(/^Lodi/, { hold: 1 });
  await press("Stop sharing Lodi's screen");
  expect(sent).toEqual([["stopAgentScreen", "call", LODI_ID]]);
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`)]);
  await settle(4);
  await press(on().getByLabelText(/^Lodi/), { hold: 1 });
  expect(pressable("Mute for me")).not.toBeNull();
  expect(pressable("Stop sharing Lodi's screen")).toBeNull();
});

test("Invite ends with who is in the call or on their way, off and with why", async () => {
  // Ada is in the call's media before its row says so.
  await lodiShowing({}, [{ kind: "person", id: "u-joao", state: "ringing", voice: null }]);
  room?.onStatus("connected");
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`), there(`a:${ADA_ID}`)]);
  await settle(4);
  await press("More");
  await press("Invite");
  await settle(4);
  const rows = controls();
  const off = rows.filter((row) => row.endsWith("(off)"));
  expect(off).toHaveLength(3);
  expect(rows.slice(-3)).toEqual(off);
  expect(off.find((row) => row.startsWith("João"))).toContain("Ringing");
  expect(off.find((row) => row.startsWith("Ada"))).toContain("Already in the call");
  expect(off.find((row) => row.startsWith("Lodi"))).toContain("Already in the call");
});

test("control someone in the call took over from me: I read who has it now; handed back by me, nothing", async () => {
  let queries: QueryClient | undefined;
  const Probe = () => {
    queries = useQueryClient();
    return null;
  };
  await lodiShowing({ controlledBy: ME }, [], <Probe />);
  const control = async (controlledBy: string | null) => {
    queries?.setQueryData<CallView>(callKeys.call(ORG_ID, "call"), (call) =>
      call
        ? { ...call, participants: call.participants.map((p) => (p.kind === "agent" ? { ...p, controlledBy } : p)) }
        : call,
    );
    await settle(4);
  };
  const said = "João is now in control of Lodi's computer";
  await control(null);
  await control("u-joao");
  expect(words()).not.toContain(said);
  await control(ME);
  await control("u-joao");
  expect(words()).toContain(said);
});

/** The ring screen of a call that rings me, and the server's answer to Decline. */
async function ringing(decline: CallsApi["decline"]) {
  const state = seedState();
  screenCalls = {
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "dm",
        state: "live",
        participants: [
          { kind: "person", id: "u-joao", state: "in", voice: null },
          { kind: "person", id: state.me?.user.id, state: "ringing", voice: null },
        ],
      }) as never,
    decline,
  };
  await show(<CallScreen callId="call" />, { state });
  await until(() => expect(controls()).toEqual(["Decline", "Answer"]));
}

test("a call that rings vibrates over and over until it is declined, again if that fails, and never past its screen", async () => {
  let refuse: (why: Error) => void = () => undefined;
  await ringing(
    () =>
      new Promise((_, no) => {
        refuse = no;
      }),
  );
  expect(phone.vibrating).toBe(true);
  await press("Decline");
  expect(phone.vibrating).toBe(false);
  refuse(new Error("away"));
  await until(() => expect(phone.vibrating).toBe(true));
  await show(<p>Elsewhere</p>);
  expect(phone.vibrating).toBe(false);
});

test("a ring's vibration stops as the app leaves the front, where the call's end can't reach it, and starts again back in it", async () => {
  await ringing(async () => undefined);
  await act(async () => goTo({ app: "background" }));
  expect(phone.vibrating).toBe(false);
  await act(async () => goTo({ app: "active" }));
  expect(phone.vibrating).toBe(true);
  await show(<p>Elsewhere</p>);
  expect(phone.vibrating).toBe(false);
});
