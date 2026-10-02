import type { Direction } from "../game/types";
import type { Ability, CharacterId, ClientMessage, RoomState, ServerMessage } from "./protocol";

export type TransportStatus = "idle" | "connecting" | "connected" | "reconnecting" | "closed";

type ListenerMap = {
  room: (state: RoomState) => void;
  snapshot: (message: Extract<ServerMessage, { kind: "snapshot" }>) => void;
  results: (message: Extract<ServerMessage, { kind: "results" }>) => void;
  error: (message: string) => void;
  status: (status: TransportStatus) => void;
};

export class MultiplayerTransport {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private shouldReconnect = true;
  private lastRoom?: { code: string; name: string; character: CharacterId; reconnectToken?: string };
  private pendingRoom?: { name: string; character: CharacterId };
  private pending: ClientMessage[] = [];
  private listeners: Partial<ListenerMap> = {};

  on<K extends keyof ListenerMap>(event: K, callback: ListenerMap[K]) {
    this.listeners[event] = callback;
    return () => delete this.listeners[event];
  }

  connect() {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return;
    this.shouldReconnect = true;
    this.emit("status", "connecting");
    const protocol = window.location.protocol === "https:" ? "wss" : "ws";
    const url = `${protocol}://${window.location.host}/ws`;
    this.socket = new WebSocket(url);
    this.socket.addEventListener("open", () => {
      this.emit("status", "connected");
      const queued = this.pending.splice(0);
      queued.forEach((message) => this.send(message));
      if (this.lastRoom && !queued.some((message) => message.type === "room:join")) this.send({ type: "room:join", ...this.lastRoom });
    });
    this.socket.addEventListener("message", (event) => {
      try {
        this.handleMessage(JSON.parse(String(event.data)) as ServerMessage);
      } catch {
        this.emit("error", "Received an invalid multiplayer message.");
      }
    });
    this.socket.addEventListener("close", () => {
      this.emit("status", this.shouldReconnect ? "reconnecting" : "closed");
      if (this.shouldReconnect) this.scheduleReconnect();
    });
    this.socket.addEventListener("error", () => this.emit("error", "Multiplayer connection interrupted."));
  }

  close() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
    this.socket?.close();
    this.socket = null;
    this.emit("status", "closed");
  }

  createRoom(name: string, character: CharacterId) {
    this.lastRoom = undefined;
    this.pendingRoom = { name, character };
    this.send({ type: "room:create", name, character });
  }

  joinRoom(code: string, name: string, character: CharacterId) {
    this.lastRoom = { code: code.toUpperCase(), name, character };
    this.send({ type: "room:join", ...this.lastRoom });
  }

  leaveRoom() {
    this.lastRoom = undefined;
    this.pendingRoom = undefined;
    this.send({ type: "room:leave" });
  }

  startRound() { this.send({ type: "room:start" }); }
  rematch() { this.send({ type: "room:rematch" }); }
  heartbeat() { this.send({ type: "game:heartbeat" }); }
  sendInput(sequence: number, direction: Direction) { this.send({ type: "game:input", sequence, direction }); }
  fireball(sequence: number) { this.send({ type: "game:fireball", sequence }); }
  ultraFireball(sequence: number) { this.send({ type: "game:ultraFireball", sequence }); }
  ability(ability: Ability, sequence: number) { this.send({ type: "game:ability", ability, sequence }); }

  private send(message: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
    else if (message.type === "room:create" || message.type === "room:join" || message.type === "room:start" || message.type === "room:leave" || message.type === "room:rematch" || message.type === "game:fireball" || message.type === "game:ultraFireball" || message.type === "game:ability") {
      if (!this.pending.some((queued) => queued.type === message.type && (message.type !== "game:fireball" || queued.type === "game:fireball"))) this.pending.push(message);
    }
  }

  private handleMessage(message: ServerMessage) {
    if (message.kind === "room") {
      if (this.pendingRoom && !this.lastRoom) this.lastRoom = { code: message.code, ...this.pendingRoom, reconnectToken: message.reconnectToken };
      else if (this.lastRoom && message.reconnectToken) this.lastRoom.reconnectToken = message.reconnectToken;
      this.emit("room", message);
    }
    else if (message.kind === "snapshot") this.emit("snapshot", message);
    else if (message.kind === "results") this.emit("results", message);
    else if (message.kind === "error") this.emit("error", message.message);
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 1200);
  }

  private emit<K extends keyof ListenerMap>(event: K, value: Parameters<ListenerMap[K]>[0]) {
    const callback = this.listeners[event] as ((value: Parameters<ListenerMap[K]>[0]) => void) | undefined;
    callback?.(value);
  }
}
