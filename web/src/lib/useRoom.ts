import { useSyncExternalStore } from "react";
import type { RoomConnection, RoomSnapshot } from "./room";

/** Re-render whenever the room's snapshot changes. */
export function useRoom(room: RoomConnection): RoomSnapshot {
  return useSyncExternalStore(room.subscribe, room.getSnapshot);
}
