import type { Direction, Hazard, Vec } from "../game/types";

export type RoomPhase = "lobby" | "countdown" | "running" | "results";
export type CharacterId = "comet" | "night" | "nova" | "warden";
export type Ability = "speed" | "plasma" | "shield" | "phase" | "emp";

export type RoomPlayer = {
  id: string;
  name: string;
  color: string;
  character: CharacterId;
  connected: boolean;
  score: number;
  energy: number;
};

export type AuthoritativePlayer = RoomPlayer & {
  x: number;
  y: number;
  direction: Direction;
  chain: number;
  speedBoostUntil: number;
  invincibleUntil: number;
  phaseUntil: number;
  shield: boolean;
  plasmaShots: number;
  empAvailable: boolean;
  energyCharge: number;
  ultraFireballs: number;
};

export type AuthoritativeSnapshot = {
  kind: "snapshot";
  serverTick: number;
  phase: RoomPhase;
  remainingMs: number;
  localPlayerId: string;
  players: AuthoritativePlayer[];
  shards: Vec[];
  hazards: Hazard[];
  fireballs: number;
  gemPickups: number;
  level: number;
  trophyUntil: number;
  blackGem: Vec | null;
  blackGemSpawned: boolean;
  speedBoostUntil: number;
  invincibleUntil: number;
  phaseUntil: number;
  shield: boolean;
  plasmaShots: number;
  empAvailable: boolean;
  energyCharge: number;
  ultraFireballs: number;
  events: string[];
};

export type RoomState = {
  kind: "room";
  code: string;
  ownerId: string;
  phase: RoomPhase;
  players: RoomPlayer[];
  maxPlayers: number;
  reconnectToken?: string;
};

export type ResultsState = {
  kind: "results";
  rankings: Array<RoomPlayer & { rank: number }>;
};

export type ClientMessage =
  | { type: "room:create"; name: string; character: CharacterId }
  | { type: "room:join"; code: string; name: string; character: CharacterId; reconnectToken?: string }
  | { type: "room:leave" }
  | { type: "room:start" }
  | { type: "room:rematch" }
  | { type: "game:input"; sequence: number; direction: Direction }
  | { type: "game:fireball"; sequence: number }
  | { type: "game:ultraFireball"; sequence: number }
  | { type: "game:ability"; ability: Ability; sequence: number }
  | { type: "game:heartbeat" };

export type ServerMessage =
  | RoomState
  | AuthoritativeSnapshot
  | ResultsState
  | { kind: "error"; message: string };
