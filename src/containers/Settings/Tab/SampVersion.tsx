import { t } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import Icon from "../../../components/Icon";
import Text from "../../../components/Text";
import ThemedDropdown from "../../../components/ThemedDropdown";
import { images } from "../../../constants/images";
import { useGameLaunch } from "../../../states/gameLaunch";
import { useMessageBox } from "../../../states/messageModal";
import { useSettings } from "../../../states/settings";
import { useTheme } from "../../../states/theme";
import {
  clearSampUserCache,
  detectInstalledSampVersion,
  prepareSelectedBottleSampFiles,
  uninstallSelectedBottleSampFiles,
} from "../../../utils/game";
import {
  getSampVersionFromName,
  getSampVersionName,
} from "../../../utils/helpers";
import {
  buildSampVersionDropdownItems,
  LATEST_SAMP_VERSION,
} from "../../../utils/sampVersionMeta";
import { sc } from "../../../utils/sizeScaler";
import { SAMPDLLVersions } from "../../../utils/types";
import {
  ACTION_GREEN,
  ACTION_RED,
  dotColor,
  STATUS_RED,
  tileStyleDefs,
} from "./shared";

type DetectedVersion = Awaited<ReturnType<typeof detectInstalledSampVersion>>;

const DONE_DISPLAY_MS = 3000;

// The SA-MP Version tile: which SA-MP is in the game folder, the version to
// use, and Install / Uninstall / Clear cache. On the CrossOver tab when the
// game is CrossOver, on General when it's Native (joins still play through
// the CrossOver bottle's game there).
const SampVersion = ({
  gamePath,
  isNative,
  recheck,
  needsDowngrade,
  zIndex,
}: {
  // The bottle's game folder: undefined while it's being looked up, empty
  // when there's no game.
  gamePath: string | undefined;
  isNative: boolean;
  // Changes when the tab's Re-check runs: look at the folder again.
  recheck: number;
  // The game exe isn't 1.0 US (Rockstar Games Launcher's or Steam's).
  needsDowngrade?: boolean;
  zIndex?: number;
}) => {
  const { theme } = useTheme();
  const { sampVersion, setSampVersion } = useSettings();
  const { showMessageBox } = useMessageBox();
  const sampInstalling = useGameLaunch((s) => s.sampInstalling);

  const [sampDetected, setSampDetected] = useState<DetectedVersion | undefined>(
    undefined
  );
  const [busy, setBusy] = useState(false);
  const [justDone, setJustDone] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const detect = useCallback(async () => {
    if (gamePath === undefined) {
      setSampDetected(undefined);
      return;
    }
    if (!gamePath) {
      setSampDetected("none");
      return;
    }
    try {
      setSampDetected(await detectInstalledSampVersion(gamePath));
    } catch {
      setSampDetected("none");
    }
  }, [gamePath]);

  useEffect(() => {
    detect();
  }, [detect, recheck]);

  useEffect(() => {
    if (sampVersion !== "custom") return;
    if (sampDetected && sampDetected !== "none" && sampDetected !== "custom") {
      setSampVersion(sampDetected as SAMPDLLVersions);
    } else if (sampDetected === undefined || sampDetected === "none") {
      setSampVersion(LATEST_SAMP_VERSION);
    }
  }, [sampVersion, sampDetected, setSampVersion]);

  useEffect(
    () => () => {
      if (doneTimer.current) clearTimeout(doneTimer.current);
    },
    []
  );

  const game = gamePath || "";
  const installed = sampDetected !== undefined && sampDetected !== "none";

  const finishInstall = () => {
    setJustDone(true);
    doneTimer.current = setTimeout(() => {
      setJustDone(false);
      detect();
    }, DONE_DISPLAY_MS);
  };

  const installSamp = async () => {
    if (!game || busy || justDone || sampInstalling) return;
    try {
      setBusy(true);
      const startedAt = Date.now();
      await prepareSelectedBottleSampFiles(game);
      // Don't flip to "Installed" the instant the copy returns — keep the
      // spinner until the samp.dll is actually detectable on disk. Poll a few
      // times (fs writes can lag a moment) before trusting it.
      let v: DetectedVersion = "none";
      for (let i = 0; i < 12 && v === "none"; i++) {
        try {
          v = await detectInstalledSampVersion(game);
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
      detect();
      showMessageBox({
        title: t("samp_setup_failed_title"),
        description: String(error),
        boxWidth: 420,
        buttons: [{ title: t("close"), onPress: () => {} }],
      });
    }
  };

  const handleUninstall = () => {
    if (!game || uninstalling) return;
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
          title: t("settings_uninstall_confirm_btn", {
            defaultValue: "Uninstall",
          }),
          onPress: async () => {
            try {
              setUninstalling(true);
              await uninstallSelectedBottleSampFiles(game);
            } catch (error) {
              showMessageBox({
                title: t("samp_uninstall_failed_title"),
                description: String(error),
                boxWidth: 420,
                buttons: [{ title: t("close"), onPress: () => {} }],
              });
            } finally {
              setUninstalling(false);
              detect();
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
              <Icon
                svg
                image={images.icons.trash}
                size={sc(13)}
                color="#FFFFFF"
              />
              <Text semibold color="#FFFFFF" size={1}>
                {t("settings_uninstall_samp_files", {
                  defaultValue: "Uninstall",
                })}
              </Text>
            </View>
          )}
        </TouchableOpacity>
      );
    }

    // Clean slot → Install; different version picked → Reinstall.
    return (
      <TouchableOpacity
        disabled={!game}
        onPress={installSamp}
        style={[
          styles.sampButton,
          {
            backgroundColor: !game ? "#666666" : ACTION_GREEN,
            opacity: !game ? 0.65 : 1,
          },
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

  const sampMeta = (() => {
    const installedSamp =
      sampDetected !== undefined &&
      sampDetected !== "none" &&
      sampDetected !== "custom"
        ? (sampDetected as SAMPDLLVersions)
        : undefined;
    return buildSampVersionDropdownItems(installedSamp);
  })();

  // Native with no game in a bottle: nothing to say about SA-MP yet.
  const pending = sampDetected === undefined || (isNative && !game);
  const pill =
    needsDowngrade && !!game
      ? {
          tone: STATUS_RED,
          label: t("settings_status_needs_downgrade", {
            defaultValue: "Needs downgrade",
          }),
        }
      : installed
        ? {
            tone: "#3FB950",
            label: t("settings_samp_detected_pill", {
              defaultValue: "{{v}} detected",
              v: detectedLabel,
            }),
          }
        : !pending
          ? {
              tone: "#E8912B",
              label: t("settings_status_samp_not_found", {
                defaultValue: "Not found",
              }),
            }
          : null;

  return (
    <View
      style={[
        styles.tile,
        {
          borderColor: `${theme.textPrimary}14`,
          backgroundColor: theme.itemBackgroundColor,
          zIndex,
        },
      ]}
    >
      <View style={styles.tileHead}>
        <View style={styles.tileText}>
          <View style={styles.tileHeadLeft}>
            <View
              style={[
                styles.dot,
                {
                  backgroundColor:
                    needsDowngrade && !!game
                      ? STATUS_RED
                      : dotColor(installed, pending),
                },
              ]}
            />
            <Text semibold size={2} color={theme.textPrimary}>
              {t("samp_version", { defaultValue: "SA-MP Version" })}
            </Text>
          </View>
          {!installed && !game && !isNative && (
            <Text
              size={1}
              color={`${theme.textPrimary}88`}
              numberOfLines={2}
              style={styles.tileTextSub}
            >
              {t("settings_samp_need_bottle", {
                defaultValue: "Link a bottle with GTA: SA first.",
              })}
            </Text>
          )}
        </View>
        {pill && (
          <View
            style={[
              styles.pill,
              {
                backgroundColor: `${pill.tone}1F`,
                borderColor: `${pill.tone}66`,
              },
            ]}
          >
            <Text size={1} semibold color={pill.tone} numberOfLines={1}>
              {pill.label}
            </Text>
          </View>
        )}
      </View>
      {(!!game || isNative) && (
        <View style={[styles.tileBottom, styles.tileBottomRow]}>
          <View style={styles.tileBottomDropdown}>
            <ThemedDropdown
              value={getSampVersionName(
                sampVersion === "custom" ? LATEST_SAMP_VERSION : sampVersion
              )}
              items={sampMeta.items}
              itemMeta={sampMeta.meta}
              onChange={(name) => setSampVersion(getSampVersionFromName(name))}
              maxVisibleItems={5}
            />
          </View>
          {!!game && installed && (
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
          {!!game && renderSampAction()}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  ...tileStyleDefs,
});

export default SampVersion;
