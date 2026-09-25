import type { Direction } from "../game/types";

type Props = {
  disabled: boolean;
  onDirection: (direction: Direction) => void;
};

export function MobileControls({ disabled, onDirection }: Props) {
  const press = (direction: Direction) => {
    if (!disabled) onDirection(direction);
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
    <div className="controls" aria-label="Mobile movement controls">
      {button("up", "▲")}
      <div>{button("left", "◀")}{button("down", "▼")}{button("right", "▶")}</div>
    </div>
  );
}
