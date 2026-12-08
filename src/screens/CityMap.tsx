import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { buildCityBuilding, collectCity, fetchCity } from "../api/backend";
import { BackendError } from "../api/client";
import type { CityBuilding, CityPayload } from "../api/types";
import { ResourceIcon } from "../components/ResourceIcon";
import {
  CITY_BUILDINGS,
  PLOTS,
  isPlotOpen,
  isPlotOwned,
  nextFogLevel,
  ownedPlotIds,
  rememberPlot,
  type Plot,
  type PlotId,
} from "../game/cityMap";
import { formatStones } from "../game/levels";
import { useSession } from "../session/SessionContext";
import { useSettings } from "../settings/SettingsContext";
import { useWallet } from "../wallet/WalletContext";
import { FOG_H, FOG_PAD_X, FOG_PAD_Y, FOG_REV, FOG_W, renderCloudFog, renderGrayClouds, renderIsland } from "./cloudFog";
import "./CityMap.css";

const MIN_SCALE = 0.45;
const MAX_SCALE = 3.6;
const DRAG_SLOP = 8;
const PHONE_FOCUS_SCALE = 2.8;

function isPhoneMap() {
  return window.matchMedia("(max-width: 900px)").matches;
}

type LiveView = { x: number; y: number; scale: number };

type PayKind = "stone" | "diamond" | "poor";

function clampScale(scale: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

type CityMapProps = {
  stoneIndex: number;
  stones: number;
  diamonds: number;
  onBuy: (stonePrice: number, diamondPrice: number) => PayKind;
  onClose: () => void;
};

function payFor(plot: Plot, stones: number, diamonds: number): PayKind {
  if (plot.stone <= 0) {
    return "stone";
  }
  if (stones >= plot.stone) {
    return "stone";
  }
  if (plot.diamond > 0 && diamonds >= plot.diamond) {
    return "diamond";
  }
  return "poor";
}

function shortPrice(value: number, comma: boolean): string {
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    const text = Number.isInteger(millions) ? String(millions) : millions.toFixed(1);
    return comma ? `${text.replace(".", ",")} млн` : `${text}M`;
  }
  return formatStones(value, comma);
}

function effectLine(
  building: CityBuilding,
  comma: boolean,
  label: (key: "mapPerSec" | "mapDiamondsPerDay" | "mapForgeEffect" | "mapBonus" | "mapDone") => string,
): string {
  const effect = building.effect;
  if (effect.type === "CREDIT_INCOME") {
    return `${formatStones(effect.creditsPerHour / 3600, comma)} ${label("mapPerSec")}`;
  }
  if (effect.type === "DIAMOND_INCOME") {
    return `${effect.diamondsPerDay} ${label("mapDiamondsPerDay")}`;
  }
  if (effect.type === "TOOL_GRANT") {
    return label("mapForgeEffect");
  }
  if (effect.type === "CLICK_BONUS") {
    return label("mapBonus");
  }
  return label("mapDone");
}

export function CityMap({ stoneIndex, stones, diamonds, onBuy, onClose }: CityMapProps) {
  const { t, settings } = useSettings();
  const { session, status } = useSession();
  const { applyBalance, noteCityBonus, refreshInventory } = useWallet();
  const serverMode = status === "online" && Boolean(session);
  const [city, setCity] = useState<CityPayload | null>(null);
  const [cityNote, setCityNote] = useState<string | null>(null);
  const buildKeys = useRef(new Map<string, string>());
  const [owned, setOwned] = useState<PlotId[]>(() => ownedPlotIds());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  const comma = settings.language === "ru";
  const nextLevel = nextFogLevel(stoneIndex);

  useEffect(() => {
    if (!serverMode || !session) {
      setCity(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      void fetchCity(session.userId)
        .then((payload) => {
          if (cancelled) {
            return;
          }
          setCity(payload);
          noteCityBonus(payload.clickDamageBonusPercent);
        })
        .catch(() => {
          if (!cancelled) {
            setCityNote(t("mapError"));
          }
        });
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [noteCityBonus, serverMode, session, t]);
  const selected = selectedId ? PLOTS.find((plot) => plot.id === selectedId) ?? null : null;
  const openPlots = PLOTS.filter((plot) => isPlotOpen(plot, stoneIndex));
  const serverPins = CITY_BUILDINGS.flatMap((spot) => {
    const building = city?.buildings.find((item) => item.code === spot.code);
    if (!building || building.status === "LOCKED") {
      return [];
    }
    return [{ ...spot, building }];
  });
  const fogSpots = serverMode
    ? serverPins.length > 0
      ? serverPins.map((pin) => ({ id: pin.code, x: pin.x, y: pin.y }))
      : [{ id: "gray_house", x: 14, y: 57 }]
    : openPlots;
  const fogGone = serverMode ? Boolean(city?.completed) : nextLevel === null;
  const openKey = fogSpots.map((plot) => plot.id).join(".");
  const artRef = useRef<HTMLImageElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const farRef = useRef<HTMLDivElement>(null);
  const [grayUrl] = useState(() => renderGrayClouds());
  const plotsRef = useRef(fogSpots);
  plotsRef.current = fogSpots;
  const [fogUrl, setFogUrl] = useState<string | null>(null);
  const [islandUrl, setIslandUrl] = useState<string | null>(null);
  const [view, setView] = useState<LiveView>({ x: 0, y: 0, scale: 1 });
  const live = useRef<LiveView>(view);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);
  const phoneFocused = useRef(false);
  const bannerRef = useRef<HTMLParagraphElement>(null);
  const gesture = useRef({
    mode: "none" as "none" | "pan" | "pinch",
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startScale: 1,
    worldX: 0,
    worldY: 0,
  });

  const commit = (next: LiveView) => {
    const node = viewRef.current;
    const sheet = sheetRef.current;
    const scale = clampScale(next.scale);
    let x = next.x;
    let y = next.y;
    if (node && sheet) {
      const sw = sheet.offsetWidth * scale;
      const sh = sheet.offsetHeight * scale;
      const slackX = Math.max(node.clientWidth * 0.28, (sw - node.clientWidth) / 2 + 24);
      const slackY = Math.max(node.clientHeight * 0.28, (sh - node.clientHeight) / 2 + 24);
      const far = farRef.current;
      const reach = far
        ? (far.offsetLeft + far.offsetWidth * 0.5 - sheet.offsetWidth * 0.5) * scale + node.clientWidth * 0.16
        : sheet.offsetWidth * scale;
      x = Math.min(slackX, Math.max(-Math.max(slackX, reach), x));
      y = Math.min(slackY, Math.max(-slackY, y));
    }
    const clamped = { x, y, scale };
    live.current = clamped;
    setView(clamped);
  };

  const zoomBy = (factor: number) => {
    const current = live.current;
    const scale = clampScale(current.scale * factor);
    const ratio = scale / current.scale;
    commit({ scale, x: current.x * ratio, y: current.y * ratio });
  };

  const focusOf = (clientX: number, clientY: number) => {
    const rect = viewRef.current?.getBoundingClientRect();
    if (!rect) {
      return { fx: 0, fy: 0 };
    }
    return {
      fx: clientX - (rect.left + rect.width / 2),
      fy: clientY - (rect.top + rect.height / 2),
    };
  };

  const beginPinch = () => {
    const pts = [...pointers.current.values()];
    if (pts.length < 2) {
      return;
    }
    const mx = (pts[0].x + pts[1].x) / 2;
    const my = (pts[0].y + pts[1].y) / 2;
    const { fx, fy } = focusOf(mx, my);
    const current = live.current;
    gesture.current = {
      mode: "pinch",
      startX: 0,
      startY: 0,
      startPanX: current.x,
      startPanY: current.y,
      startDist: Math.max(16, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
      startScale: current.scale,
      worldX: (fx - current.x) / current.scale,
      worldY: (fy - current.y) / current.scale,
    };
    dragged.current = true;
    const node = viewRef.current;
    if (!node) {
      return;
    }
    for (const id of pointers.current.keys()) {
      try {
        node.setPointerCapture(id);
      } catch {
        // The pointer is already gone.
      }
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointers.current.size === 0) {
      dragged.current = false;
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2) {
      beginPinch();
      return;
    }
    gesture.current = {
      mode: "pan",
      startX: event.clientX,
      startY: event.clientY,
      startPanX: live.current.x,
      startPanY: live.current.y,
      startDist: 1,
      startScale: live.current.scale,
      worldX: 0,
      worldY: 0,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const point = pointers.current.get(event.pointerId);
    if (!point) {
      return;
    }
    point.x = event.clientX;
    point.y = event.clientY;
    if (gesture.current.mode === "pinch" && pointers.current.size >= 2) {
      const pts = [...pointers.current.values()];
      const mx = (pts[0].x + pts[1].x) / 2;
      const my = (pts[0].y + pts[1].y) / 2;
      const dist = Math.max(16, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      const scale = clampScale(gesture.current.startScale * (dist / gesture.current.startDist));
      const { fx, fy } = focusOf(mx, my);
      commit({
        scale,
        x: fx - gesture.current.worldX * scale,
        y: fy - gesture.current.worldY * scale,
      });
      return;
    }
    if (gesture.current.mode !== "pan") {
      return;
    }
    const dx = event.clientX - gesture.current.startX;
    const dy = event.clientY - gesture.current.startY;
    if (Math.hypot(dx, dy) < DRAG_SLOP && !event.currentTarget.hasPointerCapture(event.pointerId)) {
      return;
    }
    dragged.current = true;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Drag still follows the pointer without capture.
      }
    }
    commit({
      scale: live.current.scale,
      x: gesture.current.startPanX + dx,
      y: gesture.current.startPanY + dy,
    });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Capture was already released.
      }
    }
    if (pointers.current.size >= 2) {
      beginPinch();
      return;
    }
    if (pointers.current.size === 1) {
      const only = [...pointers.current.values()][0];
      gesture.current = {
        mode: "pan",
        startX: only.x,
        startY: only.y,
        startPanX: live.current.x,
        startPanY: live.current.y,
        startDist: 1,
        startScale: live.current.scale,
        worldX: 0,
        worldY: 0,
      };
      return;
    }
    gesture.current.mode = "none";
  };

  useEffect(() => {
    const node = viewRef.current;
    if (!node) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      try {
        event.preventDefault();
      } catch {
        // A passive listener cannot cancel the wheel.
      }
      const factor = Math.exp(-event.deltaY * 0.0014);
      const current = live.current;
      const scale = clampScale(current.scale * factor);
      const { fx, fy } = focusOf(event.clientX, event.clientY);
      const worldX = (fx - current.x) / current.scale;
      const worldY = (fy - current.y) / current.scale;
      commit({ scale, x: fx - worldX * scale, y: fy - worldY * scale });
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const img = artRef.current;
    if (!img) {
      return;
    }
    let cancel = false;
    const paint = () => {
      if (cancel || !artRef.current) {
        return;
      }
      const island = renderIsland(artRef.current);
      if (!cancel && island) {
        setIslandUrl(island);
      }
      if (fogGone) {
        setFogUrl(null);
        return;
      }
      const url = renderCloudFog(artRef.current, plotsRef.current);
      if (!cancel && url) {
        setFogUrl(url);
      }
    };
    if (img.complete && img.naturalWidth > 0) {
      paint();
    } else {
      img.addEventListener("load", paint);
    }
    return () => {
      cancel = true;
      img.removeEventListener("load", paint);
    };
  }, [fogGone, openKey, FOG_REV]);

  useLayoutEffect(() => {
    if (phoneFocused.current || !isPhoneMap()) {
      return;
    }
    if (serverMode && !city) {
      return;
    }
    const spot = plotsRef.current[plotsRef.current.length - 1];
    if (!spot) {
      return;
    }
    let cancelled = false;
    const apply = () => {
      if (cancelled || phoneFocused.current) {
        return;
      }
      const node = viewRef.current;
      const sheet = sheetRef.current;
      if (!node || !sheet || sheet.offsetWidth < 8 || sheet.offsetHeight < 8) {
        return;
      }
      phoneFocused.current = true;
      const scale = PHONE_FOCUS_SCALE;
      const dx = (spot.x / 100 - 0.5) * sheet.offsetWidth;
      const dy = (spot.y / 100 - 0.5) * sheet.offsetHeight;
      commit({ scale, x: -dx * scale, y: -dy * scale });
    };
    apply();
    const frame = window.requestAnimationFrame(apply);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [serverMode, city, openKey]);

  useLayoutEffect(() => {
    const bar = document.querySelector<HTMLElement>(".game__top");
    const root = viewRef.current;
    if (!bar || !root) {
      return;
    }
    const place = () => {
      let y = Math.ceil(bar.getBoundingClientRect().bottom + 8);
      const zoom = root.querySelector<HTMLElement>(".city__zoom");
      if (zoom) {
        zoom.style.top = `${y}px`;
      }
      root.querySelectorAll<HTMLElement>(".city__banner").forEach((node) => {
        node.style.top = `${y}px`;
        y += node.offsetHeight + 8;
      });
      const collect = root.querySelector<HTMLElement>(".city__collect");
      if (collect) {
        collect.style.top = `${y}px`;
      }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [nextLevel, serverMode, city]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (selectedId) {
        setSelectedId(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, selectedId]);

  const selectedBuilding = serverPins.find((pin) => pin.code === selectedId)?.building ?? null;
  const selectedSpot = serverPins.find((pin) => pin.code === selectedId) ?? null;
  const incomeBuilt = city?.buildings.some(
    (building) => building.status === "BUILT" && (building.effect.type === "CREDIT_INCOME" || building.effect.type === "DIAMOND_INCOME"),
  ) ?? false;

  const build = async (code: string) => {
    if (!session || buying) {
      return;
    }
    setBuying(true);
    setCityNote(null);
    const key = buildKeys.current.get(code) ?? crypto.randomUUID();
    buildKeys.current.set(code, key);
    try {
      const result = await buildCityBuilding(session.userId, code, key);
      buildKeys.current.delete(code);
      setCity(result.city);
      applyBalance(result.balance);
      noteCityBonus(result.city.clickDamageBonusPercent);
      if (result.grantedToolCode) {
        await refreshInventory();
      }
    } catch (err) {
      const errorCode = err instanceof BackendError ? err.code : "";
      if (errorCode === "INSUFFICIENT_FUNDS") {
        setCityNote(t("mapNeed"));
      } else if (errorCode === "CITY_BUILDING_LOCKED") {
        setCityNote(t("mapLocked"));
      } else if (errorCode === "CITY_BUILDING_ALREADY_BUILT") {
        const fresh = await fetchCity(session.userId).catch(() => null);
        if (fresh) {
          setCity(fresh);
        }
      } else {
        setCityNote(t("mapError"));
      }
    } finally {
      setBuying(false);
    }
  };

  const collect = async () => {
    if (!session || buying) {
      return;
    }
    setBuying(true);
    setCityNote(null);
    try {
      const result = await collectCity(session.userId);
      setCity(result.city);
      applyBalance(result.balance);
    } catch {
      setCityNote(t("mapError"));
    } finally {
      setBuying(false);
    }
  };

  const buy = (plot: Plot) => {
    if (buying || isPlotOwned(plot.id) || !isPlotOpen(plot, stoneIndex)) {
      return;
    }
    setBuying(true);
    const result = onBuy(plot.stone, plot.diamond);
    if (result !== "poor") {
      rememberPlot(plot.id);
      setOwned(ownedPlotIds());
    }
    setBuying(false);
  };

  const ready = Boolean(islandUrl) && (fogGone || Boolean(fogUrl));

  return (
    <div
      ref={viewRef}
      className="city"
      data-ready={ready ? "1" : "0"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={(event) => {
        if (!dragged.current) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        dragged.current = false;
      }}
    >
      <div
        ref={sheetRef}
        className="city__sheet"
        data-ready={ready ? "1" : "0"}
        style={{
          transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
          "--map-scale": view.scale,
        } as CSSProperties}
      >
        <img ref={artRef} className="city__source" src="/map/village.jpg" alt="" />
        <img
          className={ready ? "city__art" : "city__art city__art--wait"}
          src={islandUrl ?? "/map/village.jpg"}
          alt=""
          draggable={false}
        />
        {fogUrl ? (
          <img
            className="city__fog"
            src={fogUrl}
            alt=""
            draggable={false}
            style={{
              left: `calc(100% * ${-FOG_PAD_X} / ${FOG_W})`,
              top: `calc(100% * ${-FOG_PAD_Y} / ${FOG_H})`,
              width: `calc(100% * ${FOG_W + FOG_PAD_X * 2} / ${FOG_W})`,
              height: `calc(100% * ${FOG_H + FOG_PAD_Y * 2} / ${FOG_H})`,
            }}
          />
        ) : null}
        <div className="city__pins">
          {serverMode
            ? serverPins.map((pin) => {
                const on = selectedId === pin.code;
                const built = pin.building.status === "BUILT";
                return (
                  <button
                    key={pin.code}
                    type="button"
                    className={on ? "city__pin city__pin--on" : "city__pin"}
                    style={{ left: `${pin.x}%`, top: `${pin.y}%`, zIndex: on ? 4 : 2 }}
                    aria-pressed={on}
                    aria-label={t(pin.titleKey)}
                    title={t(pin.titleKey)}
                    onClick={() => setSelectedId(pin.code)}
                  >
                    {built ? <img className="city__coin" src="/icons/coin.png" alt="" draggable={false} /> : (
                      <span className="city__chip">
                        <ResourceIcon kind="stone" size={14} />
                        {shortPrice(pin.building.costCredits, comma)}
                      </span>
                    )}
                  </button>
                );
              })
            : openPlots.map((plot) => {
                const mine = owned.includes(plot.id);
                const on = selectedId === plot.id;
                return (
                  <button
                    key={plot.id}
                    type="button"
                    className={on ? "city__pin city__pin--on" : "city__pin"}
                    style={{ left: `${plot.x}%`, top: `${plot.y}%`, zIndex: on ? 4 : 2 }}
                    aria-pressed={on}
                    aria-label={mine ? `${t(plot.titleKey)}, ${t("mapMining")}` : t(plot.titleKey)}
                    title={t(plot.titleKey)}
                    onClick={() => setSelectedId(plot.id)}
                  >
                    {mine ? <img className="city__coin" src="/icons/coin.png" alt="" draggable={false} /> : (
                      <span className="city__chip">
                        <ResourceIcon kind="stone" size={14} />
                        {plot.stone}
                      </span>
                    )}
                  </button>
                );
              })}
        </div>
        <p className="city__caption city__caption--here">{t("mapIslandOne")}</p>
        {grayUrl ? (
          <div ref={farRef} className="city__far">
            <img className="city__far-clouds" src={grayUrl} alt="" draggable={false} />
            <img className="city__far-lock" src="/map/gold-lock.svg" alt="" draggable={false} />
            <p className="city__far-note">{t("mapInDev")}</p>
            <p className="city__caption city__caption--far">{t("mapIslandTwo")}</p>
          </div>
        ) : null}
      </div>
      <div className="city__zoom" onPointerDown={(event) => event.stopPropagation()}>
        <button type="button" aria-label={t("mapZoomIn")} onClick={() => zoomBy(1.25)}>
          +
        </button>
        <button type="button" aria-label={t("mapZoomOut")} onClick={() => zoomBy(0.8)}>
          −
        </button>
      </div>
      {serverMode && selectedBuilding && selectedSpot ? (
        <ServerCard
          title={t(selectedSpot.titleKey)}
          building={selectedBuilding}
          comma={comma}
          busy={buying}
          note={cityNote}
          onBuild={() => void build(selectedBuilding.code)}
        />
      ) : null}
      {!serverMode && selected && isPlotOpen(selected, stoneIndex) ? (
        <PlotCard
          plot={selected}
          owned={owned.includes(selected.id)}
          stones={stones}
          diamonds={diamonds}
          comma={comma}
          busy={buying}
          onBuy={() => buy(selected)}
        />
      ) : null}
      {!serverMode && nextLevel !== null ? (
        <p ref={bannerRef} className="city__next city__banner">
          {t("mapNext")} {nextLevel}
        </p>
      ) : null}
      {serverMode && incomeBuilt ? (
        <button
          type="button"
          className="city__collect"
          disabled={buying}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => void collect()}
        >
          {t("mapCollect")}
          {city && city.collectableCredits > 0 ? ` +${formatStones(city.collectableCredits, comma)}` : ""}
          {city && city.collectableDiamonds > 0 ? ` +${city.collectableDiamonds}` : ""}
        </button>
      ) : null}
    </div>
  );
}

function ServerCard({
  title,
  building,
  comma,
  busy,
  note,
  onBuild,
}: {
  title: string;
  building: CityBuilding;
  comma: boolean;
  busy: boolean;
  note: string | null;
  onBuild: () => void;
}) {
  const { t } = useSettings();
  const built = building.status === "BUILT";
  const line = effectLine(building, comma, t);
  return (
    <section
      className="city__card"
      aria-label={title}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <h2 className="city__name">{title}</h2>
      <p className="city__rate">
        {built ? t("mapBuilt") : t("mapWill")} {line}
      </p>
      {built ? null : (
        <>
          <p className="city__price">
            <ResourceIcon kind="stone" size={18} />
            <span>{formatStones(building.costCredits, comma)}</span>
            {building.costDiamonds > 0 ? (
              <>
                <span className="city__or">{t("mapAnd")}</span>
                <ResourceIcon kind="diamond" size={18} />
                <span>{building.costDiamonds}</span>
              </>
            ) : null}
          </p>
          {!building.canBuild ? (
            <p className="city__need">
              {building.missingCredits > 0 || building.missingDiamonds > 0 ? t("mapNeed") : t("mapLocked")}
            </p>
          ) : null}
          {note ? <p className="city__need">{note}</p> : null}
          <button type="button" className="city__buy" disabled={busy || !building.canBuild} onClick={onBuild}>
            {t("mapBuy")}
            <ResourceIcon kind="stone" size={18} />
            <span>{formatStones(building.costCredits, comma)}</span>
          </button>
        </>
      )}
      {built && note ? <p className="city__need">{note}</p> : null}
    </section>
  );
}

function PlotCard({
  plot,
  owned,
  stones,
  diamonds,
  comma,
  busy,
  onBuy,
}: {
  plot: Plot;
  owned: boolean;
  stones: number;
  diamonds: number;
  comma: boolean;
  busy: boolean;
  onBuy: () => void;
}) {
  const { t } = useSettings();
  const pay = payFor(plot, stones, diamonds);
  const rate = formatStones(plot.perDay, comma);

  return (
    <section
      className="city__card"
      aria-label={t(plot.titleKey)}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <h2 className="city__name">{t(plot.titleKey)}</h2>
      <p className="city__rate">
        {owned ? t("mapMining") : t("mapWill")} {rate} {t("mapRate")}
      </p>
      {owned || plot.stone <= 0 ? null : (
        <>
          <p className="city__price">
            <ResourceIcon kind="stone" size={18} />
            <span>{formatStones(plot.stone, comma)}</span>
            <span className="city__or">{t("mapOr")}</span>
            <ResourceIcon kind="diamond" size={18} />
            <span>{plot.diamond}</span>
          </p>
          {pay === "poor" ? <p className="city__need">{t("mapNeed")}</p> : null}
          {pay === "diamond" ? <p className="city__need">{t("mapStoneShortfall")}</p> : null}
          <button type="button" className="city__buy" disabled={busy || pay === "poor"} onClick={onBuy}>
            {t("mapBuy")}
            <ResourceIcon kind={pay === "diamond" ? "diamond" : "stone"} size={18} />
            <span>{pay === "diamond" ? plot.diamond : formatStones(plot.stone, comma)}</span>
          </button>
        </>
      )}
    </section>
  );
}
