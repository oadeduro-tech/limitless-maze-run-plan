import { COLS, ROWS, canOccupy, createMaze, isWall, spawnShards } from "./maze";
import type { Cell, Direction, Hazard, Player, Snapshot, Vec } from "./types";
import type { Ability, AuthoritativeSnapshot } from "../network/protocol";
import type { MultiplayerTransport } from "../network/MultiplayerTransport";

const TILE = 32;
const PLAYER_RADIUS = 0.23;
const MAX_DT = 0.033;
const VECTOR: Record<Direction, Vec> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

export class GameEngine {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private grid: Cell[][] = createMaze();
  private player: Player = { x: 1.5, y: 1.5, direction: "right", speed: 6.6, energy: 2 };
  private renderPlayers = new Map<string, Player & { id: string; name: string; color: string; score: number; chain: number; connected: boolean }>();
  private shards = spawnShards(this.grid, this.player, 32);
  private hazards: Hazard[] = [];
  private score = 0;
  private phase: Snapshot["phase"] = "lobby";
  private status: Snapshot["status"] = "ready";
  private remainingMs = 0;
  private practiceMode = false;
  private explosionUntil = 0;
  private practiceElapsedMs = 0;
  private loopRunning = false;
  private monsterImage = new Image();
  private fireballFlashUntil = 0;
  private ultraFireballFlashUntil = 0;
  private fireballs = 0;
  private ultraFireballs = 0;
  private gemPickups = 0;
  private fireballUnlocked = false;
  private level = 1;
  private trophyUntil = 0;
  private blackGem: Vec | null = null;
  private blackGemSpawned = false;
  private speedBoostUntil = 0;
  private invincibleUntil = 0;
  private phaseUntil = 0;
  private shield = false;
  private plasmaShots = 0;
  private empAvailable = true;
  private energyCharge = 0;
  private monsterCloned = false;
  private events: string[] = [];
  private last = 0;
  private lastPublishAt = 0;
  private raf = 0;
  private sequence = 0;
  private heldDirections: Direction[] = [];
  private movementEnabled = true;
  private network?: MultiplayerTransport;
  private unsubscribe: Array<() => void> = [];
  private localPlayerId = "";
  private onSnapshot?: (snapshot: Snapshot) => void;

  attach(canvas: HTMLCanvasElement, onSnapshot: (snapshot: Snapshot) => void) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.onSnapshot = onSnapshot;
    this.monsterImage.src = "/manus-storage/void-slob-monster_eeaa1887.png";
    this.resize();
    window.addEventListener("resize", this.resize);
    this.publish();
    this.render();
  }

  setTransport(network: MultiplayerTransport) {
    this.network = network;
    this.unsubscribe.push(
      network.on("snapshot", (snapshot) => this.applyAuthoritativeSnapshot(snapshot)),
      network.on("status", (status) => {
        if (status === "closed" || status === "reconnecting") this.status = "disconnected";
        this.publish();
      }),
    );
  }

  detach() {
    window.removeEventListener("resize", this.resize);
    cancelAnimationFrame(this.raf);
    this.loopRunning = false;
    this.canvas = null;
    this.ctx = null;
  }

  destroy() {
    this.detach();
    this.unsubscribe.forEach((unsubscribe) => unsubscribe());
    this.unsubscribe = [];
  }

  start() {
    this.practiceMode = false;
    this.network?.startRound();
    this.startLoop();
  }

  startPractice() {
    this.resetLocalVisuals();
    this.practiceMode = true;
    this.localPlayerId = "local-practice";
    this.renderPlayers.clear();
    this.phase = "running";
    this.status = "running";
    this.startLoop();
    this.publish();
  }

  stop() {
    this.practiceMode = false;
    this.phase = "results";
    this.status = "won";
    this.publish();
    this.render();
  }

  reset() {
    this.practiceMode = false;
    this.phase = "lobby";
    this.status = "ready";
    this.renderPlayers.clear();
    this.resetLocalVisuals();
    this.network?.leaveRoom();
    this.publish();
    this.render();
  }

  getStatus() { return this.status; }

  setCharacter(character: NonNullable<Player["character"]>) {
    this.player.character = character;
  }

  setDirection(direction: Direction) {
    this.heldDirections = [...this.heldDirections.filter((held) => held !== direction), direction];
    this.movementEnabled = true;
    this.player.direction = direction;
    this.sequence += 1;
    this.network?.sendInput(this.sequence, direction);
  }

  releaseDirection(direction: Direction) {
    this.heldDirections = this.heldDirections.filter((held) => held !== direction);
    const next = this.heldDirections.length ? this.heldDirections[this.heldDirections.length - 1] : undefined;
    if (next) this.player.direction = next;
    else this.movementEnabled = false;
  }

  releaseAllDirections() {
    this.heldDirections = [];
    this.movementEnabled = false;
  }

  activateFireball() {
    if (this.fireballs <= 0 || this.phase !== "running") return;
    this.fireballs -= 1;
    this.sequence += 1;
    this.fireballFlashUntil = performance.now() + 260;
    if (!this.practiceMode) {
      this.network?.fireball(this.sequence);
      return;
    }
    const vector = VECTOR[this.player.direction];
    const target = this.hazards
      .filter((hazard) => hazard.active !== false)
      .map((hazard) => ({ hazard, dx: hazard.x - this.player.x, dy: hazard.y - this.player.y }))
      .filter(({ dx, dy }) => dx * vector.x + dy * vector.y > 0 && Math.abs(dx * vector.y - dy * vector.x) < 1.05)
      .sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy))[0];
    if (target) target.hazard.active = false;
    this.publish();
  }

  activateUltraFireball() {
    if (this.ultraFireballs <= 0 || this.phase !== "running") return;
    this.ultraFireballs -= 1;
    this.sequence += 1;
    this.ultraFireballFlashUntil = performance.now() + 520;
    if (!this.practiceMode) {
      this.network?.ultraFireball(this.sequence);
      this.publish();
      return;
    }
    this.hazards.forEach((hazard) => { if (hazard.kind !== "black-gem") hazard.active = false; });
    this.events = ["ULTRA FIREBALL — VOID WAVE CLEARED", ...this.events].slice(0, 3);
    this.publish();
  }

  activateAbility(ability: Ability) {
    if (this.phase !== "running") return;
    this.sequence += 1;
    if (!this.practiceMode) { this.network?.ability(ability, this.sequence); return; }
    const now = performance.now();
    if (ability === "speed") this.speedBoostUntil = now + 6500;
    if (ability === "phase") this.phaseUntil = now + 5000;
    if (ability === "shield" && this.energyCharge >= 100) { this.energyCharge = 0; this.shield = true; }
    if (ability === "plasma" && this.plasmaShots > 0) { this.plasmaShots -= 1; this.fireballFlashUntil = now + 420; this.disableNearestHazard(2.7); }
    if (ability === "emp" && this.empAvailable) { this.empAvailable = false; this.hazards.forEach((hazard) => { if (hazard.kind === "monster") hazard.active = false; }); this.events = ["EMP DISINTEGRATED THE VOID SLOB", ...this.events].slice(0, 3); }
    this.publish();
  }

  private disableNearestHazard(range: number) {
    const target = this.hazards.filter((hazard) => hazard.active !== false && hazard.kind !== "black-gem").sort((a, b) => Math.hypot(a.x - this.player.x, a.y - this.player.y) - Math.hypot(b.x - this.player.x, b.y - this.player.y))[0];
    if (target && Math.hypot(target.x - this.player.x, target.y - this.player.y) <= range) target.active = false;
  }

  private startLoop() {
    if (this.loopRunning) return;
    this.status = "running";
    this.loopRunning = true;
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.loop);
  }

  private applyAuthoritativeSnapshot(snapshot: AuthoritativeSnapshot) {
    this.localPlayerId = snapshot.localPlayerId;
    this.phase = snapshot.phase;
    this.remainingMs = snapshot.remainingMs;
    this.status = snapshot.phase === "running" ? "running" : snapshot.phase === "results" ? "won" : "ready";
    this.shards = snapshot.shards;
    this.hazards = snapshot.hazards;
    this.fireballs = snapshot.fireballs;
    this.gemPickups = snapshot.gemPickups;
    this.level = snapshot.level;
    this.trophyUntil = snapshot.trophyUntil;
    this.blackGem = snapshot.blackGem;
    this.blackGemSpawned = snapshot.blackGemSpawned;
    this.speedBoostUntil = snapshot.speedBoostUntil;
    this.invincibleUntil = snapshot.invincibleUntil;
    this.phaseUntil = snapshot.phaseUntil;
    this.shield = snapshot.shield;
    this.plasmaShots = snapshot.plasmaShots;
    this.empAvailable = snapshot.empAvailable;
    this.energyCharge = snapshot.energyCharge;
    this.ultraFireballs = snapshot.ultraFireballs;
    this.events = snapshot.events;
    const incoming = new Set(snapshot.players.map((p) => p.id));
    snapshot.players.forEach((remote) => {
      const current = this.renderPlayers.get(remote.id);
      const next = { ...remote, speed: 6.6 };
      if (current && remote.id !== this.localPlayerId) {
        current.x += (remote.x - current.x) * 0.28;
        current.y += (remote.y - current.y) * 0.28;
        current.direction = remote.direction;
        current.score = remote.score;
        current.chain = remote.chain;
        current.energy = remote.energy;
        current.connected = remote.connected;
        current.character = remote.character;
      } else {
        this.renderPlayers.set(remote.id, next);
      }
      if (remote.id === this.localPlayerId) {
        this.player.x += (remote.x - this.player.x) * 0.35;
        this.player.y += (remote.y - this.player.y) * 0.35;
        this.player.direction = remote.direction;
        this.player.character = remote.character;
        this.player.energy = remote.energy;
        this.score = remote.score;
      }
    });
    for (const id of this.renderPlayers.keys()) if (!incoming.has(id)) this.renderPlayers.delete(id);
    if (this.phase === "running") this.startLoop();
    this.publish();
  }

  private resetLocalVisuals() {
    this.heldDirections = [];
    this.movementEnabled = false;
    this.grid = createMaze();
    this.player = { x: 1.5, y: 1.5, direction: "right", speed: 6.6, energy: 2 };
    this.shards = spawnShards(this.grid, this.player, 32);
    this.hazards = [
      { x: 11.5, y: 9.5, vx: 0, vy: 0, radius: 0.25, kind: "orb", active: true },
      { x: 21.5, y: 3.5, vx: 0, vy: 0, radius: 0.25, kind: "orb", active: true },
      { x: 5.5, y: 15.5, vx: 0, vy: 0, radius: 0.25, kind: "orb", active: true },
      { x: 21.5, y: 16.5, vx: 0, vy: 0, radius: 0.45, kind: "monster", active: false },
    ];
    this.score = 0;
    this.remainingMs = 0;
    this.explosionUntil = 0;
    this.practiceElapsedMs = 0;
    this.fireballFlashUntil = 0;
    this.ultraFireballFlashUntil = 0;
    this.fireballs = 0;
    this.ultraFireballs = 1;
    this.gemPickups = 0;
    this.fireballUnlocked = false;
    this.level = 1;
    this.trophyUntil = 0;
    this.blackGem = null;
    this.blackGemSpawned = false;
    this.speedBoostUntil = 0;
    this.invincibleUntil = 0;
    this.phaseUntil = 0;
    this.shield = false;
    this.plasmaShots = 5;
    this.empAvailable = true;
    this.energyCharge = 0;
    this.monsterCloned = false;
    this.events = [];
  }

  private loop = (now: number) => {
    if (this.phase !== "running") {
      this.loopRunning = false;
      this.render();
      return;
    }
    const dt = Math.min((now - this.last) / 1000, MAX_DT);
    this.last = now;
    this.practiceElapsedMs += dt * 1000;
    if (this.practiceMode && !this.blackGemSpawned && this.practiceElapsedMs >= 10_000) {
      this.blackGem = { x: 19.5, y: 11.5 };
      this.blackGemSpawned = true;
      this.events = ["BLACK GEM DETECTED — FIND IT", ...this.events].slice(0, 3);
    }
    if (this.practiceMode && !this.fireballUnlocked && this.practiceElapsedMs >= 15_000) {
      this.fireballUnlocked = true;
      this.fireballs = 1;
    }
    if (this.practiceMode && !this.monsterCloned && this.practiceElapsedMs >= 20_000) {
      const monster = this.hazards.find((hazard) => hazard.kind === "monster");
      if (monster) {
        this.hazards.push({ ...monster, x: 5.5, y: 16.5, active: true });
        this.monsterCloned = true;
        this.events = ["VOID SLOB MULTIPLIED ×2", ...this.events].slice(0, 3);
      }
    }
    this.predictLocalMovement(dt);
    if (this.practiceMode) this.updatePracticeHazards(dt);
    this.render();
    if (now - this.lastPublishAt >= 50) {
      this.lastPublishAt = now;
      this.publish();
    }
    this.raf = requestAnimationFrame(this.loop);
  };

  private predictLocalMovement(dt: number) {
    const direction: Direction | null = this.practiceMode
      ? (this.heldDirections.length ? this.heldDirections[this.heldDirections.length - 1] : this.movementEnabled ? this.player.direction : null)
      : this.player.direction;
    if (!direction) return;
    const velocity = VECTOR[direction];
    const boost = this.speedBoostUntil > performance.now() ? 2.45 : 1;
    const dx = velocity.x * this.player.speed * boost * dt;
    const dy = velocity.y * this.player.speed * boost * dt;
    const nx = this.player.x + dx;
    if (this.phaseUntil > performance.now() || canOccupy(this.grid, nx, this.player.y, PLAYER_RADIUS)) this.player.x = nx;
    const ny = this.player.y + dy;
    if (this.phaseUntil > performance.now() || canOccupy(this.grid, this.player.x, ny, PLAYER_RADIUS)) this.player.y = ny;
  }

  private updatePracticeHazards(dt: number) {
    for (const hazard of this.hazards) {
      if (hazard.kind === "monster" && !hazard.active && this.practiceElapsedMs >= 10_000) hazard.active = true;
      if (!hazard.active) continue;
      const dx = this.player.x - hazard.x;
      const dy = this.player.y - hazard.y;
      const distance = Math.hypot(dx, dy) || 1;
      const monsterActive = this.practiceElapsedMs >= 10_000;
      const chaseSpeed = hazard.kind === "monster" ? 3.15 + this.level * .28 : monsterActive ? 2.15 + this.level * .16 : 1.45 + this.level * .14;
      const nx = hazard.x + (dx / distance) * chaseSpeed * dt;
      const ny = hazard.y + (dy / distance) * chaseSpeed * dt;
      if (canOccupy(this.grid, nx, hazard.y, hazard.radius)) hazard.x = nx;
      if (canOccupy(this.grid, hazard.x, ny, hazard.radius)) hazard.y = ny;
      if (Math.hypot(hazard.x - this.player.x, hazard.y - this.player.y) < .52 && this.explosionUntil <= performance.now() && this.invincibleUntil <= performance.now() && this.phaseUntil <= performance.now()) {
        if (this.shield) { this.shield = false; this.explosionUntil = performance.now() + 240; continue; }
        this.player.energy = Math.max(0, this.player.energy - 1);
        this.score = Math.max(0, this.score - 150);
        this.explosionUntil = performance.now() + 850;
        this.events = [`YOU LOST A LIFE — ${this.player.energy} CHANCES LEFT`, ...this.events].slice(0, 3);
        if (this.player.energy <= 0) { this.status = "won"; this.phase = "results"; }
      }
    }
    const before = this.shards.length;
    this.shards = this.shards.filter((shard) => Math.hypot(shard.x - this.player.x, shard.y - this.player.y) > .48);
    const collected = before - this.shards.length;
    this.score += collected * 100;
    this.energyCharge = Math.min(100, this.energyCharge + collected * 8);
    if (this.practiceElapsedMs >= 15_000) this.gemPickups += collected;
    if (this.blackGem && Math.hypot(this.blackGem.x - this.player.x, this.blackGem.y - this.player.y) < .6) {
      this.blackGem = null;
      this.invincibleUntil = performance.now() + 10_000;
      this.events = ["BLACK GEM EATEN — INVINCIBLE 10s", ...this.events].slice(0, 3);
    }
    if (this.shards.length === 0 && this.phase === "running") this.advanceLevel();
  }

  private advanceLevel() {
    if (this.level >= 5) {
      this.status = "won";
      this.phase = "results";
      this.trophyUntil = performance.now() + 2000;
      return;
    }
    this.level += 1;
    this.grid = createMaze();
    this.player.x = 1.5;
    this.player.y = 1.5;
    this.shards = spawnShards(this.grid, this.player, 32 + this.level * 4);
    const speed = 1 + this.level * .16;
    const hazards: Hazard[] = [
      { x: 11.5, y: 9.5, vx: 0, vy: 0, radius: 0.25, kind: "orb" as const, active: true },
      { x: 21.5, y: 3.5, vx: 0, vy: 0, radius: 0.25, kind: "orb" as const, active: true },
      { x: 5.5, y: 15.5, vx: 0, vy: 0, radius: 0.25, kind: "orb" as const, active: true },
      ...(this.level >= 2 ? [{ x: 17.5, y: 7.5, vx: 0, vy: 0, radius: 0.27, kind: "orb" as const, active: true }] : []),
      { x: 21.5, y: 16.5, vx: 0, vy: 0, radius: 0.45, kind: "monster" as const, active: this.level >= 2 },
    ].map((hazard) => ({ ...hazard, vx: hazard.vx * speed, vy: hazard.vy * speed }));
    this.hazards = hazards;
    this.practiceElapsedMs = 0;
    this.monsterCloned = false;
    this.blackGem = null;
    this.blackGemSpawned = false;
    this.fireballs = 3;
    this.ultraFireballs = 1;
    this.fireballUnlocked = true;
    this.plasmaShots = 5;
    this.empAvailable = true;
    this.energyCharge = 0;
    this.trophyUntil = performance.now() + 2000;
  }

  private resize = () => {
    if (!this.canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = this.canvas.clientWidth || COLS * TILE;
    const height = this.canvas.clientHeight || ROWS * TILE;
    this.canvas.width = Math.floor(width * dpr);
    this.canvas.height = Math.floor(height * dpr);
    this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  };

  private render() {
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    ctx.clearRect(0, 0, width, height);
    const scale = Math.min(width / COLS, height / ROWS);
    const ox = (width - COLS * scale) / 2;
    const oy = (height - ROWS * scale) / 2;
    const space = ctx.createRadialGradient(width * .52, height * .42, 0, width * .52, height * .42, Math.max(width, height) * .8);
    space.addColorStop(0, "#101542");
    space.addColorStop(.42, "#090d2a");
    space.addColorStop(1, "#02030d");
    ctx.fillStyle = space;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    for (let i = 0; i < 90; i++) {
      const sx = (i * 83.17) % width;
      const sy = (i * 47.63) % height;
      const radius = i % 11 === 0 ? 1.35 : .55;
      ctx.fillStyle = i % 7 === 0 ? "rgba(255,128,238,.75)" : "rgba(129,218,255,.7)";
      ctx.globalAlpha = .35 + (i % 5) * .1;
      ctx.beginPath();
      ctx.arc(sx, sy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    const nebula = ctx.createRadialGradient(width * .2, height * .25, 0, width * .2, height * .25, width * .45);
    nebula.addColorStop(0, "rgba(111,75,255,.18)");
    nebula.addColorStop(1, "rgba(111,75,255,0)");
    ctx.fillStyle = nebula;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
      const px = ox + x * scale;
      const py = oy + y * scale;
      if (this.grid[y][x] === 1) {
        ctx.fillStyle = "#121929";
        ctx.fillRect(px + 1, py + 1, scale - 2, scale - 2);
        ctx.strokeStyle = "#2c3c5b";
        ctx.strokeRect(px + 1.5, py + 1.5, scale - 3, scale - 3);
      } else if (this.grid[y][x] === 2) {
        ctx.fillStyle = "#171b29";
        ctx.fillRect(px, py, scale, scale);
        ctx.fillStyle = "#e9ff4f";
        ctx.fillRect(px + scale * .22, py + scale * .22, scale * .56, scale * .56);
      }
    }

    for (const s of this.shards) {
      const x = ox + s.x * scale;
      const y = oy + s.y * scale;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "#57e7ff";
      ctx.shadowColor = "#57e7ff";
      ctx.shadowBlur = scale * .5;
      ctx.fillRect(-scale * .12, -scale * .12, scale * .24, scale * .24);
      ctx.restore();
    }

    if (this.blackGem) {
      const x = ox + this.blackGem.x * scale;
      const y = oy + this.blackGem.y * scale;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "#090909";
      ctx.shadowColor = "#c66cff";
      ctx.shadowBlur = scale * .8;
      ctx.fillRect(-scale * .19, -scale * .19, scale * .38, scale * .38);
      ctx.restore();
    }

    for (const h of this.hazards) {
      if (h.active === false) continue;
      const x = ox + h.x * scale;
      const y = oy + h.y * scale;
      if (h.kind === "monster" && this.monsterImage.complete && this.monsterImage.naturalWidth > 0) {
        ctx.save();
        ctx.shadowColor = "#a66cff";
        ctx.shadowBlur = scale * .8;
        ctx.drawImage(this.monsterImage, x - scale * .68, y - scale * .68, scale * 1.36, scale * 1.36);
        ctx.restore();
        continue;
      }
      ctx.beginPath();
      ctx.arc(x, y, scale * h.radius, 0, Math.PI * 2);
      ctx.fillStyle = "#ff4d5a";
      ctx.shadowColor = "#ff4d5a";
      ctx.shadowBlur = scale * .45;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    const players = Array.from(this.renderPlayers.values());
    if (this.localPlayerId && !this.renderPlayers.has(this.localPlayerId)) {
      players.push({ ...this.player, id: this.localPlayerId, name: "YOU", color: "#e9ff4f", score: this.score, chain: 0, connected: true });
    }
    players.forEach((player) => {
      const source = player.id === this.localPlayerId ? this.player : player;
      const px = ox + source.x * scale;
      const py = oy + source.y * scale;
      const color = player.color || (player.id === this.localPlayerId ? "#e9ff4f" : "#57e7ff");
      const alien = player.character || "comet";
      ctx.save();
      ctx.translate(px, py);
      const alienColors: Record<string, [string, string]> = { comet: ["#ffca62", "#fff1b0"], night: ["#9f84ff", "#e8dcff"], nova: ["#ff8fd8", "#ffe0f3"], warden: ["#5ee7ff", "#d8fbff"] };
      const [body, eye] = alienColors[alien] || alienColors.comet;
      ctx.fillStyle = body;
      ctx.shadowColor = body;
      ctx.shadowColor = color;
      ctx.shadowBlur = scale * .6;
      ctx.beginPath();
      ctx.ellipse(0, scale * .04, scale * .25, scale * .3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = body;
      ctx.beginPath(); ctx.moveTo(-scale * .18, -scale * .17); ctx.lineTo(-scale * .34, -scale * .32); ctx.lineTo(-scale * .14, -scale * .28); ctx.fill();
      ctx.beginPath(); ctx.moveTo(scale * .18, -scale * .17); ctx.lineTo(scale * .34, -scale * .32); ctx.lineTo(scale * .14, -scale * .28); ctx.fill();
      ctx.fillStyle = eye;
      ctx.shadowColor = eye;
      ctx.shadowBlur = scale * .22;
      ctx.beginPath(); ctx.ellipse(-scale * .1, -scale * .02, scale * .055, scale * .095, -.18, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(scale * .1, -scale * .02, scale * .055, scale * .095, .18, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = eye; ctx.lineWidth = Math.max(1, scale * .035); ctx.beginPath(); ctx.moveTo(0, -scale * .26); ctx.lineTo(0, -scale * .4); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -scale * .42, scale * .04, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.fillStyle = player.id === this.localPlayerId ? "#e9ff4f" : "#a8b2c8";
      ctx.font = `${Math.max(9, scale * .25)}px Inter, sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(player.id === this.localPlayerId ? "YOU" : player.name, px, py - scale * .44);
    });
    if (this.fireballFlashUntil > performance.now()) {
      const vector = VECTOR[this.player.direction];
      const px = ox + this.player.x * scale;
      const py = oy + this.player.y * scale;
      ctx.save();
      ctx.strokeStyle = "#ffb347";
      ctx.shadowColor = "#ff5f3d";
      ctx.shadowBlur = scale * .9;
      ctx.lineWidth = Math.max(3, scale * .16);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + vector.x * scale * 4.4, py + vector.y * scale * 4.4);
      ctx.stroke();
      ctx.restore();
    }
    if (this.ultraFireballFlashUntil > performance.now()) {
      const vector = VECTOR[this.player.direction];
      const px = ox + this.player.x * scale;
      const py = oy + this.player.y * scale;
      const pulse = 1 - Math.max(0, this.ultraFireballFlashUntil - performance.now()) / 520;
      ctx.save();
      ctx.strokeStyle = "#fff09a";
      ctx.shadowColor = "#ff5a36";
      ctx.shadowBlur = scale * 1.8;
      ctx.lineWidth = Math.max(8, scale * (.34 - pulse * .08));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + vector.x * scale * 7, py + vector.y * scale * 7);
      ctx.stroke();
      ctx.fillStyle = "#ff6a3d";
      ctx.beginPath();
      ctx.arc(px + vector.x * scale * 7, py + vector.y * scale * 7, scale * (1.05 - pulse * .35), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (this.explosionUntil > performance.now()) {
      const px = ox + this.player.x * scale;
      const py = oy + this.player.y * scale;
      const progress = 1 - Math.max(0, this.explosionUntil - performance.now()) / 850;
      ctx.beginPath();
      ctx.arc(px, py, scale * (.25 + progress * .75), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,77,90,${1 - progress})`;
      ctx.lineWidth = Math.max(2, scale * .08);
      ctx.stroke();
    }
  }

  private publish() {
    const current = this.renderPlayers.get(this.localPlayerId);
    this.onSnapshot?.({
      status: this.status,
      phase: this.phase,
      score: current?.score ?? this.score,
      energy: this.player.energy,
      fireballs: this.fireballs,
      gemPickups: this.gemPickups,
      level: this.level,
      trophyUntil: this.trophyUntil,
      player: { x: this.player.x, y: this.player.y },
      players: Array.from(this.renderPlayers.values()),
      hazards: this.hazards.map((h) => ({ ...h })),
      remainingShards: this.shards.length,
      remainingMs: this.remainingMs,
      blackGem: this.blackGem,
      blackGemSpawned: this.blackGemSpawned,
      speedBoostUntil: this.speedBoostUntil,
      invincibleUntil: this.invincibleUntil,
      phaseUntil: this.phaseUntil,
      shield: this.shield,
      plasmaShots: this.plasmaShots,
      empAvailable: this.empAvailable,
      energyCharge: this.energyCharge,
      ultraFireballs: this.ultraFireballs,
      events: this.events,
    });
  }
}
