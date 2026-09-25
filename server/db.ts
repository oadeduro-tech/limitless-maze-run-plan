import mysql, { type Pool, type PoolConnection, type RowDataPacket } from "mysql2/promise";
import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(nodeScrypt);

export type Account = { id: string; username: string; displayName: string };
export type LeaderboardRow = { rank: number; username: string; displayName: string; bestScore: number; rounds: number; wins: number };
let pool: Pool | null = null;
let dbReady = false;

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  pool ||= mysql.createPool({ uri: process.env.DATABASE_URL, connectionLimit: 8, connectTimeout: 3000, enableKeepAlive: true, multipleStatements: true });
  return pool;
}

export async function initializeDatabase() {
  const database = getPool();
  if (!database) return false;
  await database.query(`
    CREATE TABLE IF NOT EXISTS limitless_accounts (
      id VARCHAR(36) PRIMARY KEY,
      username VARCHAR(20) NOT NULL UNIQUE,
      display_name VARCHAR(24) NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT username_format CHECK (username REGEXP '^[a-z0-9_]{3,20}$')
    ) ENGINE=InnoDB;
    CREATE TABLE IF NOT EXISTS limitless_sessions (
      token_hash CHAR(64) PRIMARY KEY,
      account_id VARCHAR(36) NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX sessions_expiry_idx (expires_at),
      CONSTRAINT sessions_account_fk FOREIGN KEY (account_id) REFERENCES limitless_accounts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB;
    CREATE TABLE IF NOT EXISTS limitless_rounds (
      id VARCHAR(36) PRIMARY KEY,
      room_code VARCHAR(8) NOT NULL,
      started_at TIMESTAMP NOT NULL,
      ended_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB;
    CREATE TABLE IF NOT EXISTS limitless_round_scores (
      round_id VARCHAR(36) NOT NULL,
      account_id VARCHAR(36) NOT NULL,
      score INT NOT NULL,
      placement INT NOT NULL,
      won BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (round_id, account_id),
      INDEX scores_score_idx (score),
      CONSTRAINT scores_round_fk FOREIGN KEY (round_id) REFERENCES limitless_rounds(id) ON DELETE CASCADE,
      CONSTRAINT scores_account_fk FOREIGN KEY (account_id) REFERENCES limitless_accounts(id) ON DELETE CASCADE
    ) ENGINE=InnoDB;
  `);
  dbReady = true;
  return true;
}

export function databaseEnabled() { return Boolean(getPool()) && dbReady; }
async function digest(value: string) { return (await scrypt(value, process.env.SESSION_PEPPER || "limitless-session-pepper", 32) as Buffer).toString("hex"); }
function normalizeUsername(value: string) { return value.trim().toLowerCase(); }
function id() { return randomBytes(16).toString("hex"); }

export async function hashPassword(password: string) { const salt = randomBytes(16).toString("hex"); const derived = await scrypt(password, salt, 64) as Buffer; return `${salt}:${derived.toString("hex")}`; }
export async function verifyPassword(password: string, stored: string) { const [salt, expectedHex] = stored.split(":"); if (!salt || !expectedHex) return false; const actual = await scrypt(password, salt, 64) as Buffer; const expected = Buffer.from(expectedHex, "hex"); return expected.length === actual.length && timingSafeEqual(expected, actual); }

async function withConnection<T>(callback: (connection: PoolConnection) => Promise<T>) {
  const database = getPool();
  if (!database || !dbReady) return null;
  const connection = await database.getConnection();
  try { return await callback(connection); } finally { connection.release(); }
}

export async function createAccount(username: string, displayName: string, password: string) {
  return withConnection(async (connection) => {
    const normalized = normalizeUsername(username);
    const accountId = id();
    const [result] = await connection.query("INSERT INTO limitless_accounts (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)", [accountId, normalized, displayName.trim().slice(0, 24) || normalized, await hashPassword(password)]);
    if (!(result as mysql.ResultSetHeader).affectedRows) return null;
    return { id: accountId, username: normalized, displayName: displayName.trim().slice(0, 24) || normalized };
  });
}

export async function authenticateAccount(username: string, password: string) {
  return withConnection(async (connection) => {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT id, username, display_name AS displayName, password_hash FROM limitless_accounts WHERE username = ? LIMIT 1", [normalizeUsername(username)]);
    const account = rows[0] as (Account & { password_hash: string }) | undefined;
    return account && await verifyPassword(password, account.password_hash) ? { id: account.id, username: account.username, displayName: account.displayName } : null;
  });
}

export async function createSession(accountId: string) {
  return withConnection(async (connection) => {
    const token = randomBytes(32).toString("base64url");
    await connection.query("INSERT INTO limitless_sessions (token_hash, account_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 30 DAY))", [await digest(token), accountId]);
    return token;
  });
}

export async function getAccountBySession(token: string | undefined) {
  if (!token) return null;
  return withConnection(async (connection) => {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT a.id, a.username, a.display_name AS displayName FROM limitless_sessions s JOIN limitless_accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > NOW() LIMIT 1", [await digest(token)]);
    return (rows[0] as Account | undefined) || null;
  });
}

export async function deleteSession(token: string | undefined) {
  if (!token) return;
  await withConnection(async (connection) => { await connection.query("DELETE FROM limitless_sessions WHERE token_hash = ?", [await digest(token)]); });
}

export async function recordRound(roomCode: string, startedAt: Date, endedAt: Date, scores: Array<{ accountId: string; score: number; rank: number; won: boolean }>) {
  return withConnection(async (connection) => {
    await connection.beginTransaction();
    const roundId = id();
    try {
      await connection.query("INSERT INTO limitless_rounds (id, room_code, started_at, ended_at) VALUES (?, ?, ?, ?)", [roundId, roomCode, startedAt, endedAt]);
      for (const score of scores) await connection.query("INSERT INTO limitless_round_scores (round_id, account_id, score, placement, won) VALUES (?, ?, ?, ?, ?)", [roundId, score.accountId, Math.max(0, Math.floor(score.score)), score.rank, score.won]);
      await connection.commit();
      return roundId;
    } catch (error) { await connection.rollback(); throw error; }
  });
}

export async function getLeaderboard(limit = 25) {
  return withConnection(async (connection) => {
    const [rows] = await connection.query<RowDataPacket[]>(`SELECT a.username, a.display_name AS displayName, MAX(s.score) AS bestScore, COUNT(*) AS rounds, SUM(s.won) AS wins FROM limitless_round_scores s JOIN limitless_accounts a ON a.id = s.account_id GROUP BY a.id, a.username, a.display_name ORDER BY bestScore DESC, rounds DESC LIMIT ?`, [Math.min(100, Math.max(1, limit))]);
    return rows.map((row, index) => ({ rank: index + 1, username: String(row.username), displayName: String(row.displayName), bestScore: Number(row.bestScore), rounds: Number(row.rounds), wins: Number(row.wins || 0) }));
  });
}

export async function closeDatabase() { await pool?.end(); pool = null; dbReady = false; }
