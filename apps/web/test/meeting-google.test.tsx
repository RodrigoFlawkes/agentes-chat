import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { ApiError, type CallMeetingCard, keys, type MeetingGoogle } from "@agenteschat/client";
import { focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { setNavigateAway } from "@/lib/navigate";
import { toasts } from "./catalog";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { fakeVoiceCalls } from "./fakes/calls";
import { renderApp, screen, settle } from "./render";

const left: string[] = [];
beforeEach(() => {
  left.length = 0;
  setNavigateAway((url) => left.push(url));
});
afterEach(() => {
  setNavigateAway(() => {});
  window.history.replaceState(null, "", "/");
  cleanup();
});

const NONE: MeetingGoogle = { available: true, signsIn: false, email: null, offer: true };
const LONG = "ana.maria.with.a.very.long.address.without.any.space.to.break.at@meetings.northwind-holdings.example.com";
const CHAT = `/org/${ORG_ID}/c/${ENG_ID}`;
const LINKS = `/org/${ORG_ID}/settings/links`;
const OFFER = "Conecte o Google uma vez e o Lodi reconhece você em todo Meet.";

// A closed offer is remembered by its meeting for as long as the app runs: each test has meetings of its own.
let meetings = 0;
const card = (patch: Partial<CallMeetingCard> = {}): CallMeetingCard => {
  const at = new Date(Date.now() - 60_000).toISOString();
  meetings++;
  return {
    v: 1,
    meetingId: `meet-${meetings}`,
    callId: `call-${meetings}`,
    agentId: ADA_ID,
    byUserId: "u-walter",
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

type State = ReturnType<typeof seedState>;
type Api = ReturnType<typeof createFakeApi>;
async function open(
  path: string,
  google: MeetingGoogle | undefined,
  { cards = [], prepare }: { cards?: CallMeetingCard[]; prepare?: (api: Api, state: State) => void } = {},
) {
  const state = seedState();
  if (google) state.meetingGoogle = google;
  state.voiceCalls = fakeVoiceCalls({ meetings: Object.fromEntries(cards.map((c) => [c.meetingId, c])) });
  for (const c of cards)
    state.messages.push({
      id: `m-${c.meetingId}`,
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Outside meeting",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { bodyCode: "call_meeting", callMeeting: c },
      createdAt: NOW.toISOString(),
    });
  const api = createFakeApi(state);
  prepare?.(api, state);
  // The app's own address, which the test's router doesn't write.
  window.history.replaceState(null, "", path);
  const app = await renderApp(path, { api });
  await settle(6);
  return { state, api, app };
}
const chat = (
  google: MeetingGoogle | undefined,
  cards: CallMeetingCard[],
  prepare?: (api: Api, state: State) => void,
) => open(CHAT, google, { cards, prepare });
const calls = (state: State, method: string) => state.calls.filter((c) => c.method === method).map((c) => c.args);
const offers = () => screen().queryAllByText(OFFER).length;
const button = (name: string) => screen().getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string) => {
  await act(async () => fireEvent.click(button(name)));
  await settle(4);
};
/** The person comes back to this window. */
const comeBack = async () => {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await settle(6);
  focusManager.setFocused(undefined);
};
const rowOf = () => document.getElementById("meeting-google-status")?.closest(".ac-setrow") as HTMLElement | null;

describe("Connect Google, on the card of a Google Meet", () => {
  test("only for who sent the link, on Meet, while Lodi is on it, and with nothing that tells who they are", async () => {
    await chat(NONE, [card()]);
    expect(offers()).toBe(1);
    cleanup();
    for (const [google, patch] of [
      [NONE, { byUserId: "u-bia" }],
      [NONE, { byUserId: null }],
      [NONE, { platform: "teams" }],
      [NONE, { state: "ended", reason: "meeting_ended" }],
      [{ ...NONE, signsIn: true, offer: false }, {}],
      [{ ...NONE, email: "ana@example.com", offer: false }, {}],
      [undefined, {}],
    ] as [MeetingGoogle | undefined, Partial<CallMeetingCard>][]) {
      const { state } = await chat(google, [card(patch)]);
      expect(screen().getByRole("region", { name: /^Lodi · / })).toBeTruthy();
      expect(offers()).toBe(0);
      // Nothing is asked for a card that couldn't offer it.
      if (Object.keys(patch).length > 0) expect(calls(state, "meetingGoogle.get")).toEqual([]);
      cleanup();
    }
  });

  test("nothing until the answer comes, and nothing when it doesn't", async () => {
    let answer: (google: MeetingGoogle) => void = () => {};
    await chat(NONE, [card()], (api) => {
      api.meetingGoogle.get = () => new Promise((done) => (answer = done));
    });
    expect(offers()).toBe(0);
    await act(async () => answer(NONE));
    await settle(4);
    expect(offers()).toBe(1);
    cleanup();
    await chat(NONE, [card()], (api) => {
      api.meetingGoogle.get = async () => {
        throw new ApiError(404, "not_found", "Not found");
      };
    });
    expect(offers()).toBe(0);
  });

  test("Connect Google opens Google's page to come back to this conversation, held while it works", async () => {
    let go = () => {};
    const { state } = await chat(NONE, [card()], (api) => {
      const start = api.meetingGoogle.start;
      api.meetingGoogle.start = async (...args) => {
        await new Promise<void>((done) => (go = done));
        return start(...args);
      };
    });
    await click("Conectar o Google");
    expect(button("Conectar o Google").disabled).toBe(true);
    expect(button("Dispensar").disabled).toBe(true);
    expect(left).toEqual([]);
    await act(async () => go());
    await settle(4);
    expect(calls(state, "meetingGoogle.start")).toEqual([[ORG_ID, CHAT]]);
    expect(left).toEqual(["https://accounts.google.com/o/oauth2/v2/auth?state=s1"]);
    // Google's page closed, or Back: the row stands as it was.
    expect(button("Conectar o Google").disabled).toBe(false);
    await comeBack();
    expect(offers()).toBe(1);
  });

  test("couldn't start: says so, and the button is there again", async () => {
    await chat(NONE, [card()], (api) => {
      api.meetingGoogle.start = async () => {
        throw new ApiError(500, "internal", "Boom");
      };
    });
    await click("Conectar o Google");
    expect(toasts()).toHaveLength(1);
    expect(left).toEqual([]);
    expect(button("Conectar o Google").disabled).toBe(false);
  });

  test("× closes this meeting's at once, whatever the server says; the next one asks once more, then never", async () => {
    const [first, second] = [card(), card()];
    const { state, app } = await chat(NONE, [first], (api) => {
      const skip = api.meetingGoogle.skip;
      api.meetingGoogle.skip = async () => {
        await skip();
        throw new ApiError(500, "internal", "Boom");
      };
    });
    await click("Dispensar");
    expect(offers()).toBe(0);
    expect(calls(state, "meetingGoogle.skip")).toHaveLength(1);
    expect(toasts()).toEqual([]);
    // Elsewhere and back: still closed.
    await act(async () => app.router.navigate({ to: `/org/${ORG_ID}/settings/account` } as never));
    await settle(4);
    await act(async () => app.router.navigate({ to: CHAT } as never));
    await settle(6);
    expect(offers()).toBe(0);
    cleanup();

    const next = await chat(NONE, [first, second], (api, state) => {
      const skip = api.meetingGoogle.skip;
      api.meetingGoogle.skip = async () => {
        await skip();
        state.meetingGoogle = { ...NONE, offer: false };
      };
    });
    expect(offers()).toBe(1);
    await click("Dispensar");
    expect(calls(next.state, "meetingGoogle.skip")).toHaveLength(1);
    cleanup();
    await chat({ ...NONE, offer: false }, [card()]);
    expect(offers()).toBe(0);
  });

  test("put off for good or connected on another device: gone as this one is looked at", async () => {
    for (const now of [
      { ...NONE, offer: false },
      { ...NONE, email: "ana@example.com", offer: false },
    ]) {
      const { state } = await chat(NONE, [card()]);
      expect(offers()).toBe(1);
      state.meetingGoogle = now;
      await comeBack();
      expect(offers()).toBe(0);
      cleanup();
    }
  });
});

describe("Google Meet in Linked accounts", () => {
  test("its three states, each with its one button; no outside app is needed for the page", async () => {
    for (const [google, says, does] of [
      [NONE, "O Lodi vai reconhecer você em todo Google Meet.", "Conectar"],
      [
        { ...NONE, signsIn: true, offer: false },
        "O Lodi reconhece você pela conta que você usa para entrar.",
        "Conectar outra",
      ],
      [{ ...NONE, email: LONG, offer: false }, `O Lodi reconhece você como ${LONG}.`, "Desconectar"],
      [
        { ...NONE, signsIn: true, email: "ana@example.com", offer: false },
        "O Lodi reconhece você como ana@example.com.",
        "Desconectar",
      ],
    ] as const) {
      const { app } = await open(LINKS, google);
      expect(app.router.state.location.pathname).toBe(LINKS);
      expect(screen().getByRole("region", { name: "Contas vinculadas" })).toBeTruthy();
      const row = rowOf() as HTMLElement;
      expect(row.querySelector(".ac-setrow__title")?.textContent).toBe("Google Meet");
      expect(row.querySelector(".ac-setrow__status")?.textContent).toBe(says);
      expect(
        within(row)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual([does]);
      cleanup();
    }
  });

  test("Connect comes back here; Disconnect waits, then says what is true now", async () => {
    const { state } = await open(LINKS, NONE);
    await click("Conectar");
    expect(calls(state, "meetingGoogle.start")).toEqual([[ORG_ID, LINKS]]);
    expect(left).toHaveLength(1);
    cleanup();
    let go = () => {};
    const linked = await open(
      LINKS,
      { ...NONE, email: "ana@example.com", offer: false },
      {
        prepare: (api) => {
          const unlink = api.meetingGoogle.unlink;
          api.meetingGoogle.unlink = async () => {
            await new Promise<void>((done) => (go = done));
            return unlink();
          };
        },
      },
    );
    await click("Desconectar");
    expect(button("Desconectar").disabled).toBe(true);
    await act(async () => go());
    await settle(6);
    expect(calls(linked.state, "meetingGoogle.unlink")).toHaveLength(1);
    expect(rowOf()?.textContent).toContain("O Lodi vai reconhecer você em todo Google Meet.");
  });

  test("beside an outside app, under it; the app's list failing doesn't take it", async () => {
    const social = { name: "Example Chat", links: [] };
    await open(LINKS, NONE, { prepare: (_, state) => void Object.assign(state, { surface: social }) });
    expect([...document.querySelectorAll(".ac-setrow__title")].map((el) => el.textContent)).toEqual([
      "Example Chat",
      "Google Meet",
    ]);
    cleanup();
    await open(LINKS, NONE, {
      prepare: (api, state) => {
        state.surface = social;
        api.surfaces.list = async () => {
          throw new ApiError(403, "forbidden", "No");
        };
      },
    });
    expect(rowOf()).not.toBeNull();
  });

  test("the tab and ⌘K, by its name or Google Meet's: there with this row alone, gone with nothing in it", async () => {
    for (const [google, there] of [
      [NONE, true],
      [undefined, false],
    ] as const) {
      const { app } = await open(`/org/${ORG_ID}/settings/account`, google);
      expect(screen().queryByRole("tab", { name: "Contas vinculadas" }) !== null).toBe(there);
      await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
      const palette = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
      for (const words of ["Contas vinculadas", "Google Meet"]) {
        await act(async () => fireEvent.change(palette, { target: { value: words } }));
        await settle(2);
        const found = screen().queryAllByRole("option");
        expect(found.some((o) => o.textContent?.startsWith("Contas vinculadas"))).toBe(there);
      }
      expect(app.router.state.location.pathname).toEndWith("/account");
      cleanup();
    }
  });
});

describe("back from Google in the desktop app's window", () => {
  const back = async (query: string, prepare?: (api: Api, state: State) => void) => {
    const opened = await chat(NONE, [card()], prepare);
    expect(offers()).toBe(1);
    await act(async () => opened.app.router.history.push(`/desktop/connector?org=${ORG_ID}&${query}`));
    await settle(10);
    return opened;
  };

  test("connected: the conversation again, with no row left on the card, not even for a moment", async () => {
    let shown = 0;
    const { app } = await back("state=s1&code=c1", (api, state) => {
      api.connectors.completeOAuth = async () => {
        state.meetingGoogle = { ...NONE, email: "ana@example.com", offer: false };
        return { connector: "meeting-google", outcome: "connected", returnTo: `${CHAT}?m=1` };
      };
      const get = api.meetingGoogle.get;
      api.meetingGoogle.get = async () => {
        if (state.meetingGoogle?.email) shown += offers();
        return get();
      };
    });
    expect(app.router.state.location.pathname).toBe(CHAT);
    expect(app.router.state.location.search).not.toHaveProperty("connected");
    expect(toasts()).toEqual(["Conectado. O Lodi reconhece você no Google Meet."]);
    expect([offers(), shown]).toEqual([0, 0]);
    expect(app.services.queryClient.getQueryData<MeetingGoogle>(keys.meetingGoogle)?.offer).toBe(false);
  });

  test("a colleague's account, or a cancel at Google: Linked accounts, with why", async () => {
    const taken = await back("state=s1&code=c1", (api) => {
      api.connectors.completeOAuth = async () => {
        throw new ApiError(409, "meeting_google.taken", "Taken");
      };
    });
    expect(taken.app.router.state.location.pathname).toBe(LINKS);
    expect(toasts()).toEqual(["Essa conta do Google é de outra pessoa daqui. Escolha outra."]);
    expect(rowOf()?.textContent).toContain("Conectar");
    cleanup();
    const canceled = await back("state=meeting-google&error=access_denied");
    expect(canceled.app.router.state.location.pathname).toBe(LINKS);
    expect(toasts()).toEqual(["A conexão foi cancelada. Nada mudou."]);
  });
});
