import { useEffect, useState } from "react";
import { Home } from "./components/Home";
import { RoomView } from "./components/RoomView";
import { rememberedRoom } from "./lib/ids";
import { RoomConnection } from "./lib/room";
import { isValidRoomCode, normalizeRoomCode } from "./lib/roomCode";

/**
 * The invite link is `https://site/#K7Q2MX`. The code lives in the URL *hash*,
 * which browsers never send to the web server: the static host can't log
 * which room anyone opened, and no server-side routing is needed.
 */
function codeFromHash(): string | null {
  const code = normalizeRoomCode(location.hash.slice(1));
  return isValidRoomCode(code) ? code : null;
}

export function App() {
  const [room, setRoom] = useState<RoomConnection | null>(null);
  const [invitedCode] = useState(codeFromHash);

  // After a refresh, step straight back into the room this tab was in.
  useEffect(() => {
    if (invitedCode && rememberedRoom() === invitedCode) setRoom(RoomConnection.join(invitedCode));
  }, [invitedCode]);

  const leave = () => {
    room?.leave();
    setRoom(null);
    history.replaceState(null, "", location.pathname + location.search);
  };

  if (room) return <RoomView room={room} onLeave={leave} />;
  return (
    <Home
      invitedCode={invitedCode}
      onCreate={() => setRoom(RoomConnection.create())}
      onJoin={(code) => setRoom(RoomConnection.join(code))}
    />
  );
}
