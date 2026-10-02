import type { Direction } from "../game/types";
import { useRef } from "react";

type Props = {
  disabled: boolean;
  onDirection: (direction: Direction) => void;
  onSwipe: (direction: "left" | "right") => void;
};

export function MobileControls({ disabled, onDirection, onSwipe }: Props) {
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const press = (direction: Direction) => {
    if (!disabled) onDirection(direction);
  };

  const startSwipe = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!disabled) swipeStart.current = { x: event.clientX, y: event.clientY };
  };
  const finishSwipe = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (disabled || !start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) >= 34 && Math.abs(dx) > Math.abs(dy) * 1.15) onSwipe(dx > 0 ? "right" : "left");
  };

  const release = () => {
    // The authoritative server receives the next direction command from the engine.
    // Keeping release handling here prevents a browser gesture from trapping input.
  };

  const button = (direction: Direction, label: string) => (
    <button
      disabled={disabled}
      onPointerDown={(event) => { event.preventDefault(); press(direction); }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
      aria-label={`Move ${direction}`}
    >{label}</button>
  );

  return (
    <div className="controls" aria-label="Mobile movement controls" onPointerDown={startSwipe} onPointerUp={finishSwipe} onPointerCancel={() => { swipeStart.current = null; }}>
      {button("up", "▲")}
      <div>{button("left", "◀")}{button("down", "▼")}{button("right", "▶")}</div>
    </div>
  );
}
