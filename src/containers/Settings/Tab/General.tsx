import { invoke, path, shell } from "@tauri-apps/api";
import { t } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { useAppState } from "../../../states/app";
import { useGameLaunch } from "../../../states/gameLaunch";
import { useMessageBox } from "../../../states/messageModal";
import { GameChoice, useSettings } from "../../../states/settings";
import { ThemeColors } from "../../../constants/theme";
import { useTheme } from "../../../states/theme";
import {
  clearSampUserCache,
  detectInstalledSampVersion,
  prepareSelectedBottleSampFiles,
  uninstallSelectedBottleSampFiles,
} from "../../../utils/game";
import {
  fetchUpdateInfo,
  getSampVersionFromName,
  getSampVersionName,
} from "../../../utils/helpers";
import {
  buildSampVersionDropdownItems,
  LATEST_SAMP_VERSION,
} from "../../../utils/sampVersionMeta";
import { sc } from "../../../utils/sizeScaler";
import { stateStorage } from "../../../utils/stateStorage";
import { SAMPDLLVersions } from "../../../utils/types";
import {
  dotColor,
  MacosHealth,
  NativeGame,
  STATUS_GREEN,
  STATUS_ORANGE,
  tileStyleDefs,
  ToggleRow,
} from "./shared";

type DetectedVersion = Awaited<ReturnType<typeof detectInstalledSampVersion>>;

const DONE_DISPLAY_MS = 3000;
// How long the Re-check result stays up; the button is unclickable meanwhile
// so it can't be spammed.
const RECHECK_COOLDOWN_MS = 5000;

type RecheckPhase = "idle" | "checking" | "result";

// Toned-down solid action colours (the neon #3FB950 / #E5534B read too bright).
const ACTION_GREEN = "#3C9A54";
const ACTION_RED = "#C24B43";

const parseArmVersion = (v: string): number[] | null => {
  // beta < arm < plain stable, so a beta tag never out-ranks the matching stable arm tag
  const m = v.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-arm(-beta)?\.(\d+))?$/);
  if (!m) return null;
  const channel = m[5] === undefined ? 2 : m[4] ? 0 : 1;
  return [+m[1], +m[2], +m[3], channel, m[5] ? +m[5] : 0];
};
const isNewer = (remote: string, local: string): boolean => {
  const r = parseArmVersion(remote);
  const l = parseArmVersion(local);
  if (!r || !l) return false;
  for (let i = 0; i < r.length; i++) {
    if (r[i] > l[i]) return true;
    if (r[i] < l[i]) return false;
  }
  return false;
};

const BetaInfoButton = ({ theme }: { theme: ThemeColors }) => {
  const [visible, setVisible] = useState(false);
  return (
    <div
      style={{ position: "relative", display: "flex", alignItems: "center" }}
      // @ts-ignore
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
    >
      <View style={styles.betaInfoBtn}>
        <Text size={1} color="#FF9800" semibold>?</Text>
      </View>
      {visible && (
        <div
          style={{
            position: "absolute",
            // Open above the icon, anchored to its left edge so the box grows
            // rightward into the panel. `right: 0` grew it leftward off-screen
            // (the icon sits near the panel's left edge), which clipped it to
            // the window edge.
            bottom: sc(24),
            left: 0,
            borderRadius: sc(6),
            border: `1px solid ${theme.textPrimary}22`,
            backgroundColor: theme.itemBackgroundColor,
            boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
            padding: `${sc(9)}px ${sc(12)}px`,
            zIndex: 9999,
            width: sc(250),
            boxSizing: "border-box" as const,
            pointerEvents: "none",
            whiteSpace: "normal" as const,
            fontSize: sc(13),
            lineHeight: `${sc(18)}px`,
            color: theme.textPrimary as string,
            fontFamily: "Proxima Nova Regular",
          }}
        >
          Beta builds may contain bugs or incomplete features.
        </div>
      )}
    </div>
  );
};

// Settings → General: which game plays (Native, the default, or CrossOver),
// the native game's status, the SA-MP version, debug logging, launcher reset
// and version info. CrossOver's own status and switches are in the CrossOver
// tab, shown when CrossOver is the game.
const General = () => {
  const { theme } = useTheme();
  const {
    bottleName,
    sampVersion,
    setSampVersion,
    game,
    setGame,
    gtasaPath,
    debugMode,
    setDebugMode,
    debugDetailed,
    setDebugDetailed,
  } = useSettings();
  const { showMessageBox } = useMessageBox();
  const { updateInfo, nativeAppVersion, upstreamLauncherVersion } =
    useAppState();
  const sampInstalling = useGameLaunch((s) => s.sampInstalling);

  const [health, setHealth] = useState<MacosHealth | undefined>(undefined);
  const [native, setNative] = useState<NativeGame | undefined>(undefined);
  const [sampDetected, setSampDetected] = useState<DetectedVersion | undefined>(
    undefined
  );
  const [busy, setBusy] = useState(false);
  const [justDone, setJustDone] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [recheckPhase, setRecheckPhase] = useState<RecheckPhase>("idle");
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recheckResultTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const refresh = useCallback(() => {
    const nativeCheck = invoke<NativeGame>("get_native_game")
      .then(setNative)
      .catch(() => setNative(undefined));
    const bottleCheck = invoke<MacosHealth>("get_macos_health", { bottleName })
      .then(async (h) => {
        setHealth(h);
        if (h.game_exe && h.game_path) {
          try {
            setSampDetected(await detectInstalledSampVersion(h.game_path));
          } catch {
            setSampDetected("none");
          }
        } else {
          setSampDetected("none");
        }
      })
      .catch(() => {
        setHealth(undefined);
        setSampDetected(undefined);
      });
    return Promise.all([nativeCheck, bottleCheck]);
  }, [bottleName]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (sampVersion !== "custom") return;
    if (
      sampDetected &&
      sampDetected !== "none" &&
      sampDetected !== "custom"
    ) {
      setSampVersion(sampDetected as SAMPDLLVersions);
    } else if (sampDetected === undefined || sampDetected === "none") {
      setSampVersion(LATEST_SAMP_VERSION);
    }
  }, [sampVersion, sampDetected, setSampVersion]);

  useEffect(
    () => () => {
      if (doneTimer.current) clearTimeout(doneTimer.current);
      if (recheckResultTimer.current) clearTimeout(recheckResultTimer.current);
    },
    []
  );

  // Re-check reruns setup detection plus a quiet launcher update check, then
  // shows the outcome on the button for RECHECK_COOLDOWN_MS before it can be
  // pressed again.
  const handleRecheck = async () => {
    if (recheckPhase !== "idle") return;
    setRecheckPhase("checking");
    await Promise.all([refresh(), fetchUpdateInfo(false).catch(() => {})]);
    setRecheckPhase("result");
    recheckResultTimer.current = setTimeout(
      () => setRecheckPhase("idle"),
      RECHECK_COOLDOWN_MS
    );
  };

  const isNative = game !== "crossover";
  const gamePath = health?.game_exe ? health.game_path || "" : "";
  const installed =
    sampDetected !== undefined && sampDetected !== "none";

  const updateAvailable =
    updateInfo &&
    updateInfo.version &&
    isNewer(updateInfo.version, nativeAppVersion);
  const armMatch = nativeAppVersion.match(/^(.+?)-(arm(?:-beta)?\.\d+)$/);
  const macosVersion = armMatch ? armMatch[1] : nativeAppVersion;
  const armBuildTag = armMatch ? armMatch[2] : null;
  const isBetaBuild = !!armBuildTag && armBuildTag.includes("beta");
  const upstreamVersion = upstreamLauncherVersion || "—";

  const nativeLabel = t("settings_game_native", {
    defaultValue: "Native (default)",
  });
  const crossoverLabel = t("settings_game_crossover", {
    defaultValue: "CrossOver",
  });

  // Debug logs: the native game's (MacAndreas logs it) once it joins servers
  // itself, otherwise the CrossOver launch's <game>/omp-logs.
  const nativeJoins = isNative && !!native?.multiplayer;
  const revealLogs = async () => {
    const logs = nativeJoins
      ? `${await path.homeDir()}Library/Logs/MacAndreas`
      : `${gtasaPath}/omp-logs`;
    invoke("open_in_finder", { path: logs }).catch(() =>
      showMessageBox({
        title: t("settings_debug_no_logs_title", { defaultValue: "No logs yet" }),
        description: t("settings_debug_no_logs_desc", {
          defaultValue:
            "Enable debug logging and launch the game once to generate logs.",
        }),
        boxWidth: 380,
        buttons: [{ title: t("close"), onPress: () => {} }],
      })
    );
  };

  const finishInstall = () => {
    setJustDone(true);
    doneTimer.current = setTimeout(() => {
      setJustDone(false);
      refresh();
    }, DONE_DISPLAY_MS);
  };

  const installSamp = async () => {
    if (!gamePath || busy || justDone || sampInstalling) return;
    try {
      setBusy(true);
      const startedAt = Date.now();
      await prepareSelectedBottleSampFiles(gamePath);
      // Don't flip to "Installed" the instant the copy returns — keep the
      // spinner until the samp.dll is actually detectable on disk. Poll a few
      // times (fs writes can lag a moment) before trusting it.
      let v: DetectedVersion = "none";
      for (let i = 0; i < 12 && v === "none"; i++) {
        try {
          v = await detectInstalledSampVersion(gamePath);
        } catch {
          v = "none";
        }
        if (v === "none") await new Promise((r) => setTimeout(r, 300));
      }
      // Hold spinner for a minimum visible window — copy can return near-
      // instantly and a 50ms flicker reads as "did nothing happen?".
      const MIN_INSTALL_MS = 4000;
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_INSTALL_MS) {
        await new Promise((r) => setTimeout(r, MIN_INSTALL_MS - elapsed));
      }
      setSampDetected(v);
      setBusy(false);
      if (v !== "none") {
        finishInstall();
      } else {
        showMessageBox({
          title: t("samp_setup_failed_title"),
          description: t("settings_samp_verify_failed", {
            defaultValue:
              "Files were copied but no SA-MP version could be detected afterwards.",
          }),
          boxWidth: 420,
          buttons: [{ title: t("close"), onPress: () => {} }],
        });
      }
    } catch (error) {
      setBusy(false);
      refresh();
      showMessageBox({
        title: t("samp_setup_failed_title"),
        description: String(error),
        boxWidth: 420,
        buttons: [{ title: t("close"), onPress: () => {} }],
      });
    }
  };

  const handleUninstall = () => {
    if (!gamePath || uninstalling) return;
    showMessageBox({
      title: t("settings_danger_uninstall_confirm_title", {
        defaultValue: "Uninstall SA-MP?",
      }),
      description: t("settings_danger_uninstall_confirm_desc", {
        defaultValue:
          "Removes the SA-MP client files this launcher added and reverts changes to the game folder.",
      }),
      boxWidth: 420,
      buttons: [
        {
          title: t("settings_uninstall_confirm_btn", { defaultValue: "Uninstall" }),
          onPress: async () => {
            try {
              setUninstalling(true);
              await uninstallSelectedBottleSampFiles(gamePath);
            } catch (error) {
              showMessageBox({
                title: t("samp_uninstall_failed_title"),
                description: String(error),
                boxWidth: 420,
                buttons: [{ title: t("close"), onPress: () => {} }],
              });
            } finally {
              setUninstalling(false);
              refresh();
            }
          },
        },
        { title: t("cancel"), onPress: () => {} },
      ],
    });
  };

  const handleClearCache = async () => {
    if (clearingCache) return;
    try {
      setClearingCache(true);
      await clearSampUserCache();
      showMessageBox({
        title: t("settings_danger_cache_done_title", {
          defaultValue: "Cache cleared",
        }),
        description: t("settings_danger_cache_done_desc", {
          defaultValue:
            "SA-MP / open.mp config, chat logs, client settings and debug logs were removed.",
        }),
        boxWidth: 420,
        buttons: [{ title: t("close"), onPress: () => {} }],
      });
    } catch (error) {
      showMessageBox({
        title: t("settings_danger_cache_failed_title", {
          defaultValue: "Could not clear cache",
        }),
        description: String(error),
        boxWidth: 420,
        buttons: [{ title: t("close"), onPress: () => {} }],
      });
    } finally {
      setClearingCache(false);
    }
  };

  const handleReset = () => {
    showMessageBox({
      title: t("settings_danger_reset_confirm_title", {
        defaultValue: "Reset launcher?",
      }),
      description: t("settings_danger_reset_help_short", {
        defaultValue:
          "Wipes nickname, bottle, favorites and per-server overrides, then reloads.",
      }),
      boxWidth: 420,
      buttons: [
        {
          title: t("settings_danger_reset_confirm_btn", {
            defaultValue: "Reset",
          }),
          onPress: () => {
            stateStorage.clear();
            localStorage.clear();
            window.location.reload();
          },
        },
        { title: t("cancel"), onPress: () => {} },
      ],
    });
  };

  const detectedLabel =
    sampDetected === undefined
      ? "…"
      : sampDetected === "none"
      ? t("settings_status_samp_not_found", { defaultValue: "Not found" })
      : sampDetected === "custom"
      ? t("settings_samp_custom", { defaultValue: "Custom samp.dll" })
      : getSampVersionName(sampDetected as SAMPDLLVersions);

  // Pointing the dropdown at the version already in the game folder turns the
  // button into a disabled green "Already installed" chip rather than offering
  // a redundant reinstall.
  const selectedMatchesInstalled =
    installed &&
    sampDetected !== "custom" &&
    sampVersion !== "custom" &&
    sampVersion === sampDetected;

  const renderSampAction = () => {
    const running = busy || sampInstalling;

    if (running) {
      return (
        <View style={[styles.sampButton, { backgroundColor: ACTION_GREEN }]}>
          <View style={styles.btnRow}>
            <ActivityIndicator size="small" color="#FFFFFF" />
            <Text semibold color="#FFFFFF" size={1}>
              {t("settings_installing_samp_files", {
                defaultValue: "Installing…",
              })}
            </Text>
          </View>
        </View>
      );
    }

    if (justDone) {
      return (
        <View style={[styles.sampButton, { backgroundColor: "#4A4A4F" }]}>
          <Text semibold color="#FFFFFF" size={1}>
            {`✓  ${t("settings_samp_installed_done", { defaultValue: "Done" })}`}
          </Text>
        </View>
      );
    }

    // The picked version is already on disk → the slot becomes Uninstall
    // (no redundant disabled "Installed" button).
    if (selectedMatchesInstalled) {
      return (
        <TouchableOpacity
          disabled={uninstalling}
          onPress={handleUninstall}
          style={[styles.sampButton, { backgroundColor: ACTION_RED }]}
        >
          {uninstalling ? (
            <View style={styles.btnRow}>
              <ActivityIndicator size="small" color="#FFFFFF" />
              <Text semibold color="#FFFFFF" size={1}>
                {t("settings_danger_uninstalling", {
                  defaultValue: "Uninstalling…",
                })}
              </Text>
            </View>
          ) : (
            <View style={styles.btnRow}>
              <Icon svg image={images.icons.trash} size={sc(13)} color="#FFFFFF" />
              <Text semibold color="#FFFFFF" size={1}>
                {t("settings_uninstall_samp_files", { defaultValue: "Uninstall" })}
              </Text>
            </View>
          )}
        </TouchableOpacity>
      );
    }

    // Clean slot → Install; different version picked → Reinstall.
    return (
      <TouchableOpacity
        disabled={!gamePath}
        onPress={installSamp}
        style={[
          styles.sampButton,
          { backgroundColor: !gamePath ? "#666666" : ACTION_GREEN, opacity: !gamePath ? 0.65 : 1 },
        ]}
      >
        <Text semibold color="#FFFFFF" size={1}>
          {installed
            ? t("settings_reinstall_samp_files", { defaultValue: "Reinstall" })
            : t("settings_install_samp_files", { defaultValue: "Install" })}
        </Text>
      </TouchableOpacity>
    );
  };

  const renderRecheckButton = () => {
    if (recheckPhase === "result") {
      const tone = updateAvailable ? STATUS_ORANGE : STATUS_GREEN;
      return (
        <View
          style={[
            styles.statusChip,
            styles.chipRow,
            { backgroundColor: `${tone}1F`, borderColor: `${tone}66` },
          ]}
        >
          {updateAvailable ? (
            <>
              <Text size={1} semibold color={tone}>
                {t("settings_recheck_update", { defaultValue: "Update" })}
              </Text>
              <div
                title={t("settings_recheck_update_hint", {
                  defaultValue: "v{{v}} is available",
                  v: updateInfo?.version,
                })}
              >
                <View
                  style={[
                    styles.helpMarker,
                    { borderColor: `${tone}66`, backgroundColor: `${tone}20` },
                  ]}
                >
                  <Text size={1} semibold color={tone}>
                    ?
                  </Text>
                </View>
              </div>
            </>
          ) : (
            <>
              <Icon svg image={images.icons.check} size={sc(13)} color={tone} />
              <Text size={1} semibold color={tone}>
                {t("settings_recheck_up_to_date", {
                  defaultValue: "Up to date",
                })}
              </Text>
            </>
          )}
        </View>
      );
    }

    const checking = recheckPhase === "checking";
    return (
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
    );
  };

  // One line of the native game's status: a label (optional), a green/orange
  // dot, a value.
  const statusRow = (label: string, value: string, ok: boolean) => (
    <View key={label || value} style={styles.nativeRow}>
      {!!label && (
        <Text
          size={1}
          color={`${theme.textPrimary}88`}
          style={styles.nativeLabel}
        >
          {label}
        </Text>
      )}
      <View
        style={[
          styles.miniDot,
          { backgroundColor: ok ? STATUS_GREEN : STATUS_ORANGE },
        ]}
      />
      <Text
        size={1}
        color={theme.textPrimary}
        style={styles.nativeValue}
        numberOfLines={1}
        selectable
      >
        {value}
      </Text>
    </View>
  );

  const renderNativeStatus = () => {
    if (native === undefined) return null;
    if (!native.found) {
      return (
        <View style={styles.nativeRows}>
          {statusRow(
            "",
            t("settings_native_not_found", {
              defaultValue: "Not found: build it with MacAndreas",
            }),
            false
          )}
        </View>
      );
    }
    const stamp = native.stamp;
    let madeBy = t("settings_native_not_macandreas", {
      defaultValue: "Not made by MacAndreas",
    });
    if (stamp) {
      const version = stamp.macandreas
        ? `MacAndreas ${stamp.macandreas}`
        : stamp.built_with
        ? `MacAndreas (build ${stamp.built_with})`
        : "MacAndreas";
      const made = new Date(stamp.made);
      madeBy = stamp.made
        ? `${version} · ${
            isNaN(made.getTime())
              ? stamp.made
              : made.toLocaleDateString(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })
          }`
        : version;
    }
    return (
      <View style={styles.nativeRows}>
        {statusRow(
          t("settings_native_found", { defaultValue: "Found" }),
          native.path,
          true
        )}
        {statusRow(
          t("settings_native_made_by", { defaultValue: "Made by" }),
          madeBy,
          !!stamp
        )}
        {statusRow(
          t("settings_native_multiplayer", { defaultValue: "Multiplayer" }),
          native.multiplayer
            ? t("settings_native_mp_ready", { defaultValue: "Ready" })
            : t("settings_native_mp_not_yet", {
                defaultValue: "Not yet (plays through CrossOver)",
              }),
          native.multiplayer
        )}
      </View>
    );
  };

  const sampMeta = (() => {
    const installedSamp =
      sampDetected !== undefined &&
      sampDetected !== "none" &&
      sampDetected !== "custom"
        ? (sampDetected as SAMPDLLVersions)
        : undefined;
    return buildSampVersionDropdownItems(installedSamp);
  })();

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.sectionHeaderRow}>
        <Text semibold size={2} color={theme.textPrimary}>
          {t("settings_overview_status_title", { defaultValue: "Setup status" })}
        </Text>
        {renderRecheckButton()}
      </View>
      <View style={styles.tiles}>
        {/* ── Game ────────────────────────────────────────────────── */}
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
                    backgroundColor: isNative
                      ? dotColor(
                          !!native?.found && !!native.multiplayer,
                          native === undefined
                        )
                      : dotColor(
                          !!health?.crossover && !!gamePath,
                          health === undefined
                        ),
                  },
                ]}
              />
              <Text semibold size={2} color={theme.textPrimary}>
                {t("settings_game_title", { defaultValue: "Game" })}
              </Text>
            </View>
            <View style={styles.gameDropdown}>
              <ThemedDropdown
                value={isNative ? nativeLabel : crossoverLabel}
                items={[nativeLabel, crossoverLabel]}
                onChange={(v) =>
                  setGame((v === crossoverLabel ? "crossover" : "native") as GameChoice)
                }
              />
            </View>
          </View>
          {isNative ? (
            renderNativeStatus()
          ) : (
            <Text
              size={1}
              color={`${theme.textPrimary}88`}
              numberOfLines={2}
              style={styles.tileSub}
            >
              {t("settings_game_crossover_help", {
                defaultValue:
                  "GTA San Andreas in a CrossOver bottle (Wine). Its status and settings are in the CrossOver tab.",
              })}
            </Text>
          )}
        </View>

        {/* ── SA-MP ───────────────────────────────────────────────── */}
        <View
          style={[
            styles.tile,
            {
              borderColor: `${theme.textPrimary}14`,
              backgroundColor: theme.itemBackgroundColor,
              zIndex: 20,
            },
          ]}
        >
          <View style={styles.tileHead}>
            <View style={styles.tileHeadLeft}>
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: dotColor(
                      installed,
                      sampDetected === undefined || (isNative && !gamePath)
                    ),
                  },
                ]}
              />
              <Text semibold size={2} color={theme.textPrimary}>
                {t("settings_status_samp", { defaultValue: "SA-MP" })}
              </Text>
            </View>
            {installed ? (
              <View
                style={[
                  styles.pill,
                  { backgroundColor: "#3FB9501F", borderColor: "#3FB95066" },
                ]}
              >
                <Text size={1} semibold color="#3FB950">
                  {t("settings_samp_detected_pill", {
                    defaultValue: "{{v}} detected",
                    v: detectedLabel,
                  })}
                </Text>
              </View>
            ) : sampDetected !== undefined && !(isNative && !gamePath) ? (
              <View
                style={[
                  styles.pill,
                  { backgroundColor: "#E8912B1F", borderColor: "#E8912B66" },
                ]}
              >
                <Text size={1} semibold color="#E8912B">
                  {t("settings_status_samp_not_found", {
                    defaultValue: "Not found",
                  })}
                </Text>
              </View>
            ) : null}
          </View>
          {!installed && !gamePath && !isNative && (
            <Text
              size={1}
              color={`${theme.textPrimary}88`}
              numberOfLines={2}
              style={styles.tileSub}
            >
              {t("settings_samp_need_bottle", {
                defaultValue: "Link a bottle with GTA: SA first.",
              })}
            </Text>
          )}
          {(!!gamePath || isNative) && (
            <View style={[styles.tileBottom, styles.tileBottomRow]}>
              <View style={styles.tileBottomDropdown}>
                <ThemedDropdown
                  value={getSampVersionName(
                    sampVersion === "custom"
                      ? LATEST_SAMP_VERSION
                      : sampVersion
                  )}
                  items={sampMeta.items}
                  itemMeta={sampMeta.meta}
                  onChange={(name) =>
                    setSampVersion(getSampVersionFromName(name))
                  }
                  maxVisibleItems={5}
                />
              </View>
              {!!gamePath && installed && (
                <TouchableOpacity
                  disabled={clearingCache}
                  onPress={handleClearCache}
                  // Same red as Uninstall beside it: both remove files.
                  style={[styles.sampButton, { backgroundColor: ACTION_RED }]}
                >
                  <View style={styles.btnRow}>
                    {clearingCache ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Icon
                        svg
                        image={images.icons.broom}
                        size={sc(13)}
                        color="#FFFFFF"
                      />
                    )}
                    <Text size={1} semibold color="#FFFFFF">
                      {clearingCache
                        ? t("settings_danger_clearing_cache", {
                            defaultValue: "Clearing…",
                          })
                        : t("settings_danger_clear_cache_btn", {
                            defaultValue: "Clear cache",
                          })}
                    </Text>
                  </View>
                </TouchableOpacity>
              )}
              {!!gamePath && renderSampAction()}
            </View>
          )}
        </View>

        {/* ── Debug ───────────────────────────────────────────────── */}
        <View
          style={[
            styles.tile,
            styles.debugTile,
            {
              borderColor: `${theme.textPrimary}14`,
              backgroundColor: theme.itemBackgroundColor,
            },
          ]}
        >
          <ToggleRow
            label={t("settings_debug_label", { defaultValue: "Debug logging" })}
            help={
              isNative
                ? t("settings_debug_help_native", {
                    defaultValue:
                      "Starts the native game with -debug. Joins that play through CrossOver log to <game>/omp-logs/, one file per session.",
                  })
                : t("settings_debug_help", {
                    defaultValue:
                      "Logs each launch to <game>/omp-logs/, one file per session.",
                  })
            }
            value={debugMode}
            onChange={setDebugMode}
            trailing={
              debugMode && (nativeJoins || gtasaPath) ? (
                <Pressable
                  onPress={revealLogs}
                  style={({ hovered }: any) => [
                    styles.showLogsBtn,
                    {
                      borderColor: `${theme.primary}55`,
                      backgroundColor: hovered
                        ? `${theme.primary}22`
                        : `${theme.primary}12`,
                    },
                  ]}
                >
                  <Text size={1} semibold color={theme.primary}>
                    {t("settings_debug_show_logs", {
                      defaultValue: "Show logs",
                    })}
                  </Text>
                </Pressable>
              ) : null
            }
          />
          {debugMode && (
            <ToggleRow
              nested
              label={
                isNative
                  ? t("settings_debug_detailed_label_crossover", {
                      defaultValue: "Detailed debug (CrossOver only)",
                    })
                  : t("settings_debug_detailed_label", {
                      defaultValue: "Detailed debug",
                    })
              }
              help={t("settings_debug_detailed_help", {
                defaultValue:
                  "Traces everything — large files, slower game. For hard crashes only.",
              })}
              value={debugDetailed}
              onChange={setDebugDetailed}
            />
          )}
        </View>

        {/* ── open.mp Launcher (reset) ────────────────────────────── */}
        <View
          style={[
            styles.tile,
            {
              borderColor: `${theme.textPrimary}14`,
              backgroundColor: theme.itemBackgroundColor,
            },
          ]}
        >
          {/* Title + description on the left, button centred on the right. */}
          <View style={styles.tileHead}>
            <View style={styles.resetText}>
              <Text semibold size={2} color={theme.textPrimary}>
                {t("settings_reset_launcher_title", {
                  defaultValue: "open.mp Launcher",
                })}
              </Text>
              <Text
                size={1}
                color={`${theme.textPrimary}88`}
                numberOfLines={2}
                style={styles.resetSub}
              >
                {t("settings_danger_reset_help_short", {
                  defaultValue:
                    "Wipes nickname, bottle, favorites and per-server overrides, then reloads.",
                })}
              </Text>
            </View>
            <TouchableOpacity
              onPress={handleReset}
              style={[styles.sampButton, { backgroundColor: ACTION_RED }]}
            >
              <View style={styles.btnRow}>
                <Icon
                  svg
                  image={images.icons.reset}
                  size={sc(13)}
                  color="#FFFFFF"
                />
                <Text size={1} semibold color="#FFFFFF">
                  {t("settings_danger_reset_short", {
                    defaultValue: "Reset launcher data",
                  })}
                </Text>
              </View>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {updateAvailable && (
        <View
          style={[
            styles.updateBox,
            {
              borderColor: `${theme.primary}66`,
              backgroundColor: `${theme.primary}14`,
            },
          ]}
        >
          <View style={styles.updateText}>
            <Text semibold size={2} color={theme.primary}>
              {t("settings_overview_update_title", {
                defaultValue: "Update available",
              })}
            </Text>
            <Text
              size={1}
              color={`${theme.textPrimary}AA`}
              style={styles.updateSub}
            >
              {t("settings_overview_update_current", {
                defaultValue: "You: v{{cur}}  →  Latest: v{{next}}",
                cur: nativeAppVersion,
                next: updateInfo?.version,
              })}
            </Text>
          </View>
          <TouchableOpacity
            onPress={() => updateInfo && shell.open(updateInfo.download)}
            style={[styles.primaryButton, { backgroundColor: theme.primary }]}
          >
            <Text semibold size={2} color="#FFFFFF">
              {t("download")}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <View
        style={[
          styles.sectionDivider,
          { backgroundColor: `${theme.textPrimary}14` },
        ]}
      />

      <Text semibold size={2} color={theme.textPrimary}>
        {t("settings_overview_about_title", { defaultValue: "About" })}
      </Text>
      <View style={styles.aboutGrid}>
        <View style={styles.aboutCell}>
          <Text size={1} color={`${theme.textPrimary}88`}>
            {t("settings_overview_macos_version", {
              defaultValue: "macOS version",
            })}
          </Text>
          <View style={styles.aboutPillRow}>
            <View
              style={[
                styles.aboutPill,
                {
                  backgroundColor: `${theme.textPrimary}10`,
                  borderColor: `${theme.textPrimary}22`,
                },
              ]}
            >
              <Text size={1} semibold color={theme.textPrimary}>
                v{macosVersion}
              </Text>
            </View>
            {armBuildTag && (
              <View style={styles.betaPillRow}>
                <View
                  style={[
                    styles.aboutPill,
                    isBetaBuild
                      ? {
                          backgroundColor: "#FF980020",
                          borderColor: "#FF980066",
                        }
                      : {
                          backgroundColor: `${theme.textPrimary}10`,
                          borderColor: `${theme.textPrimary}22`,
                        },
                  ]}
                >
                  <Text
                    size={1}
                    semibold
                    color={isBetaBuild ? "#FF9800" : theme.textPrimary}
                  >
                    {armBuildTag}
                  </Text>
                </View>
                {isBetaBuild && <BetaInfoButton theme={theme} />}
              </View>
            )}
          </View>
        </View>
        <View style={styles.aboutCell}>
          <Text size={1} color={`${theme.textPrimary}88`}>
            {t("settings_overview_upstream_version", {
              defaultValue: "Upstream version",
            })}
          </Text>
          <View style={styles.aboutPillRow}>
            <View
              style={[
                styles.aboutPill,
                {
                  backgroundColor: `${theme.textPrimary}10`,
                  borderColor: `${theme.textPrimary}22`,
                },
              ]}
            >
              <Text size={1} semibold color={theme.textPrimary}>
                {upstreamVersion}
              </Text>
            </View>
            {updateAvailable && updateInfo?.version ? (
              <View
                style={[
                  styles.aboutPill,
                  {
                    backgroundColor: `${theme.primary}1F`,
                    borderColor: `${theme.primary}66`,
                  },
                ]}
              >
                <Text size={1} semibold color={theme.primary}>
                  {t("settings_overview_latest_label", {
                    defaultValue: "latest v{{v}}",
                    v: updateInfo.version,
                  })}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>

    </ScrollView>
  );
};

const styles = StyleSheet.create({
  ...tileStyleDefs,
  // The Game dropdown in the Game tile's header.
  gameDropdown: {
    width: sc(200),
  },
  nativeRows: {
    marginTop: sc(8),
    gap: sc(5),
  },
  nativeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(7),
  },
  nativeLabel: {
    width: sc(84),
  },
  nativeValue: {
    flex: 1,
    minWidth: 0,
  },
  miniDot: {
    width: sc(6),
    height: sc(6),
    borderRadius: sc(3),
  },
  debugTile: {
    gap: sc(8),
  },
  showLogsBtn: {
    paddingVertical: sc(4),
    paddingHorizontal: sc(10),
    borderRadius: sc(6),
    borderWidth: 1,
    // @ts-ignore
    cursor: "pointer",
  },
  sectionSub: {
    marginBottom: sc(2),
  },
  helpMarker: {
    width: sc(16),
    height: sc(16),
    borderRadius: sc(8),
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  tileBottomRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(8),
  },
  tileBottomDropdown: {
    flex: 1,
    minWidth: 0,
  },
  resetText: {
    flex: 1,
    minWidth: 0,
  },
  resetSub: {
    marginTop: sc(4),
    lineHeight: sc(15),
  },
  sampButton: {
    height: sc(34),
    borderRadius: sc(7),
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: sc(10),
  },
  btnRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(8),
  },
  updateBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(12),
    paddingVertical: sc(10),
    paddingHorizontal: sc(12),
    borderRadius: sc(10),
    borderWidth: 1,
  },
  updateText: {
    flex: 1,
  },
  updateSub: {
    marginTop: sc(2),
  },
  primaryButton: {
    height: sc(34),
    paddingHorizontal: sc(14),
    borderRadius: sc(8),
    justifyContent: "center",
    alignItems: "center",
  },
  sectionDivider: {
    height: 1,
    marginVertical: sc(4),
  },
  aboutGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: sc(10),
  },
  aboutCell: {
    flexGrow: 1,
    flexBasis: sc(120),
    minWidth: sc(120),
    paddingVertical: sc(6),
    gap: sc(4),
  },
  aboutPillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: sc(6),
  },
  aboutPill: {
    paddingVertical: sc(3),
    paddingHorizontal: sc(10),
    borderRadius: sc(6),
    borderWidth: 1,
    alignSelf: "flex-start",
  },
  betaPillRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(4),
  },
  betaInfoBtn: {
    width: sc(16),
    height: sc(16),
    borderRadius: sc(8),
    borderWidth: 1,
    borderColor: "#FF980066",
    backgroundColor: "#FF980020",
    alignItems: "center",
    justifyContent: "center",
    // @ts-ignore
    cursor: "default",
  },
});

export default General;
