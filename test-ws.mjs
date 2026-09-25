const port = process.env.PORT || "8787";
const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
socket.addEventListener("open", () => { console.log("open"); socket.send(JSON.stringify({ type: "room:create", name: "LOCAL TEST", character: "comet" })); });
socket.addEventListener("message", (event) => { console.log(String(event.data)); socket.close(); process.exit(0); });
socket.addEventListener("error", (event) => { console.error("error", event); process.exit(1); });
setTimeout(() => { console.error("timeout"); process.exit(1); }, 3000);
