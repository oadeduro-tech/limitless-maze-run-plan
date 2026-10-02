export type Direction = "up" | "down" | "left" | "right";
export type Cell = 0 | 1 | 2; // floor, wall, exit

export type Vec = { x: number; y: number };

export type Player = Vec & {
  id?: string;
  name?: string;
  color?: string;
  direction: Direction;
  speed: number;
  energy: number;
  score?: number;
  chain?: number;
  connected?: boolean;
  character?: "comet" | "night" | "nova" | "warden";
};

export type Hazard = Vec & {
  vx: number;
  vy: number;
  radius: number;
  kind?: "orb" | "monster" | "black-gem" | "plasma";
  active?: boolean;
};

export type Snapshot = {
  status: "ready" | "running" | "won" | "countdown" | "results" | "disconnected";
  score: number;
  energy: number;
  fireballs: number;
  gemPickups: number;
  level: number;
  trophyUntil: number;
  player: Vec;
  players: Array<Player & { id: string; name: string; color: string; score: number; chain: number; connected: boolean }>;
  hazards: Hazard[];
  remainingShards: number;
  phase: "lobby" | "countdown" | "running" | "results";
  remainingMs: number;
  roomCode?: string;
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
