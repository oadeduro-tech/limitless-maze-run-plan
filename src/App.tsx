import { useEffect, useMemo, useRef, useState } from "react";
import { GameEngine } from "./game/GameEngine";
import type { Direction, Snapshot } from "./game/types";
import { MobileControls } from "./components/MobileControls";
import { MultiplayerTransport, type TransportStatus } from "./network/MultiplayerTransport";
import type { Ability, CharacterId, ResultsState, RoomState } from "./network/protocol";

const PLAYER_NAME_KEY = "limitless-player-name";
type Account = { id: string; username: string; displayName: string };
type LeaderboardRow = { rank: number; username: string; displayName: string; bestScore: number; rounds: number; wins: number };
const CHARACTERS: Array<{ id: CharacterId; name: string; title: string; color: string }> = [
  { id: "comet", name: "ORBI", title: "sun-dusted scout", color: "#ffca62" },
  { id: "night", name: "NYXEL", title: "moon-shadow alien", color: "#b99cff" },
  { id: "nova", name: "LUMI", title: "pink nebula friend", color: "#ff8fd8" },
  { id: "warden", name: "KRAAL", title: "blue star guardian", color: "#73e9ff" },
];

export default function App() {
  const engine = useMemo(() => new GameEngine(), []);
  const transport = useMemo(() => new MultiplayerTransport(), []);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [results, setResults] = useState<ResultsState | null>(null);
  const [connection, setConnection] = useState<TransportStatus>("idle");
  const [error, setError] = useState("");
  const [roomInput, setRoomInput] = useState("");
  const [name, setName] = useState(() => localStorage.getItem(PLAYER_NAME_KEY) || "YOU / RUNNER");
  const [account, setAccount] = useState<Account | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardRow[]>([]);
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authDisplayName, setAuthDisplayName] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [practice, setPractice] = useState(false);
  const [character, setCharacter] = useState<CharacterId>("comet");
  const previousStatus = useRef<Snapshot["status"]>("ready");
  const previousGems = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    localStorage.setItem(PLAYER_NAME_KEY, name);
  }, [name]);

  useEffect(() => {
    engine.setCharacter(character);
  }, [engine, character]);

  useEffect(() => {
    const lostFinalLife = snapshot?.status === "won" && snapshot.energy === 0 && previousStatus.current === "running";
    if (lostFinalLife) {
      const defeatSound = new Audio("/defeat-kaboom.mp3");
      defeatSound.volume = 0.8;
      void defeatSound.play().catch(() => undefined);
    }
    if (snapshot && snapshot.gemPickups > previousGems.current) {
      const gemSound = new Audio("/gem-gothic-pickup.mp3");
      gemSound.volume = 0.62;
      void gemSound.play().catch(() => undefined);
    }
    if (snapshot) previousStatus.current = snapshot.status;
    if (snapshot) previousGems.current = snapshot.gemPickups;
  }, [snapshot]);

  useEffect(() => {
    void fetch("/api/me").then((response) => response.json()).then((data) => { setAccount(data.account || null); }).catch(() => undefined);
    void fetch("/api/leaderboard").then((response) => response.json()).then((data) => { setLeaderboard(data.rankings || []); }).catch(() => undefined);
  }, []);

  useEffect(() => {
    transport.connect();
    engine.setTransport(transport);
    const offRoom = transport.on("room", setRoom);
    const offResults = transport.on("results", setResults);
    const offStatus = transport.on("status", setConnection);
    const offError = transport.on("error", setError);
    return () => {
      offRoom(); offResults(); offStatus(); offError();
      engine.destroy();
      transport.close();
    };
  }, [engine, transport]);

  useEffect(() => {
    const canvas = document.querySelector<HTMLCanvasElement>("#game-canvas");
    if (!canvas) return;
    engine.attach(canvas, setSnapshot);
    return () => engine.detach();
  }, [engine]);

  useEffect(() => {
    const directions: Record<string, Direction> = {
      ArrowUp: "up", w: "up", W: "up",
      ArrowDown: "down", s: "down", S: "down",
      ArrowLeft: "left", a: "left", A: "left",
      ArrowRight: "right", d: "right", D: "right",
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = directions[event.key];
      if (direction && (practice || room)) {
        event.preventDefault();
        if (!event.repeat) engine.setDirection(direction);
      }
      if ((event.key === "f" || event.key === "F") && (practice || room)) {
        event.preventDefault();
        engine.activateFireball();
      }
      if (event.key === "6" && (practice || room)) {
        event.preventDefault();
        engine.activateUltraFireball();
      }
      const abilities: Record<string, Ability> = { "1": "speed", "2": "plasma", "3": "shield", "4": "phase", "5": "emp" };
      if (abilities[event.key] && (practice || room)) {
        event.preventDefault();
        engine.activateAbility(abilities[event.key]);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const direction = directions[event.key];
      if (direction && (practice || room)) {
        event.preventDefault();
        engine.releaseDirection(direction);
      }
    };
    const onBlur = () => engine.releaseAllDirections();
    window.addEventListener("keydown", onKeyDown, { passive: false });
    window.addEventListener("keyup", onKeyUp, { passive: false });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [engine, practice, room]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === " " && practice && snapshot?.status !== "running") {
        event.preventDefault();
        startPractice();
      }
    };
    window.addEventListener("keydown", onKeyDown, { passive: false });
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [practice, snapshot?.status]);

  const createRoom = () => { setPractice(false); setError(""); setResults(null); transport.createRoom(name, character); };
  const joinRoom = () => { if (roomInput.trim().length !== 5) { setError("Enter a five-character room code."); return; } setPractice(false); setError(""); setResults(null); transport.joinRoom(roomInput.trim(), name, character); };
  const startPractice = () => { setPractice(true); setError(""); setResults(null); engine.startPractice(); };
  const startRound = () => { setError(""); engine.start(); };
  const leaveRoom = () => { setRoom(null); setPractice(false); setResults(null); engine.reset(); };
  const startBoardSwipe = (event: React.PointerEvent<HTMLCanvasElement>) => { touchStart.current = { x: event.clientX, y: event.clientY }; };
  const finishBoardSwipe = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start || phase !== "running") return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.15) engine.setDirection(dx > 0 ? "right" : "left");
  };
  const submitAuth = async () => {
    setAuthBusy(true); setAuthError("");
    try {
      const response = await fetch(`/api/auth/${authMode === "signup" ? "signup" : "login"}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: authUsername, password: authPassword, displayName: authDisplayName || authUsername }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Authentication failed.");
      setAccount(data.account); setName(data.account.displayName); setAuthPassword("");
      const rankings = await fetch("/api/leaderboard").then((result) => result.json());
      setLeaderboard(rankings.rankings || []);
    } catch (authFailure) { setAuthError(authFailure instanceof Error ? authFailure.message : "Authentication failed."); }
    finally { setAuthBusy(false); }
  };
  const logout = async () => { await fetch("/api/auth/logout", { method: "POST" }); setAccount(null); };
  const phase = snapshot?.phase ?? room?.phase ?? "lobby";
  const localPlayer = snapshot?.players.find((p) => p.id === room?.players.find((candidate) => candidate.name === name)?.id) ?? snapshot?.players.find((p) => p.name === name);
  const ranked = [...(snapshot?.players || room?.players || [])].sort((a, b) => b.score - a.score);
  const remaining = snapshot ? Math.ceil(snapshot.remainingMs / 1000) : 90;
  const monsterActive = snapshot?.hazards.some((hazard) => hazard.kind === "monster" && hazard.active) ?? false;
  const trophyVisible = snapshot ? snapshot.trophyUntil > Date.now() || snapshot.trophyUntil > performance.now() : false;
  const defeated = !!snapshot && snapshot.energy === 0 && (practice || phase === "running");

  return (
    <main className="app">
      <header className="topbar">
        <div>
          <div className="eyebrow">LIMITLESS COSMIC CIRCUIT / REAL-TIME PROTOCOL</div>
          <h1>MAZE RUN</h1>
          <p className="subtitle">Run the galaxy lanes · dodge hunters · survive the void</p>
        </div>
        <div className="stats">
          <div><span>ROOM</span><strong>{room?.code ?? "—"}</strong></div>
          <div><span>TIME</span><strong>{practice ? "PRACTICE" : phase === "running" ? `${remaining}s` : "—"}</strong></div>
          <div><span>LIVES</span><strong>{snapshot?.energy ?? "—"}</strong></div>
          <div><span>FIREBALLS</span><strong>{snapshot?.fireballs ?? "—"}</strong></div>
          <div><span>LEVEL</span><strong>{snapshot?.level ?? 1} / 5</strong></div>
          <div><span>CONNECTION</span><strong className={connection === "connected" ? "good" : "warn"}>{connection.toUpperCase()}</strong></div>
        </div>
      </header>

      <section className="game-shell">
        <div className="canvas-wrap">
          <canvas id="game-canvas" aria-label="Limitless Maze Run game board" onPointerDown={startBoardSwipe} onPointerUp={finishBoardSwipe} onPointerCancel={() => { touchStart.current = null; }} />
          {!room && !practice && (
            <div className="overlay">
              <div className="panel">
                <div className="badge">PRIVATE ROOM NETWORK</div>
                <h2>ENTER THE CIRCUIT</h2>
                <p>Create a fresh room code for up to three runners, or play solo. No account required.</p>
                <div className="form-stack">
                  <div className="character-select"><div className="select-label">CHOOSE YOUR MYSTICAL ALIEN</div><div className="character-grid">{CHARACTERS.map((hero) => <button key={hero.id} className={`character-card ${character === hero.id ? "selected" : ""}`} onClick={() => setCharacter(hero.id)}><span className="character-orb" style={{ color: hero.color }} /><strong>{hero.name}</strong><small>{hero.title}</small></button>)}</div></div>
                  <input value={name} maxLength={18} onChange={(event) => setName(event.target.value)} placeholder="RUNNER NAME" aria-label="Runner name" />
                  <button onClick={createRoom}>CREATE PRIVATE ROOM</button>
                  <div className="join-form"><input value={roomInput} maxLength={5} onChange={(event) => setRoomInput(event.target.value.toUpperCase())} placeholder="ROOM CODE" aria-label="Room code" /><button className="compact" onClick={joinRoom}>JOIN</button></div>
                  <button className="practice-button" onClick={startPractice}>PLAY LOCAL PRACTICE</button>
                </div>
                {error && <div className="error-text">{error}</div>}
              </div>
            </div>
          )}
          {room && phase !== "running" && phase !== "results" && (
            <div className="overlay">
              <div className="panel room-panel">
                <div className="badge">ROOM {room.code}</div>
                <h2>{phase === "countdown" ? "ROUND INITIALIZING" : "LOBBY READY"}</h2>
                {phase === "countdown" ? <p>The server is synchronizing all runners. Get ready.</p> : <p>Fresh join code: <b>{room.code}</b>. Share it with one or two helpers, or launch solo.</p>}
                <div className="join-code-row"><span>FRESH JOIN CODE</span><button className="code-copy" onClick={() => void navigator.clipboard?.writeText(room.code)}>{room.code} · COPY</button></div>
                <div className="roster">{room.players.map((player) => <div className="roster-row" key={player.id}><i style={{ background: player.color }} /> <span>{player.name}<small className="roster-character">{player.character}</small></span><small>{player.id === room.ownerId ? "HOST" : player.connected ? "READY" : "OFFLINE"}</small></div>)}</div>
                {phase === "lobby" && <button disabled={room.ownerId !== room.players.find((player) => player.name === name)?.id} onClick={startRound}>{room.players.length === 1 ? "START SOLO RUN" : "START MULTIPLAYER ROUND"}</button>}
                <div className="helper">{room.players.length === 1 ? "Solo is ready. Share the fresh code if you want up to two helpers." : `${room.players.length}/3 runners connected. More helpers can join before launch.`}</div>
                {error && <div className="error-text">{error}</div>}
              </div>
            </div>
          )}
          {practice && <div className="practice-ribbon"><span>LOCAL PRACTICE</span><button onClick={leaveRoom}>EXIT PRACTICE</button></div>}
          {monsterActive && <div className="monster-alert">VOID SLOB RELEASED — RUN</div>}
          {snapshot?.events?.length ? <div className="event-feed-overlay">{snapshot.events.slice(0, 3).map((event, index) => <div key={`${event}-overlay-${index}`}>{event}</div>)}</div> : null}
          {trophyVisible && <div className="level-trophy"><div className="trophy-icon">★</div><strong>{snapshot?.level === 5 ? "CIRCUIT CLEARED" : `LEVEL ${snapshot?.level} CLEARED`}</strong><small>+ 3 FIREBALLS</small></div>}
          {defeated && <div className="overlay"><div className="panel"><div className="badge">CONTACT DETECTED</div><h2>YOU WERE DESTROYED</h2><p>Two lives are gone. Your runner is eliminated, but the remaining runners can finish the round.</p>{practice && <button onClick={startPractice}>RESTART LEVEL</button>}<button className="secondary" onClick={leaveRoom}>BACK TO LOBBY</button></div></div>}
          {phase === "results" && results && (
            <div className="overlay"><div className="panel room-panel"><div className="badge">ROUND COMPLETE</div><h2>♛ {results.rankings[0]?.name} — GALACTIC CHAMPION</h2><div className="results-list">{results.rankings.map((player) => <div className="result-row" key={player.id}><span>#{player.rank}</span><span><i style={{ background: player.color }} />{player.name}</span><b>{player.score}</b></div>)}</div><button onClick={() => { setResults(null); transport.rematch(); }}>RUN IT BACK</button><button className="secondary" onClick={leaveRoom}>LEAVE ROOM</button></div></div>
          )}
        </div>

        <aside className="side-panel">
          <div className="account-card">
            <div className="panel-heading"><h3>PLAYER IDENTITY</h3><span className="sync">{account ? "PERSISTENT" : "GUEST"}</span></div>
            {account ? <div className="account-identity"><div><b>{account.displayName}</b><small>@{account.username}</small></div><button className="text-button" onClick={logout}>SIGN OUT</button></div> : <div className="auth-form"><div className="auth-tabs"><button className={authMode === "login" ? "active" : ""} onClick={() => setAuthMode("login")}>SIGN IN</button><button className={authMode === "signup" ? "active" : ""} onClick={() => setAuthMode("signup")}>CREATE ACCOUNT</button></div><input value={authUsername} onChange={(event) => setAuthUsername(event.target.value.toLowerCase())} placeholder="USERNAME" autoComplete="username" /><input value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} placeholder="PASSWORD" type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"} />{authMode === "signup" && <input value={authDisplayName} onChange={(event) => setAuthDisplayName(event.target.value)} placeholder="DISPLAY NAME" /> }<button onClick={submitAuth} disabled={authBusy}>{authBusy ? "CONNECTING…" : authMode === "login" ? "SIGN IN" : "CREATE ACCOUNT"}</button>{authError && <div className="error-text">{authError}</div>}</div>}
          </div>
          <div className="side-section leaderboard-panel"><div className="panel-heading"><h3>ALL-TIME LEADERBOARD</h3><span className="sync">TOP 25</span></div>{leaderboard.length ? <div className="leaderboard-list">{leaderboard.slice(0, 8).map((entry) => <div className="leaderboard-row" key={entry.username}><span>#{String(entry.rank).padStart(2, "0")}</span><strong>{entry.displayName}</strong><b>{entry.bestScore}</b></div>)}</div> : <div className="empty">Finish an authenticated round to enter the rankings.</div>}</div>
          <div className="panel-heading"><h3>LIVE SCOREBOARD</h3><span className="sync">● {connection === "connected" ? "SYNCED" : connection.toUpperCase()}</span></div>
          <div className="score-list">{ranked.length ? ranked.map((player, index) => <div className={`score-row ${player.name === name ? "me" : ""}`} key={player.id}><span className="rank">P{index + 1}</span><span className="runner"><i style={{ background: player.color }} />{player.name}</span><strong>{String(player.score).padStart(5, "0")}</strong></div>) : <div className="empty">Create or join a room to see synchronized scores.</div>}</div>
          <div className="side-section"><h3>ROOM SYSTEM</h3><p>Each session gets a fresh join code. One server-authoritative simulation keeps positions, energy, hazards, and scores consistent for 1–3 runners.</p><div className="room-meta"><span>ROOM <b>{room?.code ?? "—"}</b></span><span>PLAYERS <b>{room?.players.length ?? 0}/3</b></span></div></div>
          <div className="side-section"><h3>CONTROLS</h3><p>Move with <b>WASD</b> or arrow keys. On phones, swipe left/right on the board or use the directional pad.</p><div className="legend"><span><i className="dot player" /> You</span><span><i className="dot shard" /> Energy</span><span><i className="dot hazard" /> Hazard</span></div></div>
          <div className="powerup-card"><div><b>ARSENAL ONLINE</b><small>F fireball · 1–5 tactical systems · 6 ultra</small></div><button disabled={!snapshot?.fireballs} onClick={() => engine.activateFireball()}>FIRE ×{snapshot?.fireballs ?? 0}</button></div>
          <div className="ability-grid">
            <button onClick={() => engine.activateAbility("speed")} disabled={!snapshot}>1 SPEED</button>
            <button onClick={() => engine.activateAbility("plasma")} disabled={!snapshot?.plasmaShots}>2 PLASMA ×{snapshot?.plasmaShots ?? 0}</button>
            <button onClick={() => engine.activateAbility("shield")} disabled={!snapshot || snapshot.energyCharge < 100}>3 SHIELD {snapshot?.shield ? "ON" : `${snapshot?.energyCharge ?? 0}%`}</button>
            <button onClick={() => engine.activateAbility("phase")} disabled={!snapshot}>4 PHASE</button>
            <button onClick={() => engine.activateAbility("emp")} disabled={!snapshot?.empAvailable}>5 EMP</button>
            <button className="ultra-button" onClick={() => engine.activateUltraFireball()} disabled={!snapshot?.ultraFireballs}>6 ULTRA ×{snapshot?.ultraFireballs ?? 0}</button>
          </div>
          {snapshot?.events?.length ? <div className="event-feed">{snapshot.events.map((event, index) => <div key={`${event}-${index}`}>{event}</div>)}</div> : null}
          {room && <button className="secondary" onClick={leaveRoom}>LEAVE ROOM</button>}
          {error && <div className="error-text">{error}</div>}
        </aside>
      </section>

      <div className="bottom-bar"><span className="server-pulse" /> FIXED SERVER TICK / 20HZ <span>·</span> RECONNECT GRACE 60S <span>·</span> 1–3 RUNNERS</div>
      <MobileControls disabled={phase !== "running"} onDirection={(direction: Direction) => engine.setDirection(direction)} onSwipe={(direction) => engine.setDirection(direction)} />
    </main>
  );
}
