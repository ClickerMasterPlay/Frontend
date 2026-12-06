import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  claimChallenge,
  collectMachines,
  equipTool,
  fetchChallenges,
  fetchCity,
  fetchInventory,
  fetchProgress,
  installMachine,
  purchaseItem,
  unequipTool,
  uninstallMachine,
} from "../api/backend";
import { BackendError } from "../api/client";
import {
  autoLevelFromMachines,
  clickLevelFromPower,
  productForUpgrade,
  upgradeForProduct,
} from "../api/productMap";
import type {
  ChallengeListPayload,
  ClickBatchResult,
  InventoryPayload,
} from "../api/types";
import { addStones } from "../game/levels";
import {
  QUESTS,
  questReady,
  questSnapshot,
  questPower,
} from "../game/quests";
import {
  accrueAuto,
  isPickaxe,
  nextPrice,
  ownedIds,
  strikePower,
  type UpgradeId,
  type UpgradeLevels,
} from "../game/upgrades";
import { useSession } from "../session/SessionContext";
import { emptyWallet, loadWallet, saveWallet, type WalletState } from "./wallet";

export type BuyResult = "ok" | "poor" | "owned" | "error";

type WalletContextValue = {
  stones: number;
  owned: string[];
  active: string[];
  blocksBroken: number;
  resources: Record<string, number>;
  equippedToolCode: string | null;
  upgrades: WalletState["upgrades"];
  power: number;
  /** Backend clickPower used for credit formula: base * clickPower * tool. */
  serverClickPower: number;
  /** 0 or 10. The chapel bonus is already inside server click credits. */
  cityClickBonus: number;
  noteCityBonus: (percent: number) => void;
  refreshInventory: () => Promise<void>;
  quest: WalletState["quest"];
  challenges: ChallengeListPayload | null;
  buyUpgrade: (id: UpgradeId) => Promise<BuyResult>;
  toggleActive: (productId: string) => void;
  applyClickResult: (result: ClickBatchResult) => void;
  rewardMineLocal: (credits: number, resourceCode: string, amount: number) => void;
  /** Replace resource balances with the server map. Does not touch credits or quests. */
  replaceResources: (resources: Record<string, number>) => void;
  /** Replace stones and diamonds with a server balance. Does not add the reward on top. */
  applyBalance: (balance: { credits: number; diamonds: number; resources: Record<string, number> }) => void;
  rewardClick: (amount: number) => void;
  advanceStone: () => void;
  claimQuest: (index: number) => void;
  stoneIndex: number;
  /** Spend stones, or diamonds when stones are short. Local only. */
  buyPlot: (stonePrice: number, diamondPrice: number) => "stone" | "diamond" | "poor";
  /** Offline house income. Ignored while the server owns the stone balance. */
  grantLocalStones: (amount: number) => void;
};

const WalletContext = createContext<WalletContextValue | null>(null);

function applyInventory(
  current: WalletState,
  inventory: InventoryPayload,
  clickPower?: number,
): WalletState {
  // Online inventory is source of truth for tools/machines — drop local ghost ownership.
  const upgrades: UpgradeLevels = {
    ...current.upgrades,
    wood: 0,
    iron: 0,
    gold: 0,
    auto: autoLevelFromMachines(inventory.machines.map((item) => item.machineCode)),
    click:
      typeof clickPower === "number"
        ? clickLevelFromPower(clickPower)
        : current.upgrades.click,
  };
  // Click power has no server off-switch, so a bought upgrade stays on.
  const nextActive = new Set<string>();
  if (upgrades.click > 0) {
    nextActive.add("click");
  }
  let equippedToolCode: string | null = null;
  let hasCityPick = false;

  for (const tool of inventory.tools) {
    if (tool.toolCode === "city_pickaxe") {
      hasCityPick = true;
      if (tool.equipped) {
        for (const id of ["wood", "iron", "gold", "city_pickaxe"]) {
          nextActive.delete(id);
        }
        nextActive.add("city_pickaxe");
        equippedToolCode = "city_pickaxe";
      }
      continue;
    }
    const upgrade = upgradeForProduct(tool.toolCode);
    if (!upgrade) {
      continue;
    }
    upgrades[upgrade] = Math.max(upgrades[upgrade], 1);
    if (tool.equipped) {
      for (const id of ["wood", "iron", "gold", "city_pickaxe"]) {
        nextActive.delete(id);
      }
      nextActive.add(upgrade);
      equippedToolCode = upgrade;
    }
  }

  for (const machine of inventory.machines) {
    if (machine.installed) {
      nextActive.add("auto");
      break;
    }
  }

  return {
    ...current,
    upgrades,
    owned: hasCityPick ? [...ownedIds(upgrades), "city_pickaxe"] : ownedIds(upgrades),
    active: Array.from(nextActive),
    equippedToolCode,
  };
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { session, status, lastProgress } = useSession();
  const [wallet, setWallet] = useState<WalletState>(emptyWallet(0));
  const [ready, setReady] = useState(false);
  const [challenges, setChallenges] = useState<ChallengeListPayload | null>(null);
  const [serverClickPower, setServerClickPower] = useState(1);
  const [cityClickBonus, setCityClickBonus] = useState(0);

  const online = status === "online" && Boolean(session);
  const noteCityBonus = useCallback((percent: number) => {
    setCityClickBonus(Math.max(0, percent));
  }, []);
  const refreshInventory = useCallback(async () => {
    if (!session) {
      return;
    }
    const inventory = await fetchInventory(session.userId);
    setWallet((current) => applyInventory(current, inventory, serverClickPower));
  }, [serverClickPower, session]);

  useEffect(() => {
    setWallet(loadWallet());
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) {
      saveWallet(wallet);
    }
  }, [ready, wallet]);

  useEffect(() => {
    if (!ready || wallet.upgrades.click < 1 || wallet.active.includes("click")) {
      return;
    }
    setWallet((current) => {
      if (current.upgrades.click < 1 || current.active.includes("click")) {
        return current;
      }
      return { ...current, active: [...current.active, "click"] };
    });
  }, [ready, wallet.upgrades.click, wallet.active]);

  useEffect(() => {
    // Offline-only local broom. Online auto comes from machines/collect.
    if (!ready || online) {
      return;
    }
    const tick = () => {
      setWallet((current) => {
        const next = accrueAuto(current, Date.now());
        if (next === current) {
          return current;
        }
        const gained = Math.max(0, addStones(next.coins, -current.coins));
        if (gained <= 0) {
          return next;
        }
        return {
          ...next,
          quest: {
            ...next.quest,
            earned: addStones(next.quest.earned, gained),
          },
        };
      });
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [ready, online]);

  useEffect(() => {
    if (!lastProgress) {
      return;
    }
    setServerClickPower(Math.max(0.1, lastProgress.clickPower || 1));
    setWallet((current) => {
      const equipped =
        lastProgress.equippedToolCode === "city_pickaxe"
          ? "city_pickaxe"
          : lastProgress.equippedToolCode
            ? upgradeForProduct(lastProgress.equippedToolCode)
            : null;
      const active =
        equipped === "city_pickaxe"
          ? [...current.active.filter((item) => item !== "wood" && item !== "iron" && item !== "gold"), "city_pickaxe"]
          : current.active.filter((item) => item !== "city_pickaxe");
      return {
        ...current,
        coins: lastProgress.credits,
        resources: lastProgress.resources,
        equippedToolCode: equipped,
        active: equipped === "city_pickaxe" && !current.owned.includes("city_pickaxe")
          ? [...active.filter((item) => item !== "city_pickaxe")]
          : active,
      };
    });
  }, [lastProgress]);

  useEffect(() => {
    if (!online || !session) {
      setChallenges(null);
      return;
    }
    let cancelled = false;
    const sync = async () => {
      try {
        const [progress, inventory, challengeList, city] = await Promise.all([
          fetchProgress(session.userId),
          fetchInventory(session.userId),
          fetchChallenges(session.userId),
          fetchCity(session.userId).catch(() => null),
        ]);
        if (cancelled) {
          return;
        }
        setServerClickPower(Math.max(0.1, progress.clickPower || 1));
        setCityClickBonus(city?.clickDamageBonusPercent ?? 0);
        setWallet((current) =>
          applyInventory(
            {
              ...current,
              coins: progress.credits,
              resources: progress.resources,
              blocksBroken: challengeList.stats.blocksBroken,
              quest: {
                ...current.quest,
                clicks: Math.max(current.quest.clicks, challengeList.stats.clicks),
                earned: Math.max(current.quest.earned, challengeList.stats.earned),
                spent: Math.max(current.quest.spent, challengeList.stats.spent),
                buys: Math.max(current.quest.buys, challengeList.stats.buys),
                claimed: Array.from(
                  new Set([...current.quest.claimed, ...challengeList.claimed]),
                ),
              },
            },
            inventory,
            progress.clickPower,
          ),
        );
        setChallenges(challengeList);
      } catch {
        if (!cancelled) {
          setChallenges(null);
        }
      }
    };
    void sync();
    return () => {
      cancelled = true;
    };
  }, [online, session?.userId]);

  useEffect(() => {
    if (!online || !session || !wallet.active.includes("auto")) {
      return;
    }
    const tick = () => {
      void collectMachines(session.userId)
        .then((result) => {
          setWallet((current) => ({
            ...current,
            // Server credits are the same number the leaderboard shows.
            coins: result.balance.credits,
            resources: result.balance.resources,
          }));
        })
        .catch(() => undefined);
    };
    tick();
    // Matches intended credit tick (~10/sec once BE pays credits independently of stone).
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [online, session?.userId, wallet.active]);

  const value = useMemo<WalletContextValue>(
    () => ({
      stones: wallet.coins,
      owned: wallet.owned,
      active: wallet.active,
      blocksBroken: wallet.blocksBroken,
      resources: wallet.resources,
      equippedToolCode: wallet.equippedToolCode,
      upgrades: wallet.upgrades,
      power: strikePower(wallet.upgrades, wallet.active, wallet.equippedToolCode),
      serverClickPower,
      cityClickBonus,
      noteCityBonus,
      refreshInventory,
      quest: wallet.quest,
      challenges,
      stoneIndex: wallet.stoneIndex,
      toggleActive: (productId) => {
        if (productId === "city_pickaxe") {
          if (!online || !session || !wallet.owned.includes("city_pickaxe")) {
            return;
          }
          const on = wallet.active.includes("city_pickaxe");
          const previousActive = wallet.active;
          const previousEquipped = wallet.equippedToolCode;
          setWallet((current) => {
            if (on) {
              return {
                ...current,
                active: current.active.filter((item) => item !== "city_pickaxe"),
                equippedToolCode:
                  current.equippedToolCode === "city_pickaxe" ? null : current.equippedToolCode,
              };
            }
            return {
              ...current,
              active: [
                ...current.active.filter(
                  (item) => item !== "wood" && item !== "iron" && item !== "gold" && item !== "city_pickaxe",
                ),
                "city_pickaxe",
              ],
              equippedToolCode: "city_pickaxe",
            };
          });
          void (on ? unequipTool(session.userId) : equipTool(session.userId, "city_pickaxe"))
            .then((result) => {
              const equipped =
                result.equippedToolCode === "city_pickaxe"
                  ? "city_pickaxe"
                  : result.equippedToolCode
                    ? upgradeForProduct(result.equippedToolCode)
                    : null;
              setWallet((current) => ({
                ...current,
                active: equipped
                  ? [
                      ...current.active.filter(
                        (item) => item !== "wood" && item !== "iron" && item !== "gold" && item !== "city_pickaxe",
                      ),
                      equipped,
                    ]
                  : current.active.filter(
                      (item) => item !== "wood" && item !== "iron" && item !== "gold" && item !== "city_pickaxe",
                    ),
                equippedToolCode: equipped,
              }));
            })
            .catch(() => {
              setWallet((current) => ({
                ...current,
                active: previousActive,
                equippedToolCode: previousEquipped,
              }));
            });
          return;
        }
        if ((wallet.upgrades[productId as UpgradeId] ?? 0) < 1) {
          return;
        }
        const id = productId as UpgradeId;
        if (id === "click") {
          return;
        }
        const on = wallet.active.includes(id);

        const applyLocalToggle = () => {
          setWallet((current) => {
            if (isPickaxe(id)) {
              if (on) {
                return {
                  ...current,
                  active: current.active.filter((item) => item !== id),
                  equippedToolCode: current.equippedToolCode === id ? null : current.equippedToolCode,
                };
              }
              return {
                ...current,
                active: [
                  ...current.active.filter((item) => !isPickaxe(item) && item !== "city_pickaxe"),
                  id,
                ],
                equippedToolCode: id,
              };
            }
            if (id === "auto" && on) {
              const flushed = accrueAuto(current, Date.now());
              return {
                ...flushed,
                active: flushed.active.filter((item) => item !== id),
                autoAt: Date.now(),
              };
            }
            return {
              ...current,
              active: on ? current.active.filter((item) => item !== id) : [...current.active, id],
              autoAt: id === "auto" ? Date.now() : current.autoAt,
            };
          });
        };

        if (online && session) {
          if (isPickaxe(id)) {
            const product = productForUpgrade(id);
            if (!product) {
              applyLocalToggle();
              return;
            }
            const previousActive = wallet.active;
            const previousEquipped = wallet.equippedToolCode;
            applyLocalToggle();
            void (on ? unequipTool(session.userId) : equipTool(session.userId, product.productId))
              .then((result) => {
                setWallet((current) => {
                  const equipped =
                    result.equippedToolCode === "city_pickaxe"
                      ? "city_pickaxe"
                      : result.equippedToolCode
                        ? upgradeForProduct(result.equippedToolCode)
                        : null;
                  let active = current.active.filter(
                    (item) => !isPickaxe(item) && item !== "city_pickaxe",
                  );
                  if (equipped) {
                    active = [...active, equipped];
                  }
                  return {
                    ...current,
                    active,
                    equippedToolCode: equipped,
                  };
                });
              })
              .catch(() => {
                // Equip/unequip rejected (e.g. tool not owned) — revert optimistic local state.
                setWallet((current) => ({
                  ...current,
                  active: previousActive,
                  equippedToolCode: previousEquipped,
                }));
              });
            return;
          }
          if (id === "auto") {
            applyLocalToggle();
            void (on
              ? uninstallMachine(session.userId, "basic_miner")
              : installMachine(session.userId, "basic_miner"))
              .then((result) => {
                setWallet((current) => ({
                  ...current,
                  coins: result.balance.credits,
                  resources: result.balance.resources,
                  active: result.installed
                    ? current.active.includes("auto")
                      ? current.active
                      : [...current.active, "auto"]
                    : current.active.filter((item) => item !== "auto"),
                  autoAt: Date.now(),
                }));
              })
              .catch(() => undefined);
            return;
          }
        }

        applyLocalToggle();
      },
      applyClickResult: (result) => {
        setWallet((current) => ({
          ...current,
          coins: result.balance.credits,
          resources: result.balance.resources,
        }));
      },
      rewardClick: (amount) => {
        setWallet((current) => {
          if (online) {
            // Online stones come only from server balance responses.
            return {
              ...current,
              quest: {
                ...current.quest,
                clicks: current.quest.clicks + 1,
              },
            };
          }
          return {
            ...current,
            coins: addStones(current.coins, amount),
            quest: {
              ...current.quest,
              clicks: current.quest.clicks + 1,
              earned: addStones(current.quest.earned, Math.max(0, amount)),
            },
          };
        });
      },
      advanceStone: () => {
        setWallet((current) => ({
          ...current,
          stoneIndex: current.stoneIndex + 1,
          blocksBroken: current.blocksBroken + 1,
        }));
      },
      replaceResources: (resources) => {
        setWallet((current) => ({ ...current, resources }));
      },
      applyBalance: (balance) => {
        setWallet((current) => ({
          ...current,
          coins: balance.credits,
          resources: balance.resources,
        }));
      },
      rewardMineLocal: (credits, resourceCode, amount) => {
        setWallet((current) => ({
          ...current,
          coins: addStones(current.coins, credits),
          resources: {
            ...current.resources,
            [resourceCode]: (current.resources[resourceCode] ?? 0) + amount,
          },
        }));
      },
      buyUpgrade: async (id) => {
        const level = wallet.upgrades[id];
        const price = nextPrice(id, level);
        if (price === null) {
          return "owned";
        }
        if (wallet.coins < price) {
          return "poor";
        }

        if (online && session) {
          const product = productForUpgrade(id, level);
          if (product) {
            try {
              const purchased = await purchaseItem(
                session.userId,
                product.productType,
                product.productId,
              );
              let inventory = await fetchInventory(session.userId);
              if (id === "auto") {
                await installMachine(session.userId, product.productId);
                inventory = await fetchInventory(session.userId);
              }
              setServerClickPower(Math.max(0.1, purchased.clickPower || 1));
              setWallet((current) =>
                applyInventory(
                  {
                    ...current,
                    coins: purchased.balance.credits,
                    resources: purchased.balance.resources,
                    quest: {
                      ...current.quest,
                      spent: addStones(current.quest.spent, purchased.price),
                      buys: current.quest.buys + 1,
                    },
                  },
                  inventory,
                  purchased.clickPower,
                ),
              );
              if (session) {
                void fetchChallenges(session.userId)
                  .then(setChallenges)
                  .catch(() => undefined);
              }
              return "ok";
            } catch (err) {
              const code = err instanceof BackendError ? err.code : "";
              if (code === "PRODUCT_ALREADY_OWNED") {
                try {
                  let inventory = await fetchInventory(session.userId);
                  if (id === "auto") {
                    await installMachine(session.userId, product.productId).catch(() => undefined);
                    inventory = await fetchInventory(session.userId);
                  }
                  const progress = await fetchProgress(session.userId);
                  setServerClickPower(Math.max(0.1, progress.clickPower || 1));
                  setWallet((current) =>
                    applyInventory(
                      {
                        ...current,
                        coins: progress.credits,
                        resources: progress.resources,
                      },
                      inventory,
                      progress.clickPower,
                    ),
                  );
                  return "ok";
                } catch {
                  return "poor";
                }
              }
              // Online purchases must stay on the server — no local ghost ownership.
              return "poor";
            }
          }
          // No backend product for this tier (e.g. tool already owned) — don't fake local upgrade.
          return "owned";
        }

        setWallet((current) => {
          const flushed = accrueAuto(current, Date.now());
          const currentLevel = flushed.upgrades[id];
          const currentPrice = nextPrice(id, currentLevel);
          if (currentPrice === null || flushed.coins < currentPrice) {
            return flushed;
          }
          const upgrades = { ...flushed.upgrades, [id]: currentLevel + 1 };
          let active = flushed.active;
          let equippedToolCode = flushed.equippedToolCode;
          if (currentLevel === 0) {
            if (isPickaxe(id)) {
              active = [...active.filter((item) => !isPickaxe(item)), id];
              equippedToolCode = id;
            } else if (!active.includes(id)) {
              active = [...active, id];
            }
          }
          return {
            ...flushed,
            coins: addStones(flushed.coins, -currentPrice),
            upgrades,
            owned: ownedIds(upgrades),
            active,
            equippedToolCode,
            autoAt: id === "auto" ? Date.now() : flushed.autoAt,
            quest: {
              ...flushed.quest,
              spent: addStones(flushed.quest.spent, currentPrice),
              buys: flushed.quest.buys + 1,
            },
          };
        });
        return "ok";
      },
      claimQuest: (index) => {
        const applyLocalClaim = () => {
          const def = QUESTS[index];
          if (!def) {
            return;
          }
          setWallet((current) => {
            if (current.quest.claimed.includes(index)) {
              return current;
            }
            return {
              ...current,
              coins: addStones(current.coins, def.reward),
              quest: {
                ...current.quest,
                claimed: [...current.quest.claimed, index],
              },
            };
          });
          setChallenges((current) => {
            if (!current || current.claimed.includes(index)) {
              return current;
            }
            return {
              ...current,
              claimed: [...current.claimed, index].sort((a, b) => a - b),
              items: current.items.filter((item) => item.index !== index),
            };
          });
        };

        if (online && session) {
          void claimChallenge(session.userId, index)
            .then((result) => {
              setChallenges(result.challenges);
              setWallet((current) => ({
                ...current,
                coins: result.balance.credits,
                resources: result.balance.resources,
                quest: {
                  ...current.quest,
                  claimed: Array.from(
                    new Set([...current.quest.claimed, ...result.challenges.claimed, index]),
                  ),
                },
              }));
            })
            .catch(() => {
              // Backend window may reject; still let the player collect locally.
              applyLocalClaim();
            });
          return;
        }

        const def = QUESTS[index];
        if (!def || wallet.quest.claimed.includes(index)) {
          return;
        }
        const snapshot = questSnapshot(
          wallet.quest,
          wallet.blocksBroken,
          wallet.stoneIndex,
          questPower(wallet.upgrades, wallet.active, wallet.equippedToolCode),
        );
        if (!questReady(snapshot, def)) {
          return;
        }
        applyLocalClaim();
      },
      buyPlot: (stonePrice, diamondPrice) => {
        if (stonePrice <= 0) {
          return "stone";
        }
        if (wallet.coins >= stonePrice) {
          setWallet((current) => {
            if (current.coins < stonePrice) {
              return current;
            }
            return {
              ...current,
              coins: addStones(current.coins, -stonePrice),
              quest: {
                ...current.quest,
                spent: addStones(current.quest.spent, stonePrice),
              },
            };
          });
          return "stone";
        }
        const diamonds = wallet.resources.diamond ?? 0;
        if (diamondPrice > 0 && diamonds >= diamondPrice) {
          setWallet((current) => {
            const have = current.resources.diamond ?? 0;
            if (have < diamondPrice) {
              return current;
            }
            return {
              ...current,
              resources: { ...current.resources, diamond: have - diamondPrice },
            };
          });
          return "diamond";
        }
        return "poor";
      },
      grantLocalStones: (amount) => {
        if (online || !(amount > 0)) {
          return;
        }
        setWallet((current) => ({
          ...current,
          coins: addStones(current.coins, amount),
          quest: {
            ...current.quest,
            earned: addStones(current.quest.earned, amount),
          },
        }));
      },
    }),
    [challenges, cityClickBonus, noteCityBonus, online, refreshInventory, serverClickPower, session, wallet],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet() {
  const value = useContext(WalletContext);
  if (!value) {
    throw new Error("useWallet must be used inside WalletProvider");
  }
  return value;
}
