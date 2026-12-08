import type { UpgradeId } from "../game/upgrades";
import "./PixelIcon.css";

const SRC = {
  wood: "/shop/wood.png",
  iron: "/shop/iron.png",
  gold: "/shop/gold.png",
  click: "/shop/click.png",
  auto: "/shop/auto.png",
  city_pickaxe: "/icons/city-pickaxe.svg",
} as const;

type PixelIconProps = {
  kind: UpgradeId | "city_pickaxe";
  label?: string;
};

export function PixelIcon({ kind, label }: PixelIconProps) {
  return (
    <img
      className="px-icon"
      src={SRC[kind]}
      alt={label ?? ""}
      draggable={false}
    />
  );
}
