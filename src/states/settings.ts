import { emit, listen } from "@tauri-apps/api/event";
import { appWindow } from "@tauri-apps/api/window";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { stateStorage } from "../utils/stateStorage";
import { SAMPDLLVersions } from "../utils/types";

const MAX_RECENT_NICKNAMES = 5;

// Settings → General → Game. "native": GTA San Andreas.app as MacAndreas
// builds it (the default); a join plays through CrossOver until that app can
// join servers. "crossover": the game in a CrossOver bottle.
export type GameChoice = "native" | "crossover";

interface SettingsPersistentState {
  game: GameChoice;
  nickName: string;
  gtasaPath: string;
  customGameExe: string;
  sampVersion: SAMPDLLVersions;
  dataMerged: boolean;
  sampSetupPromptShown: boolean;
  // macOS: override the CrossOver bottle name if it is not the default
  // "Rockstar Games Launcher".
  bottleName: string;
  // macOS: last downloaded omp-wine-injector version tag (e.g. "1.0.0").
  // Compared against the latest GitHub release at startup to decide whether
  // to re-download injector.exe.
  injectorVersion: string;
  // When true, the launcher writes Wine / injector / game stdio into
  // <gtasaPath>/omp-logs/ on every launch. Cleared by the "Clear cache" button.
  debugMode: boolean;
  // Only meaningful while debugMode is on. false = standard (error-level) logs;
  // true = detailed logs that trace everything (large files, slower game).
  debugDetailed: boolean;
  // macOS audio crash fix (DirectSound emulation + fixed 48kHz/16-bit format).
  // On by default; turning it off reverts to Wine's default audio negotiation.
  audioFix: boolean;
  // macOS render crash fix (wined3d backbuffer offscreen mode, csmt off, pinned
  // GL version). On by default; steers GTA's D3D8 off the wined3d texture-lock
  // path that faults under CrossOver. Off reverts to Wine's defaults.
  renderFix: boolean;
  // macOS text fix: prefer the bottle's native d3dx9_25.dll for the game exe so
  // SA-MP's chat / textdraw text renders without Wine's grainy glyph edges. On
  // by default; off reverts to Wine's builtin d3dx9.
  textFix: boolean;
  // macOS windowed mode: inject omp-windowedmode (borderless by default) so the
  // game skips the exclusive-fullscreen D3D mode-set that is unstable under
  // CrossOver. On by default.
  windowedMode: boolean;
  // Auto-retry after a crash (Settings → CrossOver): when the game dies while
  // it's starting - on macOS that's usually CrossOver's intermittent CoreAudio
  // abort - open it again, up to three times, saying so on the launch screen.
  // On by default; off shows the failure instead.
  autoRetry: boolean;
  // Anonymous usage telemetry. Opt-out: on by default, no startup prompt. Only
  // a once-per-day aggregated summary is sent (counts + time averages), never
  // anything identifying — just a random per-install id. Users can turn it off
  // in Settings → Privacy, which stops all sends immediately.
  telemetryEnabled: boolean;
  // Retained for migration only — the consent prompt was removed when telemetry
  // moved to opt-out. No longer gates sending.
  telemetryConsentVersion: string;
  recentNicknames: string[];
  setGame: (game: GameChoice) => void;
  setNickName: (name: string) => void;
  addRecentNickname: (name: string) => void;
  setGTASAPath: (path: string) => void;
  setCustomGameExe: (fileName: string) => void;
  setSampVersion: (version: SAMPDLLVersions) => void;
  setBottleName: (name: string) => void;
  setSampSetupPromptShown: (shown: boolean) => void;
  setInjectorVersion: (version: string) => void;
  setDebugMode: (enabled: boolean) => void;
  setDebugDetailed: (enabled: boolean) => void;
  setAudioFix: (enabled: boolean) => void;
  setRenderFix: (enabled: boolean) => void;
  setTextFix: (enabled: boolean) => void;
  setWindowedMode: (enabled: boolean) => void;
  setAutoRetry: (enabled: boolean) => void;
  setTelemetryEnabled: (enabled: boolean) => void;
  setTelemetryConsentVersion: (version: string) => void;
}

const emitWithDelay = (event: string, payload: any) =>
  setTimeout(() => emit(event, payload), 200);

const useSettings = create<SettingsPersistentState>()(
  persist(
    (set) => ({
      game: "native",
      nickName: "",
      gtasaPath: "",
      customGameExe: "",
      sampVersion: "custom",
      dataMerged: false,
      sampSetupPromptShown: false,
      bottleName: "",
      injectorVersion: "",
      debugMode: false,
      debugDetailed: false,
      audioFix: true,
      renderFix: true,
      textFix: true,
      windowedMode: true,
      autoRetry: true,
      telemetryEnabled: true,
      telemetryConsentVersion: "",
      recentNicknames: [],
      setGame: (game) => set({ game }),
      setNickName: (name) =>
        set(() => {
          emitWithDelay("setNickName", name);
          return { nickName: name };
        }),
      addRecentNickname: (name) =>
        set((state) => {
          const trimmed = name.trim();
          if (!trimmed) return state;
          emitWithDelay("setRecentNickname", trimmed);
          const rest = state.recentNicknames.filter(
            (n) => n.toLowerCase() !== trimmed.toLowerCase()
          );
          return {
            recentNicknames: [trimmed, ...rest].slice(0, MAX_RECENT_NICKNAMES),
          };
        }),
      setGTASAPath: (path) => set({ gtasaPath: path }),
      setCustomGameExe: (fileName) => set({ customGameExe: fileName }),
      setSampVersion: (version) => set({ sampVersion: version }),
      setBottleName: (name) => set({ bottleName: name }),
      setSampSetupPromptShown: (shown) => set({ sampSetupPromptShown: shown }),
      setInjectorVersion: (version) => set({ injectorVersion: version }),
      setDebugMode: (enabled) => set({ debugMode: enabled }),
      setDebugDetailed: (enabled) => set({ debugDetailed: enabled }),
      setAudioFix: (enabled) => set({ audioFix: enabled }),
      setRenderFix: (enabled) => set({ renderFix: enabled }),
      setTextFix: (enabled) => set({ textFix: enabled }),
      setWindowedMode: (enabled) => set({ windowedMode: enabled }),
      setAutoRetry: (enabled) => set({ autoRetry: enabled }),
      setTelemetryEnabled: (enabled) => set({ telemetryEnabled: enabled }),
      setTelemetryConsentVersion: (version) =>
        set({ telemetryConsentVersion: version }),
    }),
    {
      name: "settings-storage",
      storage: createJSONStorage(() => stateStorage),
      // 1: the Game choice. Everyone starts on Native (CrossOver is a click
      // away in Settings → General).
      version: 1,
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Partial<SettingsPersistentState>;
        if (version < 1) state.game = "native";
        return state as SettingsPersistentState;
      },
    }
  )
);

["setNickName", "setRecentNickname"].forEach((event) =>
  listen(event, (ev) => {
    if (ev.windowLabel !== appWindow.label) {
      useSettings.persist.rehydrate();
    }
  })
);

export { useSettings };
