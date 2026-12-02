import { invoke, path, shell } from "@tauri-apps/api";
import { t } from "i18next";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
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
import { dotColor, MacosHealth, tileStyleDefs, ToggleRow } from "./shared";

// Settings → CrossOver, shown when General → Game is CrossOver: CrossOver and
// bottle status, auto-retry, and the Wine-specific fixes (formerly Beta).
const CrossOver = () => {
  const { theme } = useTheme();
  const { showMessageBox } = useMessageBox();
  const {
    bottleName,
    setBottleName,
    autoRetry,
    setAutoRetry,
    audioFix,
    setAudioFix,
    renderFix,
    setRenderFix,
    textFix,
    setTextFix,
    windowedMode,
    setWindowedMode,
  } = useSettings();

  const [health, setHealth] = useState<MacosHealth | undefined>(undefined);
  const [bottles, setBottles] = useState<string[]>([]);
  const [autoBottle, setAutoBottle] = useState("");
  const [checking, setChecking] = useState(false);

  const refresh = useCallback(
    () =>
      invoke<MacosHealth>("get_macos_health", { bottleName })
        .then(setHealth)
        .catch(() => setHealth(undefined)),
    [bottleName]
  );

  const loadBottles = useCallback(
    () =>
      Promise.all([
        invoke<string[]>("list_bottles")
          .then(setBottles)
          .catch(() => setBottles([])),
        invoke<MacosHealth>("get_macos_health", { bottleName: "" })
          .then((h) => setAutoBottle(h.bottle))
          .catch(() => setAutoBottle("")),
      ]),
    []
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
    await Promise.all([refresh(), loadBottles()]);
    setChecking(false);
  };

  const crossoverOk = !!health?.crossover;
  const gamePath = health?.game_exe ? health.game_path || "" : "";
  const activeBottle = bottleName || health?.bottle || "";
  const bottleOk = crossoverOk && !!gamePath;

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
      <View style={styles.sectionHeaderRow}>
        <Text semibold size={2} color={theme.textPrimary}>
          {t("settings_crossover_status_title", {
            defaultValue: "CrossOver status",
          })}
        </Text>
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
                  { backgroundColor: dotColor(bottleOk, health === undefined) },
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
                    gamePath
                      ? { backgroundColor: "#3FB9501F", borderColor: "#3FB95066" }
                      : { backgroundColor: "#E8912B1F", borderColor: "#E8912B66" },
                  ]}
                >
                  <Text
                    size={1}
                    semibold
                    color={gamePath ? "#3FB950" : "#E8912B"}
                    numberOfLines={1}
                  >
                    {gamePath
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
        </View>

      </View>

      {divider}

      <ToggleRow
        label={t("settings_auto_retry_label", {
          defaultValue: "Auto-retry after a crash",
        })}
        help={t("settings_auto_retry_help", {
          defaultValue:
            "If the game crashes while it's opening, the launcher opens it again (up to 3 times) and shows \"Auto-retrying to open the game after a crash\". Off: you're told it failed instead.",
        })}
        value={autoRetry}
        onChange={setAutoRetry}
      />

      {divider}

      <View style={styles.betaHead}>
        <Text semibold size={2} color={theme.textPrimary}>
          {t("settings_crossover_beta_title", { defaultValue: "Wine fixes" })}
        </Text>
        <View style={styles.betaPill}>
          <Text size={1} semibold color="#FF9800">
            {t("settings_tab_beta", { defaultValue: "Beta" })}
          </Text>
        </View>
      </View>
      <Text
        size={1}
        color={`${theme.textPrimary}88`}
        style={styles.sectionSub}
        numberOfLines={0}
      >
        {t("settings_beta_intro", {
          defaultValue:
            "Experimental tools. They change how the game launches and may affect performance — leave the defaults unless you're troubleshooting.",
        })}
      </Text>

      <ToggleRow
        label={t("settings_audio_fix_label", { defaultValue: "Audio fix" })}
        help={t("settings_audio_fix_help", {
          defaultValue:
            "Pins a safe audio format and, on launch, explains how to dodge the macOS/CrossOver audio crash (switch output device or lower in-game audio). Off reverts to Wine default.",
        })}
        value={audioFix}
        onChange={setAudioFix}
      />

      {divider}

      <ToggleRow
        label={t("settings_render_fix_label", { defaultValue: "Render fix" })}
        help={t("settings_render_fix_help", {
          defaultValue:
            "Steers GTA's renderer off the CrossOver texture-crash path (backbuffer offscreen mode, no command-stream threading). Disable only if you see graphical glitches. Off reverts to Wine default.",
        })}
        value={renderFix}
        onChange={setRenderFix}
      />

      {divider}

      <ToggleRow
        label={t("settings_text_fix_label", { defaultValue: "Text fix" })}
        help={t("settings_text_fix_help", {
          defaultValue:
            "Smooths SA-MP chat, dialog and on-screen text: turns on ClearType font smoothing (the Windows default) in the bottle and uses Microsoft's d3dx9 when present. Off reverts to Wine's defaults.",
        })}
        value={textFix}
        onChange={setTextFix}
      />

      {divider}

      <ToggleRow
        label={t("settings_windowed_mode_label", {
          defaultValue: "Windowed mode",
        })}
        help={t("settings_windowed_mode_help", {
          defaultValue:
            "Runs the game in a normal window with a border instead of true fullscreen, which is unstable under CrossOver. Resize it as you like; the size is remembered.",
        })}
        value={windowedMode}
        onChange={setWindowedMode}
      />
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  ...tileStyleDefs,
  betaHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(8),
  },
  betaPill: {
    paddingVertical: sc(1),
    paddingHorizontal: sc(7),
    borderRadius: sc(5),
    borderWidth: 1,
    borderColor: "#FF980066",
    backgroundColor: "#FF980020",
  },
});

export default CrossOver;
