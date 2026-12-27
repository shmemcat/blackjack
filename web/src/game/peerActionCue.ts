import type { TableEvent, TableMode, TurnActionVerb } from "./types";

export interface PeerActionCue {
  eventId: string;
  seatId: string;
  action: TurnActionVerb;
  label: string;
}

const PEER_ACTION_LABELS: Record<TurnActionVerb, string> = {
  hit: "Hit",
  stand: "Stand",
  double: "Double",
  split: "Split",
};

export function getPeerActionCueFromEvent(
  event: TableEvent | null,
  mySeatId: string,
  mode: TableMode,
): PeerActionCue | null {
  if (mode !== "online" || !event || !event.action) return null;
  if (!event.seatId || event.seatId === "dealer" || event.seatId === mySeatId) {
    return null;
  }
  return {
    eventId: event.id,
    seatId: event.seatId,
    action: event.action,
    label: PEER_ACTION_LABELS[event.action],
  };
}

export function getSelfActionCueFromEvent(
  event: TableEvent | null,
  targetSeatId: string,
): PeerActionCue | null {
  if (!event || !event.action) return null;
  if (!event.seatId || event.seatId !== targetSeatId) {
    return null;
  }
  return {
    eventId: event.id,
    seatId: event.seatId,
    action: event.action,
    label: PEER_ACTION_LABELS[event.action],
  };
}

export function getPeerActionCueDurationMs(
  action: TurnActionVerb,
  reducedMotion: boolean,
): number {
  if (reducedMotion) return 260;
  switch (action) {
    case "stand":
      return 650;
    case "hit":
      return 750;
    case "double":
      return 800;
    case "split":
      return 850;
  }
}
