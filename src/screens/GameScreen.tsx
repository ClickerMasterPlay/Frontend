import { useEffect, useState, type ReactNode } from "react";
import { GearButton } from "../components/GearButton";
import { ResourceIcon } from "../components/ResourceIcon";
import { settleCityIncome } from "../game/cityMap";
import { biomeFor, formatStones, levelNumber } from "../game/levels";
import { useSession } from "../session/SessionContext";
import { useSettings } from "../settings/SettingsContext";
import { useWallet } from "../wallet/WalletContext";
import { CityMap } from "./CityMap";
import { DailyRewardControl } from "./DailyReward";
import { QuestBoard } from "./QuestBoard";
import { InventoryPanel } from "./InventoryPanel";
import { MineField } from "./MineField";
import { RatingBoard } from "./RatingBoard";
import { ShopBoard } from "./ShopBoard";
import { ResourceStub } from "./ResourceStub";
import "./TitleScreen.css";
import "./GameScreen.css";

type GameTab = "shop" | "rating" | "quests";

type GameScreenProps = {
  onSettings: () => void;
  onProfile: () => void;
};

function tabFromHash(): GameTab | null {
  const hash = window.location.hash.replace("#", "");
  if (hash === "rating" || hash === "quests" || hash === "shop") {
    return hash;
  }
  return null;
}

function ProfileButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="gear-btn" onClick={onClick} aria-label={label} title={label}>
      <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
        <circle cx="8" cy="5" r="2.4" fill="currentColor" />
        <path d="M3.2 13.2c.8-2.2 2.5-3.3 4.8-3.3s4 .1 4.8 3.3" fill="currentColor" />
      </svg>
    </button>
  );
}

function RailTab({
  label,
  active,
  onClick,
  icon,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
}) {
  return (
    <button
      type="button"
      className={active ? "game__tab game__tab--on" : "game__tab"}
      aria-pressed={active}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

export function GameScreen({ onSettings, onProfile }: GameScreenProps) {
  const { t, settings } = useSettings();
  const { stones, stoneIndex, resources, buyPlot, grantLocalStones } = useWallet();
  const { status } = useSession();
  const [tab, setTab] = useState<GameTab | null>(tabFromHash);
  const [hintOn, setHintOn] = useState(settings.hints);
  const [mapOpen, setMapOpen] = useState(false);

  useEffect(() => {
    const tick = () => {
      const gained = settleCityIncome(Date.now());
      if (gained > 0) {
        grantLocalStones(gained);
      }
    };
    tick();
    const timer = window.setInterval(tick, 4000);
    return () => window.clearInterval(timer);
  }, [grantLocalStones]);

  useEffect(() => {
    if (!settings.hints) {
      return;
    }
    const timer = window.setTimeout(() => setHintOn(false), 5450);
    return () => window.clearTimeout(timer);
  }, [settings.hints]);

  const toggleTab = (next: GameTab) => {
    setTab((current) => (current === next ? null : next));
  };

  return (
    <div className={`title-screen game game--${biomeFor(stoneIndex)}${mapOpen ? " game--map" : tab ? " game--open" : ""}`}>
      <div className="game__bg" />
      <div className="game__dim" />
      {tab ? (
        <button
          type="button"
          className="game__backdrop"
          aria-label={t("close")}
          onClick={() => setTab(null)}
        />
      ) : null}

      <div className="game__top">
        <div className="game__hud-start">
          <GearButton label={t("settings")} onClick={onSettings} />
          <ProfileButton label={t("profile")} onClick={onProfile} />
          <p className={status === "online" ? "game__link game__link--on game__status" : "game__link game__status"}>
            {status === "online"
              ? t("serverOnline")
              : status === "checking"
                ? t("connecting")
                : t("serverOffline")}
          </p>
          <p className="game__link">{t("level")} {levelNumber(stoneIndex)}</p>
        </div>
        <div className="game__hud-end">
          <div className="game__hud-tools">
            <button
              type="button"
              className="game__map"
              aria-pressed={mapOpen}
              aria-label={mapOpen ? t("close") : t("map")}
              title={mapOpen ? t("close") : t("map")}
              onClick={() => {
                setMapOpen((open) => !open);
                setTab(null);
              }}
            >
              {mapOpen ? (
                <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M3.1 4.3 4.3 3.1 8 6.8 11.7 3.1 12.9 4.3 9.2 8 12.9 11.7 11.7 12.9 8 9.2 4.3 12.9 3.1 11.7 6.8 8 3.1 4.3z"
                  />
                </svg>
              ) : (
                <svg viewBox="0 0 16 16" width="20" height="20" aria-hidden="true">
                  <path
                    d="M1.2 3.4 5.4 2l5 2 4.4-1.4V12.6L10.4 14l-5-2-4.2 1.4V3.4z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinejoin="round"
                  />
                  <path d="M5.4 2v10M10.4 4v10" fill="none" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              )}
            </button>
            <DailyRewardControl />
          </div>
          <div className="game__hud-coins">
            <p className="game__coins" aria-label={t("statDiamonds")}>
              <ResourceIcon kind="diamond" size={34} />
              <span>{formatStones(resources.diamond ?? 0, settings.language === "ru")}</span>
            </p>
            <p className="game__coins" aria-label={t("statStones")}>
              <ResourceIcon kind="stone" size={34} />
              <span>{formatStones(stones, settings.language === "ru")}</span>
            </p>
          </div>
        </div>
      </div>

      <div className="game__rail" role="tablist" aria-label={t("sections")}>
        <RailTab
          label={t("shop")}
          active={tab === "shop"}
          onClick={() => toggleTab("shop")}
          icon={
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path d="M4 8h16l-1.2 11H5.2L4 8z" fill="currentColor" />
              <path d="M8 8V6a4 4 0 0 1 8 0v2" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          }
        />
        <RailTab
          label={t("rating")}
          active={tab === "rating"}
          onClick={() => toggleTab("rating")}
          icon={
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <path d="M7 20V10h3v10H7zm7 0V4h3v16h-3zM4 20h16v2H4z" fill="currentColor" />
            </svg>
          }
        />
        <RailTab
          label={t("quests")}
          active={tab === "quests"}
          onClick={() => toggleTab("quests")}
          icon={
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
              <rect x="6" y="3" width="12" height="18" rx="1" fill="none" stroke="currentColor" strokeWidth="2" />
              <path d="M9 8h6M9 12h6M9 16h4" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          }
        />
      </div>

      <div className="game__stage">
      {tab && !mapOpen ? (
        <section className="game__panel" role="tabpanel">
          <div className="game__panel-body">
            {tab === "shop" ? <ShopBoard /> : null}

            {tab === "rating" ? <RatingBoard /> : null}

            {tab === "quests" ? <QuestBoard /> : null}
          </div>
          {tab === "shop" ? <InventoryPanel /> : null}
        </section>
      ) : null}

      <main className="game__field">
        {hintOn && !mapOpen ? <p className="game__hint">{t("hintGame")}</p> : null}
        <div className={mapOpen ? "game__mine game__mine--off" : "game__mine"}>
          <MineField />
        </div>
        {mapOpen ? (
          <div className="game__mine">
            <CityMap
              stoneIndex={stoneIndex}
              stones={stones}
              diamonds={resources.diamond ?? 0}
              onBuy={buyPlot}
              onClose={() => setMapOpen(false)}
            />
          </div>
        ) : null}
      </main>
      </div>

      <div className="game__bottom">
        <ResourceStub />
      </div>
    </div>
  );
}
