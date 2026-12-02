import { invoke } from "@tauri-apps/api";
import { getVersion } from "@tauri-apps/api/app";
import { t } from "i18next";
import {
  appWindow,
  LogicalPosition,
  type PhysicalSize,
} from "@tauri-apps/api/window";
import {
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { StyleSheet, View } from "react-native";
import { DEBUG_MODE, IN_GAME, IN_GAME_PROCESS_ID } from "./constants/app";
import LaunchOverlay from "./containers/LaunchOverlay";
import { useIsWine, useWineCursorReset } from "./hooks/wine";
import WindowTitleBar from "./containers/WindowTitleBar";
import { changeLanguage } from "./locales";
import { useFeedback } from "./states/feedback";
import { useGenericPersistentState } from "./states/genericStates";
import { useMessageBox } from "./states/messageModal";
import { useNotification } from "./states/notification";
import { usePersistentServers } from "./states/servers";
import { useSettings } from "./states/settings";
import { useTheme } from "./states/theme";
import { debounce, throttle } from "./utils/debounce";
import {
  getSelectedBottleGamePath,
  prepareSelectedBottleSampFiles,
} from "./utils/game";
import {
  checkIfProcessAlive,
  fetchServers,
  fetchUpdateInfo,
  generateLanguageFilters,
} from "./utils/helpers";
import { Log } from "./utils/logger";
import PerformanceMonitor from "./utils/performance";
import { PING_TIMEOUT_VALUE } from "./utils/query";
import { ensureResources } from "./utils/resources";
import { sc } from "./utils/sizeScaler";
import {
  telemetrySessionStart,
  telemetrySessionEnd,
  telemetryDailyTick,
  telemetryReportListSize,
} from "./utils/telemetry";

// Lazy load heavy components for better initial load time
const MainView = lazy(() => import("./containers/MainBody"));
const NavBar = lazy(() => import("./containers/NavBar"));
const AddThirdPartyServerModal = lazy(
  () => import("./containers/AddThirdPartyServer")
);
const ExternalServerHandler = lazy(
  () => import("./containers/ExternalServerHandler")
);
const JoinServerPrompt = lazy(() => import("./containers/JoinServerPrompt"));
const MessageBox = lazy(() => import("./containers/MessageBox"));
const Notification = lazy(() => import("./containers/Notification"));
const ContextMenu = lazy(() => import("./containers/ServerContextMenu"));
const SettingsModal = lazy(() => import("./containers/Settings"));
const FeedbackPrompt = lazy(() => import("./containers/FeedbackPrompt"));

const App = memo(() => {
  const isWine = useIsWine();
  useWineCursorReset(isWine && !IN_GAME);
  const { theme } = useTheme();
  const { language } = useGenericPersistentState();
  const windowSize = useRef<PhysicalSize>();
  const processCheckInterval = useRef<NodeJS.Timeout>();

  const windowResizeListener = useCallback(
    throttle(async ({ payload }: { payload: PhysicalSize }) => {
      const endTimer = PerformanceMonitor.time("window-resize");

      try {
        const hasChanged =
          payload.width !== windowSize.current?.width ||
          payload.height !== windowSize.current?.height;

        if (hasChanged) {
          windowSize.current = payload;
          // AppKit snaps the traffic lights back to their default position on
          // every titlebar relayout — re-apply our vertical nudge.
          if (!IN_GAME) {
            invoke("realign_traffic_lights").catch(() => {});
          }
        }
      } finally {
        endTimer();
      }
    }, 100),
    []
  );

  // The window opens straight into the launcher: Rust shows it centred at its
  // configured size with the traffic lights (src-tauri/src/main.rs), and
  // nothing here waits before the UI renders. The game files, the server
  // list, the language filters and the update check all load in the
  // background, in parallel; each part of the UI shows its own loading state.
  const initializeApp = useCallback(async () => {
    const endTimer = PerformanceMonitor.time("app-initialization");

    try {
      if (!IN_GAME) {
        // A webview reload (e.g. Settings → Reset) keeps the window as it is;
        // the lights are already showing, this just re-applies their nudge.
        invoke("set_traffic_lights", { visible: true }).catch(() => {});
        // Under Wine the window starts hidden (src-tauri/src/main.rs).
        if (!(await appWindow.isVisible())) {
          await appWindow.show();
        }
      }

      // Reset favorite server list outdated cached data
      const { favorites, updateInFavoritesList } =
        usePersistentServers.getState();
      if (Array.isArray(favorites) && favorites.length > 0) {
        favorites.forEach((server) => {
          server.ping = PING_TIMEOUT_VALUE;
          server.playerCount = 0;
          server.players = [];
          server.rules = {} as typeof server.rules;
          server.hasPassword = false;
          updateInFavoritesList(server);
        });
      }

      await Promise.all([
        ...(IN_GAME ? [] : [ensureResources()]),
        fetchServers(),
        generateLanguageFilters(),
        ...(IN_GAME ? [] : [fetchUpdateInfo()]),
      ]);
    } finally {
      endTimer();
    }
  }, []);

  useEffect(() => {
    changeLanguage(language as any);
  }, [language]);

  // Startup timing: logged once the main window's UI has painted (the log's
  // timestamps count from the launcher's start).
  useEffect(() => {
    if (IN_GAME) return;
    requestAnimationFrame(() =>
      setTimeout(() => Log.info("[startup] main window painted"), 0)
    );
  }, []);

  // Check once on launch whether the server has an active feedback campaign
  // for this build. Nothing feedback-related renders until this resolves with
  // a non-null campaign, so an empty/unreachable server shows no UI at all.
  useEffect(() => {
    if (IN_GAME) return;
    useFeedback.getState().fetchCampaign();
  }, []);

  // Anonymous launch ping + session tracking. Only fires for users who have
  // already granted consent for this build; a fresh install/update starts with
  // consent unset, so nothing is sent here until they opt in via the startup
  // gate (which then kicks off app_launched/session itself). Guards against
  // leaking an event before the user decides — including old opt-out-era users
  // upgrading, who still get re-asked.
  useEffect(() => {
    if (IN_GAME) return;
    // Opt-out telemetry: on unless the user disabled it in Settings → Privacy.
    // No consent prompt. Pushes yesterday's aggregated summary (if any) and
    // counts this launch — usage accumulates locally until the daily tick.
    if (!useSettings.getState().telemetryEnabled) return;
    telemetryReportListSize(usePersistentServers.getState().favorites.length);
    telemetryDailyTick();
    telemetrySessionStart("server_list");
    return () => {
      telemetrySessionEnd();
    };
  }, []);

  useEffect(() => {
    if (IN_GAME) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      const {
        sampSetupPromptShown,
        setSampSetupPromptShown,
        bottleName,
        gtasaPath,
        telemetryConsentVersion,
      } = useSettings.getState();

      const appVersion = await getVersion().catch(() => "");
      // Don't stack on top of the privacy gate — wait until it's resolved.
      const consentPending =
        !!appVersion && telemetryConsentVersion !== appVersion;

      if (
        sampSetupPromptShown ||
        bottleName ||
        gtasaPath ||
        consentPending ||
        useMessageBox.getState().visible
      ) {
        return;
      }

      const gamePath = await getSelectedBottleGamePath();
      if (cancelled || !gamePath) {
        return;
      }

      const { showMessageBox } = useMessageBox.getState();
      const { showNotification } = useNotification.getState();

      showMessageBox({
        title: t("samp_setup_first_run_title"),
        description: t("samp_setup_first_run_description"),
        boxWidth: 440,
        buttonWidth: 150,
        buttons: [
          {
            title: t("samp_setup_skip"),
            onPress: () => setSampSetupPromptShown(true),
          },
          {
            title: t("samp_setup_install"),
            onPress: () => {
              showNotification(
                t("samp_setup_installing_title"),
                t("samp_setup_installing_description")
              );
              prepareSelectedBottleSampFiles(gamePath)
                .then(() =>
                  showNotification(
                    t("samp_setup_success_title"),
                    t("samp_setup_success_description")
                  )
                )
                .catch((error) =>
                  showNotification(
                    t("samp_setup_failed_title"),
                    String(error)
                  )
                );
            },
          },
        ],
      });
      // Longer than the consent gate's timer so, on a fresh install where both
      // could fire, the privacy opt-in is shown first and this one defers (its
      // consentPending guard skips it while the gate is up).
    }, 900);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let killResizeListener: (() => void) | null = null;
    let killTrafficLightListeners: (() => void)[] = [];

    const setupListeners = async () => {
      if (!DEBUG_MODE) {
        const handleContextMenu = (event: Event) => {
          event.preventDefault();
        };
        document.addEventListener("contextmenu", handleContextMenu, {
          passive: false,
        });
      }

      killResizeListener = await appWindow.onResized(windowResizeListener);

      // AppKit snaps the traffic lights back to their default spot on every
      // titlebar relayout: resize, focus change, appearance change. Re-apply
      // the nudge after each, trailing, so the last relayout of a resize drag
      // (which the throttled resize listener above can drop) is covered too.
      if (!IN_GAME) {
        const realign = debounce(() => {
          invoke("realign_traffic_lights").catch(() => {});
        }, 80);
        killTrafficLightListeners = await Promise.all([
          appWindow.onResized(realign),
          appWindow.onFocusChanged(realign),
          appWindow.onThemeChanged(realign),
        ]);
      }
    };

    const setupGameMonitoring = () => {
      if (IN_GAME) {
        processCheckInterval.current = setInterval(async () => {
          try {
            const isAlive = await checkIfProcessAlive(IN_GAME_PROCESS_ID);
            if (!isAlive) {
              await invoke("send_message_to_game", {
                id: IN_GAME_PROCESS_ID,
                message: "close_overlay",
              });
              setTimeout(() => appWindow.close(), 300);
            }
          } catch (error) {
            console.error("Game process check failed:", error);
          }
        }, 1000);
      }
    };

    setupListeners();
    initializeApp();
    setupGameMonitoring();

    if (IN_GAME) {
      setInterval(async () => {
        appWindow.setPosition(new LogicalPosition(-15000, -15000));

        const visible = await appWindow.isVisible();
        if (!visible) {
          appWindow.show();
        }
      }, 100);
    }

    return () => {
      killResizeListener?.();
      killTrafficLightListeners.forEach((kill) => kill());
      if (processCheckInterval.current) {
        clearInterval(processCheckInterval.current);
      }
    };
  }, [windowResizeListener, initializeApp]);

  const appStyle = useMemo(() => styles.app, []);

  const appViewStyle = useMemo(
    () => [
      styles.appView,
      {
        backgroundColor: theme.secondary,
        // The native macOS window (decorations + titleBarStyle: Overlay) draws
        // and clips the rounded corners now, so content stays square — a
        // self-drawn radius would leave a transparent sliver at each corner.
        borderRadius: 0,
      },
    ],
    [theme.secondary]
  );

  return (
    <View style={appStyle} key={language}>
      <View style={appViewStyle}>
        <WindowTitleBar />
        <View style={styles.appBody}>
          <NavBar />
          <MainView />
          <ContextMenu />
          <JoinServerPrompt />
          <SettingsModal />
          <AddThirdPartyServerModal />
          <ExternalServerHandler />
          <Notification />
          <MessageBox />
          <FeedbackPrompt />
          <LaunchOverlay />
        </View>
      </View>
    </View>
  );
});

App.displayName = "App";

const styles = StyleSheet.create({
  app: {
    // @ts-ignore
    height: "100vh",
    // @ts-ignore
    width: "100vw",
  },
  appView: {
    height: "100%",
    width: "100%",
    overflow: "hidden",
  },
  appBody: {
    flex: 1,
    width: "100%",
    paddingHorizontal: sc(15),
    paddingBottom: sc(15),
    paddingTop: sc(12),
  },
});

export default App;
