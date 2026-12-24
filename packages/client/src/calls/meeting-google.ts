import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { useMeetingGoogle } from "../api/queries";
import type { CallMeetingCard } from "./types";

/** Google's page for connecting the account Lodi knows me by in meetings; its answer changes nothing yet. */
export function useStartMeetingGoogle() {
  const api = useApi();
  return useMutation({
    mutationFn: (input: { orgId: string; returnTo?: string }) => api.meetingGoogle.start(input.orgId, input.returnTo),
    meta: { silent: true },
  });
}

function useMeetingGoogleChange(change: "unlink" | "skip") {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.meetingGoogle[change](),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.meetingGoogle }),
    // Put off, it is gone from the card already: a refusal changes nothing they see.
    meta: { silent: change === "skip" },
  });
}
export const useUnlinkMeetingGoogle = () => useMeetingGoogleChange("unlink");

/** The meetings whose offer was closed here: the server only counts, and ends it for good with the second. */
const closedOffers = new Set<string>();

/** Connecting Google, offered on a meeting's card to who sent its link while Lodi is on it and can't know them there. */
export function useMeetingGoogleOffer(card: CallMeetingCard, me: string | null | undefined) {
  const may = card.platform === "meet" && card.state !== "ended" && Boolean(me) && card.byUserId === me;
  const google = useMeetingGoogle(may);
  const skip = useMeetingGoogleChange("skip");
  return {
    offered: may && google.data?.offer === true && !closedOffers.has(card.meetingId),
    close: () => {
      closedOffers.add(card.meetingId);
      skip.mutate();
    },
  };
}
