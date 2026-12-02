import { invoke, path, shell } from "@tauri-apps/api";
import { t } from "i18next";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import Icon from "../../../components/Icon";
import Text from "../../../components/Text";
import ThemedDropdown from "../../../components/ThemedDropdown";
import { images } from "../../../constants/images";
import { useMessageBox } from "../../../states/messageModal";
import { useSettings } from "../../../states/settings";
import { useTheme } from "../../../states/theme";
import { CROSSOVER_URL } from "../../../utils/game";
import { sc } from "../../../utils/sizeScaler";
import SampVersion from "./SampVersion";
import {
  CHIP_HEIGHT,
  dotColor,
  GameExeEdition,
  MacosHealth,
  needsDowngrade,
  STATUS_ORANGE,
  STATUS_RED,
  tileStyleDefs,
  ToggleRow,
} from "./shared";

// GTA SA Open Downgrader (xxanqw, MIT): takes Steam's and the Rockstar Games
// Launcher's GTA San Andreas to 1.0 US, which SA-MP and open.mp need.
const DOWNGRADER_URL = "https://github.com/xxanqw/gtasa-open-downgrader";

// Settings → CrossOver, shown when General → Game is CrossOver: CrossOver and
// bottle status, the SA-MP version, auto-retry, and the Wine fixes (Beta).
const CrossOver = () => {
  const { theme } = useTheme();
  const { showMessageBox } = useMessageBox();
  const {
    bottleName,
    setBottleName,
    customGameExe,
    autoRetry,
    setAutoRetry,
    textFix,
    setTextFix,
    windowedMode,
    setWindowedMode,
  } = useSettings();

  const [health, setHealth] = useState<MacosHealth | undefined>(undefined);
  const [edition, setEdition] = useState<GameExeEdition | undefined>(undefined);
  const [bottles, setBottles] = useState<string[]>([]);
  const [autoBottle, setAutoBottle] = useState("");
  const [checking, setChecking] = useState(false);
  // Bumped by Re-check: the SA-MP Version tile looks at the folder again.
  const [recheckCount, setRecheckCount] = useState(0);

  // The bottle's status, then which GTA San Andreas its exe is. The exe is
  // hashed only the first time it's seen (identify_game_exe caches it by
  // path, size and date), so this is cheap on later visits.
  const refresh = useCallback(
    () =>
      invoke<MacosHealth>("get_macos_health", { bottleName, customGameExe })
        .then(async (h) => {
          setHealth(h);
          setEdition(
            h.game_exe && h.game_path
              ? await invoke<GameExeEdition>("identify_game_exe", {
                  gamePath: h.game_path,
                  customGameExe,
                }).catch(() => undefined)
              : undefined
          );
        })
        .catch(() => {
          setHealth(undefined);
          setEdition(undefined);
        }),
    [bottleName, customGameExe]
  );

  const loadBottles = useCallback(
    () =>
      Promise.all([
        invoke<string[]>("list_bottles")
          .then(setBottles)
          .catch(() => setBottles([])),
        invoke<MacosHealth>("get_macos_health", {
          bottleName: "",
          customGameExe,
        })
          .then((h) => setAutoBottle(h.bottle))
          .catch(() => setAutoBottle("")),
      ]),
    [customGameExe]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    loadBottles();
  }, [loadBottles]);

  const handleRecheck = async () => {
    if (checking) return;
    setChecking(true);
    setRecheckCount((n) => n + 1);
    await Promise.all([refresh(), loadBottles()]);
    setChecking(false);
  };

  const crossoverOk = !!health?.crossover;
  const gamePath = health?.game_exe ? health.game_path || "" : "";
  const activeBottle = bottleName || health?.bottle || "";
  const downgrade = !!gamePath && needsDowngrade(edition);
  const bottleOk = crossoverOk && !!gamePath && !downgrade;

  const autoLabel = autoBottle
    ? `${t("settings_bottle_auto_short", { defaultValue: "Auto" })} · ${autoBottle}`
    : t("settings_bottle_auto_detect");
  const visibleBottles = bottles.filter(
    (b) => b !== autoBottle || b === bottleName
  );

  const openBottleInFinder = async () => {
    if (!activeBottle) return;
    try {
      const home = await path.homeDir();
      await invoke("open_in_finder", {
        path: `${home}Library/Application Support/CrossOver/Bottles/${activeBottle}`,
      });
    } catch (error) {
      showMessageBox({
        title: t("settings_open_bottle_in_finder"),
        description: String(error),
        boxWidth: 420,
        buttons: [{ title: t("close"), onPress: () => {} }],
      });
    }
  };

  // The game exe isn't 1.0 US: an error for the Rockstar Games Launcher's and
  // Steam's (they need a downgrade), a softer warning for one SA-MP doesn't
  // know.
  const renderExeAlert = () => {
    if (!crossoverOk || !gamePath || !edition) return null;
    if (edition.kind !== "unknown" && !downgrade) return null;
    const tone = downgrade ? STATUS_RED : STATUS_ORANGE;
    return (
      <View
        style={[
          styles.exeAlert,
          { backgroundColor: `${tone}14`, borderColor: `${tone}55` },
        ]}
      >
        <Icon svg image={images.icons.warning} size={sc(14)} color={tone} />
        <View style={styles.exeAlertText}>
          <Text size={1} color={tone} selectable style={styles.exeAlertLine}>
            {downgrade
              ? t("settings_exe_needs_downgrade", {
                  defaultValue:
                    "This GTA San Andreas is the {{store}} version ({{version}}). SA-MP and open.mp need version 1.0: downgrade it first.",
                  store:
                    edition.kind === "steam"
                      ? "Steam"
                      : "Rockstar Games Launcher",
                  version: edition.version,
                })
              : t("settings_exe_unknown", {
                  defaultValue: "This {{exe}} isn't one SA-MP knows (1.0 US).",
                  exe: edition.exe,
                })}
          </Text>
          {downgrade && (
            <Pressable
              onPress={() => shell.open(DOWNGRADER_URL)}
              style={styles.exeAlertLink}
            >
              <Text size={1} semibold color={tone}>
                {t("settings_exe_downgrader_link", {
                  defaultValue: "GTA SA Open Downgrader",
                })}
              </Text>
              <Icon svg image={images.icons.external} size={sc(10)} color={tone} />
            </Pressable>
          )}
        </View>
      </View>
    );
  };

  const divider = (
    <View
      style={[styles.divider, { backgroundColor: `${theme.textPrimary}14` }]}
    />
  );

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
    >
      {/* The tab's two section headers (this and Wine fixes) match: an icon,
          the title a size up from the cards' titles. */}
      <View style={styles.sectionHeaderRow}>
        <View style={styles.sectionTitle}>
          <Icon
            svg
            image={images.icons.crossover}
            size={sc(16)}
            color={theme.textPrimary}
          />
          <Text semibold size={3} color={theme.textPrimary}>
            {t("settings_crossover_status_title", {
              defaultValue: "CrossOver status",
            })}
          </Text>
        </View>
        <TouchableOpacity
          disabled={checking}
          onPress={handleRecheck}
          style={[
            styles.statusChip,
            styles.chipRow,
            {
              borderColor: `${theme.textPrimary}24`,
              opacity: checking ? 0.7 : 1,
            },
          ]}
        >
          {checking ? (
            <ActivityIndicator size="small" color={theme.textPrimary} />
          ) : (
            <Icon
              svg
              image={images.icons.recheck}
              size={sc(13)}
              color={theme.textPrimary}
            />
          )}
          <Text size={1} semibold color={theme.textPrimary}>
            {checking
              ? t("settings_recheck_checking", { defaultValue: "Checking…" })
              : t("settings_health_recheck")}
          </Text>
        </TouchableOpacity>
      </View>
      <View style={styles.tiles}>
        {/* ── CrossOver ───────────────────────────────────────────── */}
        <View
          style={[
            styles.tile,
            {
              borderColor: `${theme.textPrimary}14`,
              backgroundColor: theme.itemBackgroundColor,
              zIndex: 10,
            },
          ]}
        >
          <View style={styles.tileHead}>
            <View style={styles.tileHeadLeft}>
              <View
                style={[
                  styles.dot,
                  { backgroundColor: dotColor(crossoverOk, health === undefined) },
                ]}
              />
              <Text semibold size={2} color={theme.textPrimary}>
                {t("settings_status_crossover", { defaultValue: "CrossOver" })}
              </Text>
            </View>
            {crossoverOk ? (
              <View
                style={[
                  styles.pill,
                  { backgroundColor: "#3FB9501F", borderColor: "#3FB95066" },
                ]}
              >
                <Text size={1} semibold color="#3FB950">
                  {t("settings_status_crossover_detected", {
                    defaultValue: "Detected",
                  })}
                </Text>
              </View>
            ) : (
              <TouchableOpacity
                onPress={() => shell.open(CROSSOVER_URL)}
                style={[
                  styles.actionButton,
                  { backgroundColor: "#E8912B1F", borderColor: "#E8912B66" },
                ]}
              >
                <Text size={1} semibold color="#E8912B">
                  {t("settings_get_crossover", {
                    defaultValue: "Get CrossOver",
                  })}
                </Text>
                <Icon
                  svg
                  image={images.icons.external}
                  size={sc(10)}
                  color="#E8912B"
                />
              </TouchableOpacity>
            )}
          </View>
          <View style={styles.tileSpacer} />
        </View>

        {/* ── Bottle ──────────────────────────────────────────────── */}
        <View
          style={[
            styles.tile,
            {
              borderColor: `${theme.textPrimary}14`,
              backgroundColor: theme.itemBackgroundColor,
              zIndex: 30,
            },
          ]}
        >
          <View style={styles.tileHead}>
            <View style={styles.tileHeadLeft}>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: downgrade
                      ? STATUS_RED
                      : dotColor(bottleOk, health === undefined),
                  },
                ]}
              />
              <Text semibold size={2} color={theme.textPrimary}>
                {t("settings_status_bottle", { defaultValue: "Bottle" })}
              </Text>
            </View>
            {crossoverOk && (
              <View style={styles.tileHeadRight}>
                <TouchableOpacity
                  disabled={!activeBottle}
                  onPress={openBottleInFinder}
                  style={[
                    styles.finderButton,
                    {
                      backgroundColor: activeBottle
                        ? `${theme.primary}1F`
                        : `${theme.textPrimary}10`,
                      borderColor: activeBottle
                        ? `${theme.primary}66`
                        : `${theme.textPrimary}22`,
                      opacity: activeBottle ? 1 : 0.6,
                    },
                  ]}
                >
                  <Text
                    size={1}
                    semibold
                    color={activeBottle ? theme.primary : `${theme.textPrimary}88`}
                    numberOfLines={1}
                  >
                    {t("settings_show_in_finder", {
                      defaultValue: "Show in Finder",
                    })}
                  </Text>
                </TouchableOpacity>
                <View
                  style={[
                    styles.pill,
                    downgrade
                      ? { backgroundColor: `${STATUS_RED}1F`, borderColor: `${STATUS_RED}66` }
                      : gamePath
                      ? { backgroundColor: "#3FB9501F", borderColor: "#3FB95066" }
                      : { backgroundColor: "#E8912B1F", borderColor: "#E8912B66" },
                  ]}
                >
                  <Text
                    size={1}
                    semibold
                    color={downgrade ? STATUS_RED : gamePath ? "#3FB950" : "#E8912B"}
                    numberOfLines={1}
                  >
                    {downgrade
                      ? t("settings_status_needs_downgrade", {
                          defaultValue: "Needs downgrade",
                        })
                      : gamePath
                      ? health?.rockstar_launcher
                        ? t("settings_status_rgl_detected", {
                            defaultValue: "Rockstar Launcher detected",
                          })
                        : t("settings_status_game_detected", {
                            defaultValue: "GTA: SA detected",
                          })
                      : t("settings_status_game_not_found", {
                          defaultValue: "Game not found",
                        })}
                  </Text>
                </View>
              </View>
            )}
          </View>
          {!crossoverOk && (
            <Text
              size={1}
              color={`${theme.textPrimary}88`}
              numberOfLines={2}
              selectable
              style={styles.tileSub}
            >
              {t("settings_bottle_need_crossover", {
                defaultValue: "Install CrossOver first.",
              })}
            </Text>
          )}
          {crossoverOk && (
            <View style={styles.tileBottom}>
              <ThemedDropdown
                value={bottleName.length === 0 ? autoLabel : bottleName}
                items={[autoLabel, ...visibleBottles]}
                onChange={(v) => setBottleName(v === autoLabel ? "" : v)}
                maxVisibleItems={4}
              />
            </View>
          )}
          {renderExeAlert()}
        </View>

        {/* ── SA-MP Version: part of the bottle's setup ─────────────── */}
        <SampVersion
          gamePath={health === undefined ? undefined : gamePath}
          isNative={false}
          recheck={recheckCount}
          needsDowngrade={downgrade}
          zIndex={20}
        />

        {/* ── Auto-retry ──────────────────────────────────────────── */}
        <View
          style={[
            styles.tile,
            {
              borderColor: `${theme.textPrimary}14`,
              backgroundColor: theme.itemBackgroundColor,
            },
          ]}
        >
          <ToggleRow
            label={t("settings_auto_retry_label", {
              defaultValue: "Auto-retry after a crash",
            })}
            help={t("settings_auto_retry_brief", {
              defaultValue:
                "If the game crashes while it opens, try again (up to 3 times).",
            })}
            value={autoRetry}
            onChange={setAutoRetry}
          />
        </View>
      </View>

      {divider}

      {/* ── Wine fixes ────────────────────────────────────────────── */}
      <View style={styles.sectionHeaderRow}>
        <View style={styles.sectionTitle}>
          <Icon
            svg
            image={images.icons.wrench}
            size={sc(16)}
            color={theme.textPrimary}
          />
          <Text semibold size={3} color={theme.textPrimary}>
            {t("settings_crossover_beta_title", { defaultValue: "Wine fixes" })}
          </Text>
          <View style={styles.betaPill}>
            <Text size={1} semibold color="#FF9800">
              {t("settings_tab_beta", { defaultValue: "Beta" })}
            </Text>
          </View>
        </View>
      </View>
      <View
        style={[
          styles.tile,
          {
            borderColor: `${theme.textPrimary}14`,
            backgroundColor: theme.itemBackgroundColor,
          },
        ]}
      >
        <ToggleRow
          label={t("settings_text_fix_label", { defaultValue: "Text fix" })}
          help={t("settings_text_fix_brief", {
            defaultValue: "Smooth, sharp chat and dialog text.",
          })}
          value={textFix}
          onChange={setTextFix}
        />
        {divider}
        <ToggleRow
          label={t("settings_windowed_mode_label", {
            defaultValue: "Windowed mode",
          })}
          help={t("settings_windowed_mode_brief", {
            defaultValue:
              "Plays in a window you can resize. Full screen is unstable in CrossOver.",
          })}
          value={windowedMode}
          onChange={setWindowedMode}
        />
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  ...tileStyleDefs,
  // A section header's icon, title and badge; as tall as the Re-check button
  // so both header rows have the same height.
  sectionTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(8),
    minHeight: CHIP_HEIGHT,
  },
  betaPill: {
    paddingVertical: sc(1),
    paddingHorizontal: sc(7),
    borderRadius: sc(5),
    borderWidth: 1,
    borderColor: "#FF980066",
    backgroundColor: "#FF980020",
  },
  exeAlert: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: sc(8),
    marginTop: sc(8),
    paddingVertical: sc(8),
    paddingHorizontal: sc(10),
    borderRadius: sc(8),
    borderWidth: 1,
  },
  exeAlertText: {
    flex: 1,
    minWidth: 0,
    gap: sc(4),
  },
  exeAlertLine: {
    lineHeight: sc(16),
  },
  exeAlertLink: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: sc(4),
    // @ts-ignore
    cursor: "pointer",
  },
});

export default CrossOver;
