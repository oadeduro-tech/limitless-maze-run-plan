const port = process.env.PORT || "8787";
const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
const messages = [];
socket.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  messages.push(message);
  if (message.kind === "room" && message.phase === "lobby") socket.send(JSON.stringify({ type: "room:start" }));
  if (message.kind === "room" && message.phase === "countdown") {
    console.log(JSON.stringify({ soloStart: true, players: message.players.length, phase: message.phase }));
    socket.close();
    process.exit(0);
  }
});
socket.addEventListener("open", () => socket.send(JSON.stringify({ type: "room:create", name: "SOLO TEST", character: "comet" })));
socket.addEventListener("error", () => process.exit(1));
setTimeout(() => { console.error(JSON.stringify(messages)); process.exit(1); }, 4000);
