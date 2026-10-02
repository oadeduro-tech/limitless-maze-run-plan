import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "node:http";
import { canOccupy, createMaze, isWall, spawnShards, COLS, ROWS } from "../src/game/maze";
import type { Direction, Hazard, Vec } from "../src/game/types";
import type { Ability, AuthoritativePlayer, AuthoritativeSnapshot, CharacterId, ClientMessage, ResultsState, RoomPlayer, RoomState } from "../src/network/protocol";
import { authenticateAccount, createAccount, createSession, databaseEnabled, deleteSession, getAccountBySession, getLeaderboard, initializeDatabase, recordRound, type Account } from "./db";

const PORT = Number(process.env.PORT || 8787);
const ROUND_MS = 90_000;
const COUNTDOWN_MS = 5_000;
const COLORS = ["#e9ff4f", "#57e7ff", "#ff4d5a", "#9d7aff", "#ffc866", "#b5ffdb", "#ff9adc", "#89a8ff"];
const NAMES = ["VECTOR", "NOVA", "ORBIT", "GLITCH", "ECHO", "KILO", "MICA"];
const starts: Vec[] = [{ x: 1.5, y: 1.5 }, { x: 23.5, y: 17.5 }, { x: 21.5, y: 12.5 }, { x: 3.5, y: 12.5 }, { x: 21.5, y: 1.5 }, { x: 5.5, y: 17.5 }, { x: 13.5, y: 3.5 }, { x: 13.5, y: 15.5 }];

const directionVector: Record<Direction, Vec> = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
const rooms = new Map<string, Room>();
const sockets = new Set<WebSocket>();

type ServerPlayer = AuthoritativePlayer & { ws: WebSocket; reconnectToken: string; lastSequence: number; overload: number; speed: number; lastSeen: number; accountId?: string; eliminated?: boolean; fireballs: number; gemPickups: number; fireballGranted: boolean; hits: number };

function send(ws: WebSocket, message: unknown) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); }
function makeCode() { let code = ""; const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; do { code = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join(""); } while (rooms.has(code)); return code; }
function token() { return randomBytes(18).toString("hex"); }
function safeName(name: unknown, fallback: string) { return typeof name === "string" && name.trim() ? name.trim().slice(0, 18) : fallback; }
function isDirection(value: unknown): value is Direction { return value === "up" || value === "down" || value === "left" || value === "right"; }
function isCharacter(value: unknown): value is CharacterId { return value === "comet" || value === "night" || value === "nova" || value === "warden"; }

class Room {
  readonly code: string;
  ownerId = "";
  phase: RoomState["phase"] = "lobby";
  players = new Map<string, ServerPlayer>();
  shards: Vec[] = [];
  hazards: Hazard[] = [];
  serverTick = 0;
  level = 1;
  trophyUntil = 0;
  countdownUntil = 0;
  roundEndsAt = 0;
  startedAt = 0;
  private grid = createMaze();
  blackGem: Vec | null = null;
  blackGemSpawned = false;
  monsterCloned = false;
  events: string[] = [];

  constructor(code: string) { this.code = code; }

  add(socket: WebSocket, name: string, character: CharacterId, reconnectToken?: string, account?: Account | null) {
    let existing = reconnectToken ? Array.from(this.players.values()).find((p) => p.reconnectToken === reconnectToken) : undefined;
    if (existing) {
      existing.ws = socket; existing.connected = true; existing.lastSeen = Date.now();
      this.sendRoom(existing);
      this.broadcastRoom();
      return existing;
    }
    if (this.players.size >= 3) throw new Error("This lobby supports up to three runners.");
    const id = `p_${randomBytes(5).toString("hex")}`;
    const index = this.players.size;
    const spawn = starts[index] || { x: 1.5, y: 1.5 };
    const player: ServerPlayer = {
      id, name: safeName(name, NAMES[index] || `RUNNER ${index + 1}`), color: COLORS[index], connected: true,
      score: 0, energy: 2, energyCharge: 0, fireballs: 0, ultraFireballs: 1, gemPickups: 0, fireballGranted: false, hits: 0, speedBoostUntil: 0, invincibleUntil: 0, phaseUntil: 0, shield: false, plasmaShots: 0, empAvailable: true, character, x: spawn.x, y: spawn.y, direction: "right", chain: 0,
      ws: socket, reconnectToken: token(), lastSequence: -1, overload: 0, speed: 6.6, lastSeen: Date.now(), accountId: account?.id,
    };
    this.players.set(id, player);
    if (!this.ownerId) this.ownerId = id;
    this.sendRoom(player);
    this.broadcastRoom();
    return player;
  }

  removeSocket(socket: WebSocket) {
    const player = Array.from(this.players.values()).find((p) => p.ws === socket);
    if (!player) return;
    player.connected = false; player.lastSeen = Date.now();
    this.broadcastRoom();
  }

  detach(playerId: string) {
    const player = this.players.get(playerId);
    if (!player) return;
    player.connected = false; player.lastSeen = Date.now();
    this.broadcastRoom();
  }

  start(requester: string) {
    if (requester !== this.ownerId) throw new Error("Only the room owner can start the round.");
    if (this.players.size < 1) throw new Error("A room needs at least one runner.");
    if (this.phase === "running" || this.phase === "countdown") return;
    this.resetRound();
    this.phase = "countdown";
    this.startedAt = Date.now() + COUNTDOWN_MS;
    this.countdownUntil = Date.now() + COUNTDOWN_MS;
    this.broadcastRoom();
  }

  rematch(requester: string) { this.start(requester); }

  input(playerId: string, sequence: number, direction: Direction) {
    const player = this.players.get(playerId);
    if (!player || sequence <= player.lastSequence || this.phase !== "running") return;
    player.lastSequence = sequence; player.direction = direction; player.lastSeen = Date.now();
  }

  fireball(playerId: string, sequence: number) {
    const player = this.players.get(playerId);
    if (!player || player.eliminated || sequence <= player.lastSequence || this.phase !== "running" || player.fireballs <= 0) return;
    player.lastSequence = sequence;
    player.fireballs -= 1;
    const vector = directionVector[player.direction];
    const target = this.hazards
      .filter((hazard) => hazard.active !== false)
      .map((hazard) => ({ hazard, dx: hazard.x - player.x, dy: hazard.y - player.y }))
      .filter(({ dx, dy }) => dx * vector.x + dy * vector.y > 0 && Math.abs(dx * vector.y - dy * vector.x) < 1.05)
      .sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy))[0];
    if (target) target.hazard.active = false;
  }

  ultraFireball(playerId: string, sequence: number) {
    const player = this.players.get(playerId);
    if (!player || player.eliminated || sequence <= player.lastSequence || this.phase !== "running" || player.ultraFireballs <= 0) return;
    player.lastSequence = sequence;
    player.ultraFireballs -= 1;
    const vector = directionVector[player.direction];
    this.hazards.forEach((hazard) => {
      if (hazard.active === false || hazard.kind === "black-gem") return;
      const dx = hazard.x - player.x;
      const dy = hazard.y - player.y;
      const forward = dx * vector.x + dy * vector.y;
      const lateral = Math.abs(dx * vector.y - dy * vector.x);
      if (forward > 0 && forward < 7 && lateral < 1.6) hazard.active = false;
    });
    this.events = [`${player.name} FIRED ULTRA FIREBALL`, ...this.events].slice(0, 4);
  }

  ability(playerId: string, sequence: number, ability: Ability) {
    const player = this.players.get(playerId);
    if (!player || player.eliminated || sequence <= player.lastSequence || this.phase !== "running") return;
    player.lastSequence = sequence;
    const now = Date.now();
    if (ability === "speed") player.speedBoostUntil = now + 6500;
    if (ability === "phase") player.phaseUntil = now + 5000;
    if (ability === "shield" && player.energyCharge >= 100) { player.energyCharge = 0; player.shield = true; }
    if (ability === "plasma" && player.plasmaShots > 0) { player.plasmaShots -= 1; this.disableNearestHazard(player, 3.5); }
    if (ability === "emp" && player.empAvailable) {
      player.empAvailable = false;
      const nearbyPlayers = Array.from(this.players.values()).filter((target) => target.id !== player.id && target.connected && !target.eliminated && Math.hypot(target.x - player.x, target.y - player.y) <= 4.5);
      this.hazards.forEach((hazard) => { if (hazard.kind === "monster" && Math.hypot(hazard.x - player.x, hazard.y - player.y) <= 5.5) hazard.active = false; });
      nearbyPlayers.forEach((target) => {
        if (target.shield) { target.shield = false; target.overload = .3; this.events = [`${player.name} DISRUPTED ${target.name}`, ...this.events].slice(0, 4); return; }
        target.hits += 1; target.energy = Math.max(0, 2 - target.hits); target.overload = 1.25;
        if (target.hits >= 2) { target.eliminated = true; this.events = [`${player.name} DESTROYED ${target.name}`, ...this.events].slice(0, 4); }
        else this.events = [`${player.name} HIT ${target.name}`, ...this.events].slice(0, 4);
      });
      this.events = [`${player.name} FIRED EMP`, ...this.events].slice(0, 4);
    }
  }

  private disableNearestHazard(player: ServerPlayer, range: number) {
    const target = this.hazards.filter((hazard) => hazard.active !== false).sort((a, b) => Math.hypot(a.x - player.x, a.y - player.y) - Math.hypot(b.x - player.x, b.y - player.y))[0];
    if (target && Math.hypot(target.x - player.x, target.y - player.y) <= range) target.active = false;
  }

  tick(now: number) {
    if (this.phase === "countdown" && now >= this.countdownUntil) { this.phase = "running"; this.startedAt = now; this.roundEndsAt = now + ROUND_MS; this.broadcastRoom(); }
    if (this.phase !== "running") return;
    if (now >= this.roundEndsAt) { this.finish(); return; }
    this.serverTick++;
    if (now - this.startedAt >= 10_000) { this.hazards.forEach((hazard) => { if (hazard.kind === "monster") hazard.active = true; }); if (!this.blackGemSpawned) { this.blackGem = { x: 19.5, y: 11.5 }; this.blackGemSpawned = true; this.events = ["BLACK GEM DETECTED — FIND IT", ...this.events].slice(0, 4); } }
    if (now - this.startedAt >= 20_000 && !this.monsterCloned) {
      const monster = this.hazards.find((hazard) => hazard.kind === "monster");
      if (monster) { this.hazards.push({ ...monster, x: 5.5, y: 16.5, active: true }); this.monsterCloned = true; this.events = ["VOID SLOB MULTIPLIED ×2", ...this.events].slice(0, 4); }
    }
    if (this.serverTick >= 300) this.players.forEach((player) => { if (!player.fireballGranted) { player.fireballGranted = true; player.fireballs = 1; } });
    this.updateHazards(1 / 20);
    this.players.forEach((player) => { if (player.connected) this.updatePlayer(player, 1 / 20); });
    if (this.shards.length === 0) this.advanceLevel();
    if (this.serverTick % 2 === 0) this.broadcastSnapshots(now);
  }

  cleanup(now: number) {
    for (const [id, player] of this.players) if (!player.connected && now - player.lastSeen > 60_000) this.players.delete(id);
    if (!this.players.size || (this.phase === "lobby" && now - Math.max(...Array.from(this.players.values()).map((p) => p.lastSeen)) > 600_000)) { rooms.delete(this.code); return; }
    if (this.ownerId && !this.players.has(this.ownerId)) this.ownerId = Array.from(this.players.keys())[0] || "";
  }

  private resetRound() {
    this.grid = createMaze();
    this.shards = spawnShards(this.grid, starts[0], 32);
    this.hazards = [
      { x: 11.5, y: 9.5, vx: 2.2, vy: 0, radius: 0.25, kind: "orb", active: true },
      { x: 21.5, y: 3.5, vx: -1.8, vy: 0, radius: 0.25, kind: "orb", active: true },
      { x: 5.5, y: 15.5, vx: 1.7, vy: 0, radius: 0.25, kind: "orb", active: true },
      { x: 21.5, y: 16.5, vx: 0, vy: 0, radius: 0.45, kind: "monster", active: false },
    ];
    Array.from(this.players.values()).forEach((player, index) => { const spawn = starts[index] || starts[0]; player.x = spawn.x; player.y = spawn.y; player.score = 0; player.energy = 2; player.energyCharge = 0; player.fireballs = 0; player.ultraFireballs = 1; player.gemPickups = 0; player.fireballGranted = false; player.hits = 0; player.plasmaShots = 5; player.empAvailable = true; player.shield = false; player.speedBoostUntil = 0; player.invincibleUntil = 0; player.phaseUntil = 0; player.chain = 0; player.overload = 0; player.lastSequence = -1; player.direction = "right"; player.eliminated = false; });
    this.serverTick = 0;
    this.level = 1;
    this.trophyUntil = 0;
    this.blackGem = null;
    this.blackGemSpawned = false;
    this.monsterCloned = false;
    this.events = [];
  }

  private advanceLevel() {
    if (this.level >= 5) { this.finish(); return; }
    this.level += 1;
    this.grid = createMaze();
    this.shards = spawnShards(this.grid, starts[0], 32 + this.level * 4);
    this.hazards = [
      { x: 11.5, y: 9.5, vx: 0, vy: 0, radius: 0.25, kind: "orb" as const, active: true },
      { x: 21.5, y: 3.5, vx: 0, vy: 0, radius: 0.25, kind: "orb" as const, active: true },
      { x: 5.5, y: 15.5, vx: 0, vy: 0, radius: 0.25, kind: "orb" as const, active: true },
      { x: 17.5, y: 7.5, vx: 0, vy: 0, radius: 0.27, kind: "orb" as const, active: true },
      { x: 21.5, y: 16.5, vx: 0, vy: 0, radius: 0.45, kind: "monster" as const, active: true },
    ];
    this.players.forEach((player) => { player.x = 1.5; player.y = 1.5; player.fireballs = 3; player.ultraFireballs = 1; player.fireballGranted = true; player.plasmaShots = 5; player.empAvailable = true; player.gemPickups = 0; player.eliminated = false; player.energy = 2; player.energyCharge = 0; player.hits = 0; player.shield = false; });
    this.blackGem = null;
    this.blackGemSpawned = false;
    this.monsterCloned = false;
    this.trophyUntil = Date.now() + 2000;
  }

  private updatePlayer(player: ServerPlayer, dt: number) {
    if (player.eliminated) return;
    player.overload = Math.max(0, player.overload - dt);
    const velocity = directionVector[player.direction];
    const speed = player.overload > 0 ? player.speed * .42 : Date.now() < player.speedBoostUntil ? player.speed * 2.45 : player.speed;
    const nx = player.x + velocity.x * speed * dt;
    const ny = player.y + velocity.y * speed * dt;
    if (Date.now() < player.phaseUntil || canOccupy(this.grid, nx, player.y, .23)) player.x = nx;
    if (Date.now() < player.phaseUntil || canOccupy(this.grid, player.x, ny, .23)) player.y = ny;
    for (let i = this.shards.length - 1; i >= 0; i--) if (Math.hypot(this.shards[i].x - player.x, this.shards[i].y - player.y) < .48) { this.shards.splice(i, 1); player.score += 100; player.energyCharge = Math.min(100, player.energyCharge + 8); player.chain = Math.min(10, player.chain + 1); if (this.serverTick >= 300) player.gemPickups += 1; }
    if (this.blackGem && Math.hypot(this.blackGem.x - player.x, this.blackGem.y - player.y) < .6) { this.blackGem = null; player.invincibleUntil = Date.now() + 10_000; this.events = [`${player.name} ATE THE BLACK GEM — INVINCIBLE`, ...this.events].slice(0, 4); }
    for (const hazard of this.hazards) if (hazard.active !== false && Math.hypot(hazard.x - player.x, hazard.y - player.y) < .52 && player.overload <= 0 && Date.now() >= player.invincibleUntil && Date.now() >= player.phaseUntil) { if (player.shield) { player.shield = false; player.overload = .3; continue; } player.hits += 1; player.energy = Math.max(0, 2 - player.hits); player.score = Math.max(0, player.score - 150); player.chain = 0; player.overload = 1.25; if (player.hits >= 2) { player.eliminated = true; this.events = [`${player.name} ELIMINATED`, ...this.events].slice(0, 4); } }
  }

  private updateHazards(dt: number) {
    for (const hazard of this.hazards) {
      if (hazard.active === false) continue;
      const targets = Array.from(this.players.values()).filter((player) => player.connected && !player.eliminated);
      const target = targets.sort((a, b) => Math.hypot(a.x - hazard.x, a.y - hazard.y) - Math.hypot(b.x - hazard.x, b.y - hazard.y))[0];
      if (target) {
        const dx = target.x - hazard.x;
        const dy = target.y - hazard.y;
        const chaseSpeed = hazard.kind === "monster" ? 3.15 + this.level * .28 : this.serverTick >= 200 ? 2.15 + this.level * .16 : 1.45 + this.level * .14;
        if (Math.abs(dx) >= Math.abs(dy)) { hazard.vx = Math.sign(dx) * chaseSpeed; hazard.vy = 0; }
        else { hazard.vx = 0; hazard.vy = Math.sign(dy) * chaseSpeed; }
      }
      const nx = hazard.x + hazard.vx * dt;
      const ny = hazard.y + hazard.vy * dt;
      if (!canOccupy(this.grid, nx, hazard.y, hazard.radius)) hazard.vx *= -1; else hazard.x = nx;
      if (!canOccupy(this.grid, hazard.x, ny, hazard.radius)) hazard.vy *= -1; else hazard.y = ny;
      const cx = Math.floor(hazard.x); const cy = Math.floor(hazard.y);
      if (Math.abs(hazard.vy) > 0 && !isWall(this.grid, cx + 1, cy) && !isWall(this.grid, cx - 1, cy)) { hazard.vx = hazard.vy > 0 ? 1.7 : -1.7; hazard.vy = 0; }
      else if (Math.abs(hazard.vx) > 0 && !isWall(this.grid, cx, cy + 1) && !isWall(this.grid, cx, cy - 1)) { hazard.vy = hazard.vx > 0 ? 1.7 : -1.7; hazard.vx = 0; }
    }
  }

  private finish() {
    this.phase = "results";
    const rankings = Array.from(this.players.values()).sort((a, b) => b.score - a.score).map((p, index) => ({ rank: index + 1, id: p.id, name: p.name, color: p.color, character: p.character, connected: p.connected, score: p.score, energy: p.energy }));
    const message: ResultsState = { kind: "results", rankings };
    this.players.forEach((p) => send(p.ws, message));
    this.broadcastRoom();
    const scores = Array.from(this.players.values()).filter((p) => p.accountId).sort((a, b) => b.score - a.score).map((p, index) => ({ accountId: p.accountId!, score: p.score, rank: index + 1, won: index === 0 }));
    if (scores.length) void recordRound(this.code, new Date(this.startedAt || Date.now()), new Date(), scores).catch((error) => console.error("Could not persist round", error));
  }

  private publicPlayers(): RoomPlayer[] { return Array.from(this.players.values()).map((p) => ({ id: p.id, name: p.name, color: p.color, character: p.character, connected: p.connected, score: p.score, energy: p.energy })); }
  private roomState(forPlayer?: ServerPlayer): RoomState { return { kind: "room", code: this.code, ownerId: this.ownerId, phase: this.phase, players: this.publicPlayers(), maxPlayers: 3, reconnectToken: forPlayer?.reconnectToken }; }
  private sendRoom(player: ServerPlayer) { send(player.ws, this.roomState(player)); }
  private broadcastRoom() { this.players.forEach((player) => this.sendRoom(player)); }
  private broadcastSnapshots(now: number) {
    const remainingMs = this.phase === "running" ? Math.max(0, this.roundEndsAt - now) : 0;
    this.players.forEach((recipient) => {
      const players: AuthoritativePlayer[] = Array.from(this.players.values()).map((p) => ({ id: p.id, name: p.name, color: p.color, character: p.character, connected: p.connected, score: p.score, energy: p.energy, energyCharge: p.energyCharge, ultraFireballs: p.ultraFireballs, x: p.x, y: p.y, direction: p.direction, chain: p.chain, speedBoostUntil: p.speedBoostUntil, invincibleUntil: p.invincibleUntil, phaseUntil: p.phaseUntil, shield: p.shield, plasmaShots: p.plasmaShots, empAvailable: p.empAvailable }));
      const snapshot: AuthoritativeSnapshot = { kind: "snapshot", serverTick: this.serverTick, phase: this.phase, remainingMs, localPlayerId: recipient.id, players, shards: this.shards, hazards: this.hazards, fireballs: recipient.fireballs, gemPickups: recipient.gemPickups, level: this.level, trophyUntil: this.trophyUntil, blackGem: this.blackGem, blackGemSpawned: this.blackGemSpawned, speedBoostUntil: recipient.speedBoostUntil, invincibleUntil: recipient.invincibleUntil, phaseUntil: recipient.phaseUntil, shield: recipient.shield, plasmaShots: recipient.plasmaShots, empAvailable: recipient.empAvailable, energyCharge: recipient.energyCharge, ultraFireballs: recipient.ultraFireballs, events: this.events };
      send(recipient.ws, snapshot);
    });
  }
}

function findRoomBySocket(socket: WebSocket) { for (const room of rooms.values()) if (Array.from(room.players.values()).some((p) => p.ws === socket)) return room; return undefined; }
function findPlayerId(room: Room, socket: WebSocket) { return Array.from(room.players.values()).find((p) => p.ws === socket)?.id; }
function cookies(request: IncomingMessage) {
  return Object.fromEntries((request.headers.cookie || "").split(";").map((part) => part.trim().split("=")).filter(([key, value]) => key && value));
}
function jsonResponse(response: import("node:http").ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}
async function readJson(request: IncomingMessage) {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  return JSON.parse(body || "{}");
}
async function serveManagedStorage(requestPath: string, response: import("node:http").ServerResponse) {
  if (!requestPath.startsWith("/manus-storage/")) return false;
  const key = requestPath.slice("/manus-storage/".length);
  const forgeBaseUrl = (process.env.BUILT_IN_FORGE_API_URL || "").replace(/\/+$/, "");
  const forgeKey = process.env.BUILT_IN_FORGE_API_KEY;
  if (!key || !forgeBaseUrl || !forgeKey) { response.writeHead(500, { "content-type": "text/plain" }); response.end("Storage proxy not configured"); return true; }
  try {
    const forgeUrl = new URL("v1/storage/presign/get", forgeBaseUrl + "/");
    forgeUrl.searchParams.set("path", key);
    const forgeResponse = await fetch(forgeUrl, { headers: { Authorization: `Bearer ${forgeKey}` } });
    if (!forgeResponse.ok) { response.writeHead(502, { "content-type": "text/plain" }); response.end("Storage backend error"); return true; }
    const payload = await forgeResponse.json() as { url?: string };
    if (!payload.url) { response.writeHead(502, { "content-type": "text/plain" }); response.end("Empty signed URL"); return true; }
    response.writeHead(307, { Location: payload.url, "cache-control": "no-store" });
    response.end();
  } catch { response.writeHead(502, { "content-type": "text/plain" }); response.end("Storage proxy error"); }
  return true;
}
function sessionCookie(token: string, request: IncomingMessage, maxAge = 2592000) { return `limitless_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${process.env.NODE_ENV === "production" || request.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`; }
function validCredentials(body: any) {
  return typeof body?.username === "string" && /^[a-z0-9_]{3,20}$/.test(body.username) && typeof body?.password === "string" && body.password.length >= 8;
}
async function handle(socket: WebSocket, raw: string, account: Account | null) {
  let message: ClientMessage;
  try { message = JSON.parse(raw) as ClientMessage; } catch { send(socket, { kind: "error", message: "Invalid message." }); return; }
  try {
    if (message.type === "room:create") { if (!isCharacter(message.character)) throw new Error("Choose a runner first."); const room = new Room(makeCode()); rooms.set(room.code, room); const player = room.add(socket, account?.displayName || message.name, message.character, undefined, account); (socket as WebSocket & {roomCode?: string}).roomCode = room.code; (socket as WebSocket & {playerId?: string}).playerId = player.id; return; }
    if (message.type === "room:join") { if (!isCharacter(message.character)) throw new Error("Choose a runner first."); const room = rooms.get(message.code.toUpperCase()); if (!room) throw new Error("Room not found."); const player = room.add(socket, account?.displayName || message.name, message.character, message.reconnectToken, account); (socket as WebSocket & {roomCode?: string}).roomCode = room.code; (socket as WebSocket & {playerId?: string}).playerId = player.id; return; }
    const room = findRoomBySocket(socket); if (!room) throw new Error("Join a room first.");
    const playerId = findPlayerId(room, socket); if (!playerId) throw new Error("Player session not found.");
    if (message.type === "room:start") room.start(playerId);
    else if (message.type === "room:rematch") room.rematch(playerId);
    else if (message.type === "room:leave") { room.detach(playerId); socket.close(); }
    else if (message.type === "game:input" && isDirection(message.direction) && Number.isInteger(message.sequence)) room.input(playerId, message.sequence, message.direction);
    else if (message.type === "game:fireball" && Number.isInteger(message.sequence)) room.fireball(playerId, message.sequence);
    else if (message.type === "game:ultraFireball" && Number.isInteger(message.sequence)) room.ultraFireball(playerId, message.sequence);
    else if (message.type === "game:ability" && Number.isInteger(message.sequence)) room.ability(playerId, message.sequence, message.ability);
  } catch (error) { send(socket, { kind: "error", message: error instanceof Error ? error.message : "Request rejected." }); }
}

const dist = join(process.cwd(), "dist", "public");
const httpServer = createServer(async (request, response) => {
  const requestPath = request.url?.split("?")[0] || "/";
  if (requestPath === "/health") { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ok: true, rooms: rooms.size })); return; }
  if (requestPath === "/api/me" && request.method === "GET") { jsonResponse(response, 200, { database: databaseEnabled(), account: await getAccountBySession(cookies(request).limitless_session) }); return; }
  if (requestPath === "/api/leaderboard" && request.method === "GET") { jsonResponse(response, 200, { database: databaseEnabled(), rankings: (await getLeaderboard(25)) || [] }); return; }
  if (requestPath === "/api/auth/signup" && request.method === "POST") {
    if (!databaseEnabled()) { jsonResponse(response, 503, { error: "Accounts require DATABASE_URL." }); return; }
    try {
      const body = await readJson(request);
      if (!validCredentials(body) || typeof body.displayName !== "string" || !body.displayName.trim()) { jsonResponse(response, 400, { error: "Use a username with 3–20 lowercase letters, numbers, or underscores and a password of at least 8 characters." }); return; }
      const account = await createAccount(body.username, body.displayName, body.password);
      if (!account) { jsonResponse(response, 503, { error: "Database unavailable." }); return; }
      const session = await createSession(account.id);
      if (!session) { jsonResponse(response, 503, { error: "Could not start a session." }); return; }
      jsonResponse(response, 201, { account }, { "set-cookie": sessionCookie(session, request) });
    } catch (error) { jsonResponse(response, 409, { error: error instanceof Error && error.message.includes("unique") ? "That username is already taken." : "Could not create account." }); }
    return;
  }
  if (requestPath === "/api/auth/login" && request.method === "POST") {
    if (!databaseEnabled()) { jsonResponse(response, 503, { error: "Accounts require DATABASE_URL." }); return; }
    try {
      const body = await readJson(request);
      if (typeof body.username !== "string" || typeof body.password !== "string") { jsonResponse(response, 400, { error: "Username and password are required." }); return; }
      const account = await authenticateAccount(body.username, body.password);
      if (!account) { jsonResponse(response, 401, { error: "Invalid username or password." }); return; }
      const session = await createSession(account.id);
      if (!session) { jsonResponse(response, 503, { error: "Could not start a session." }); return; }
      jsonResponse(response, 200, { account }, { "set-cookie": sessionCookie(session, request) });
    } catch { jsonResponse(response, 400, { error: "Could not sign in." }); }
    return;
  }
  if (requestPath === "/api/auth/logout" && request.method === "POST") { await deleteSession(cookies(request).limitless_session); jsonResponse(response, 200, { ok: true }, { "set-cookie": sessionCookie("", request, 0) }); return; }
  if (await serveManagedStorage(requestPath, response)) return;
  const safePath = normalize(requestPath).replace(/^([.][.][/\\])+/, "");
  const file = join(dist, safePath === "/" ? "index.html" : safePath);
  const target = existsSync(file) && statSync(file).isFile() ? file : join(dist, "index.html");
  if (!existsSync(target)) { response.writeHead(404); response.end("Build not found"); return; }
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
  response.writeHead(200, { "content-type": types[extname(target)] || "application/octet-stream" }); response.end(readFileSync(target));
});
const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
wss.on("connection", async (socket, request) => { const account = await getAccountBySession(cookies(request).limitless_session); sockets.add(socket); socket.on("message", (data) => void handle(socket, String(data), account)); socket.on("close", () => { sockets.delete(socket); findRoomBySocket(socket)?.removeSocket(socket); }); });
setInterval(() => { const now = Date.now(); rooms.forEach((room) => { room.tick(now); room.cleanup(now); }); }, 50);
initializeDatabase().then(() => httpServer.listen(PORT, "0.0.0.0", () => console.log(`LIMITLESS server listening on ${PORT} (database: ${databaseEnabled() ? "connected" : "disabled"})`))).catch((error) => { console.error("Database initialization failed", error); httpServer.listen(PORT, "0.0.0.0", () => console.log(`LIMITLESS server listening on ${PORT} (database: disabled)`)); });
