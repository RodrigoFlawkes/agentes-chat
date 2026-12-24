import { afterEach, expect, test } from "bun:test";
import { type ApiClient, ApiError, type CallMeetingCard, type MeetingGoogle, type Message } from "@agenteschat/client";
import { focusManager } from "@tanstack/react-query";
import { act } from "react";
import { given } from "../native";
import {
  ADA_ID,
  actionsOf,
  controls,
  GENERAL_ID,
  ORG_ID,
  on,
  phone,
  press,
  pressAction,
  seedState,
  settle,
  show,
  toPress,
  words,
} from "../render";

const { EventLine } = await import("../../src/features/chat/EventLine");
const { LinkedAccountsPage } = await import("../../src/features/me/SurfaceLink");
const { ConnectorOAuthReturn } = await import("../../src/features/connectors/OAuthReturn");
const { useFoundSettings } = await import("../../src/features/settings/SettingsSearchScreen");
const { Text } = await import("../../src/ui");

const ME = seedState().me?.user.id ?? "";
const NONE: MeetingGoogle = { available: true, signsIn: false, email: null, offer: true };
const LINKED: MeetingGoogle = { ...NONE, email: "ana@example.com", offer: false };
const LONG = "ana.maria.with.a.very.long.address.without.any.space.to.break.at@meetings.northwind-holdings.example.com";
const OFFER = "Connect Google once and Lodi knows you in every Meet.";
const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth?state=s1";
const BACK = "agenteschat://connectors/oauth?state=s1&code=c1";

afterEach(() => focusManager.setFocused(undefined));

// A closed offer is remembered by its meeting for as long as the app runs: each test has meetings of its own.
let meetings = 0;
const cardOf = (patch: Partial<CallMeetingCard> = {}): CallMeetingCard => {
  const at = new Date(Date.now() - 60_000).toISOString();
  meetings++;
  return {
    v: 1,
    meetingId: `meet-${meetings}`,
    callId: `call-${meetings}`,
    agentId: ADA_ID,
    byUserId: ME,
    platform: "meet",
    state: "in",
    reason: null,
    shown: null,
    startedAt: at,
    stateAt: at,
    joinedAt: at,
    endedAt: null,
    againUntil: null,
    ...patch,
  };
};
const withGoogle = (google?: MeetingGoogle) => {
  const state = seedState();
  if (google) state.meetingGoogle = google;
  return state;
};
const draw = (
  card: CallMeetingCard,
  google?: MeetingGoogle,
  server?: (api: ApiClient, state: ReturnType<typeof seedState>) => void,
  width?: number,
) => {
  const state = withGoogle(google);
  return show(
    <EventLine
      message={
        {
          ...(state.messages[0] as Message),
          id: `msg-${card.meetingId}`,
          channelId: GENERAL_ID,
          author: { type: "agent", id: ADA_ID },
          body: "Lodi: outside meeting",
          meta: { bodyCode: "call_meeting", bodyParams: { name: "Lodi" }, callMeeting: card },
        } as Message
      }
      gap={0}
      canWrite
    />,
    { state, server: (api) => server?.(api, state), ...(width ? { width } : {}) },
  );
};
const calls = (state: ReturnType<typeof seedState>, method: string) =>
  state.calls.filter((c) => c.method === method).map((c) => c.args);
/** The app is opened again. */
const comeBack = async () => {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await settle();
};

test("the card offers it only to who sent a Meet's link, with Lodi on it, and with nothing that tells who they are", async () => {
  await draw(cardOf(), NONE);
  expect(words()).toContain(OFFER);
  expect(controls()).toEqual(["Dismiss", "Connect Google", "Leave"]);
  for (const [google, patch] of [
    [NONE, { byUserId: "u-bia" }],
    [NONE, { byUserId: null }],
    [NONE, { platform: "teams" }],
    [NONE, { state: "ended", reason: "meeting_ended" }],
    [{ ...NONE, signsIn: true, offer: false }, {}],
    [LINKED, {}],
    [undefined, {}],
  ] as [MeetingGoogle | undefined, Partial<CallMeetingCard>][]) {
    await draw(cardOf(patch), google);
    expect(words()).toContain("Lodi · ");
    expect(words()).not.toContain(OFFER);
  }
});

test("nothing until the answer comes", async () => {
  let answer: (google: MeetingGoogle) => void = () => {};
  await draw(cardOf(), NONE, (api) => {
    api.meetingGoogle.get = () => new Promise((done) => (answer = done));
  });
  expect(words()).not.toContain(OFFER);
  await act(async () => answer(NONE));
  await settle();
  expect(words()).toContain(OFFER);
});

test("Google's page closed leaves the row as it was; coming back connected takes it away and says so", async () => {
  let back: (url: string | null) => void = () => {};
  const { state } = await draw(cardOf(), NONE, (api, state) => {
    api.connectors.completeOAuth = async () => {
      state.meetingGoogle = LINKED;
      return { connector: "meeting-google", outcome: "connected" };
    };
  });
  phone.signInPage = () => new Promise((done) => (back = done));
  await press("Connect Google");
  await settle();
  expect(phone.links).toEqual([GOOGLE]);
  expect(calls(state, "meetingGoogle.start")).toEqual([[ORG_ID, "app:connectors"]]);
  // Held while their browser is up.
  expect(controls().slice(0, 2)).toEqual(["Dismiss (off)", "Connect Google (off)"]);
  await act(async () => back(null));
  await settle();
  expect(controls().slice(0, 2)).toEqual(["Dismiss", "Connect Google"]);
  await press("Connect Google");
  await act(async () => back(BACK));
  await settle();
  expect(words()).not.toContain(OFFER);
  expect(words()).toContain("Connected. Lodi knows you in Google Meet.");
});

test("a colleague's account says whose it is and to pick another, with the row still there", async () => {
  await draw(cardOf(), NONE, (api) => {
    api.connectors.completeOAuth = async () => {
      throw new ApiError(409, "meeting_google.taken", "Taken");
    };
  });
  phone.signInPage = async () => BACK;
  await press("Connect Google");
  await settle();
  expect(words()).toContain("That Google account belongs to somebody else here. Pick another one.");
  expect(controls()).toContain("Connect Google");
});

test("× closes this meeting's at once; put off for good on another device, it is gone as the app is opened", async () => {
  const card = cardOf();
  const { state } = await draw(card, NONE);
  await press("Dismiss");
  expect(words()).not.toContain(OFFER);
  expect(calls(state, "meetingGoogle.skip")).toHaveLength(1);
  await draw(card, NONE);
  expect(words()).not.toContain(OFFER);
  const next = await draw(cardOf(), NONE);
  expect(words()).toContain(OFFER);
  next.state.meetingGoogle = { ...NONE, offer: false };
  await comeBack();
  expect(words()).not.toContain(OFFER);
});

test("Linked accounts holds Google Meet in its three states, a long address whole on a small phone", async () => {
  for (const [google, says, does] of [
    [NONE, "Lodi will know you in every Google Meet.", "Connect"],
    [{ ...NONE, signsIn: true, offer: false }, "Lodi knows you by the account you sign in with.", "Connect another"],
    [{ ...LINKED, email: LONG }, `Lodi knows you as ${LONG}.`, "Disconnect"],
  ] as const) {
    await show(<LinkedAccountsPage />, { state: withGoogle(google), width: 320 });
    expect(words()).toContain("Google Meet");
    expect(words()).toContain(says);
    expect(actionsOf("Google Meet")).toEqual([does]);
    // Whole beside a long button too: on two lines, never cut.
    expect(given.get(on().getByText("Google Meet"))?.numberOfLines).toBeFalsy();
    expect(toPress(/^Google Meet, /).getAttribute("aria-label")).toBe(`Google Meet, ${says}`);
  }
  await show(<LinkedAccountsPage />, { state: withGoogle() });
  expect(words()).not.toContain("Google Meet");
});

test("a button so long that the row's name would break inside a word goes under the words", async () => {
  await show(<LinkedAccountsPage />, { state: withGoogle({ ...NONE, signsIn: true, offer: false }), width: 320 });
  const status = on().getByText("Lodi knows you by the account you sign in with.");
  const under = () =>
    Boolean(status.compareDocumentPosition(on().getByText("Connect another")) & Node.DOCUMENT_POSITION_FOLLOWING);
  const laidOut = (text: HTMLElement, lines: number) =>
    act(async () => given.get(text)?.onTextLayout?.({ nativeEvent: { lines: Array(lines).fill({}) } }));
  await laidOut(on().getByText("Google Meet"), 2);
  await laidOut(status, 3);
  expect(under()).toBe(false);
  await laidOut(on().getByText("Google Meet"), 3);
  expect(under()).toBe(true);
});

test("Disconnect there says what is true now; a refusal says why and leaves it", async () => {
  const { state } = await show(<LinkedAccountsPage />, { state: withGoogle(LINKED) });
  await pressAction("Google Meet", "Disconnect");
  await settle();
  expect(calls(state, "meetingGoogle.unlink")).toHaveLength(1);
  expect(words()).toContain("Lodi will know you in every Google Meet.");
  await show(<LinkedAccountsPage />, {
    state: withGoogle(LINKED),
    server: (api) => {
      api.meetingGoogle.unlink = async () => {
        throw new ApiError(429, "rate_limited", "Slow down");
      };
    },
  });
  await pressAction("Google Meet", "Disconnect");
  await settle();
  expect(words()).toContain("Lodi knows you as ana@example.com.");
  expect(actionsOf("Google Meet")).toEqual(["Disconnect"]);
});

test("the app closed meanwhile: its link lands on Linked accounts, connected or a colleague's", async () => {
  for (const [server, says] of [
    [async () => ({ connector: "meeting-google", outcome: "connected" }) as const, "Connected. Lodi knows you"],
    [
      async () => {
        throw new ApiError(409, "meeting_google.taken", "Taken");
      },
      "That Google account belongs to somebody else here.",
    ],
  ] as const) {
    await show(<ConnectorOAuthReturn />, {
      state: withGoogle(NONE),
      params: { state: "s1", code: "c1" },
      server: (api) => {
        api.connectors.completeOAuth = server as ApiClient["connectors"]["completeOAuth"];
      },
    });
    await settle();
    expect(words()).toContain(says);
    expect(JSON.stringify(phone.opened)).toContain("/me/linked-accounts");
  }
});

test("the settings' search finds it by Google Meet, only for who has something in Linked accounts", async () => {
  function Found() {
    return (
      <Text>{`found: ${useFoundSettings("google meet")
        .map((s) => s.entry.href)
        .join()}`}</Text>
    );
  }
  await show(<Found />, { state: withGoogle(NONE) });
  expect(words()).toContain("/me/linked-accounts");
  await show(<Found />, { state: withGoogle() });
  expect(words()).not.toContain("/me/linked-accounts");
});
