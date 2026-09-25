import type { Cell, Vec } from "./types";

export const COLS = 25;
export const ROWS = 19;

export function createMaze(): Cell[][] {
  const grid: Cell[][] = Array.from({ length: ROWS }, () => Array<Cell>(COLS).fill(1));

  // Deterministic handcrafted maze: predictable collision geometry,
  // with enough open corridors for fast movement.
  const open = (x: number, y: number) => {
    if (x >= 0 && x < COLS && y >= 0 && y < ROWS) grid[y][x] = 0;
  };

  for (let y = 1; y < ROWS - 1; y++) {
    for (let x = 1; x < COLS - 1; x++) {
      if (x % 2 === 1 || y % 2 === 1) open(x, y);
    }
  }

  // Strategic walls/openings.
  const walls: Vec[] = [
    {x:3,y:1},{x:3,y:3},{x:3,y:5},{x:3,y:7},{x:3,y:9},{x:3,y:11},{x:3,y:13},{x:3,y:15},{x:3,y:17},
    {x:7,y:1},{x:7,y:3},{x:7,y:5},{x:7,y:7},{x:7,y:9},{x:7,y:11},{x:7,y:13},{x:7,y:15},{x:7,y:17},
    {x:11,y:1},{x:11,y:3},{x:11,y:5},{x:11,y:7},{x:11,y:9},{x:11,y:11},{x:11,y:13},{x:11,y:15},{x:11,y:17},
    {x:15,y:1},{x:15,y:3},{x:15,y:5},{x:15,y:7},{x:15,y:9},{x:15,y:11},{x:15,y:13},{x:15,y:15},{x:15,y:17},
    {x:19,y:1},{x:19,y:3},{x:19,y:5},{x:19,y:7},{x:19,y:9},{x:19,y:11},{x:19,y:13},{x:19,y:15},{x:19,y:17},
    {x:21,y:5},{x:21,y:13},{x:5,y:5},{x:5,y:13},{x:13,y:5},{x:13,y:13},
  ];

  for (const p of walls) grid[p.y][p.x] = 0;
  grid[1][1] = 0;
  grid[ROWS - 2][COLS - 2] = 2;

  return grid;
}

export function isWall(grid: Cell[][], x: number, y: number): boolean {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return true;
  return grid[cy][cx] === 1;
}

export function canOccupy(grid: Cell[][], x: number, y: number, radius = 0.22): boolean {
  const points = [
    [x - radius, y - radius],
    [x + radius, y - radius],
    [x - radius, y + radius],
    [x + radius, y + radius],
  ];
  return points.every(([px, py]) => !isWall(grid, px, py));
}

export function spawnShards(grid: Cell[][], player: Vec, count = 32): Vec[] {
  const candidates: Vec[] = [];
  for (let y = 1; y < ROWS - 1; y++) {
    for (let x = 1; x < COLS - 1; x++) {
      if (grid[y][x] !== 1 && Math.hypot(x + 0.5 - player.x, y + 0.5 - player.y) > 2.5) {
        candidates.push({ x: x + 0.5, y: y + 0.5 });
      }
    }
  }

  // Deterministic shuffle for repeatable gameplay/testing.
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = (i * 17 + 11) % (i + 1);
    [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
  }

  return candidates.slice(0, Math.min(count, candidates.length));
}