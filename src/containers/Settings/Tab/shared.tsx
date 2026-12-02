import { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import IOSSwitch from "../../../components/IOSSwitch";
import Text from "../../../components/Text";
import { useTheme } from "../../../states/theme";
import { sc } from "../../../utils/sizeScaler";

// What get_macos_health reports about CrossOver and its bottle.
export interface MacosHealth {
  crossover: boolean;
  game_exe: boolean;
  rockstar_launcher: boolean;
  game_path: string;
  bottle: string;
}

// What get_native_game reports about GTA San Andreas.app (native.rs).
export interface NativeGame {
  found: boolean;
  path: string;
  // null: the app has no build.stamp, so MacAndreas didn't make it.
  stamp: {
    macandreas: string;
    built_with: string;
    made: string;
    commit: string;
    multiplayer: boolean;
  } | null;
  multiplayer: boolean;
}

// What identify_game_exe reports about the bottle's game exe (samp.rs).
export interface GameExeEdition {
  // The exe's file name; empty when the folder has none.
  exe: string;
  // "us10": 1.0 US, what SA-MP and open.mp need. "rockstar" (Rockstar Games
  // Launcher, 1.0.0.22) and "steam" (NewSteam R2): need a downgrade first.
  // "unknown": an exe SA-MP doesn't know. "none": no exe.
  kind: "us10" | "rockstar" | "steam" | "unknown" | "none";
  // "1.0.0.22", "NewSteam R2", "NewSteam R2, German"; empty otherwise.
  version: string;
}

export const needsDowngrade = (edition?: GameExeEdition) =>
  edition?.kind === "rockstar" || edition?.kind === "steam";

export const STATUS_GREEN = "#3FB950";
export const STATUS_ORANGE = "#E8912B";
export const STATUS_RED = "#E5534B";
// Toned-down solid action colours (the neon #3FB950 / #E5534B read too bright).
export const ACTION_GREEN = "#3C9A54";
export const ACTION_RED = "#C24B43";
// Shared height for the tile-header controls: status pills, Show in Finder,
// Get CrossOver and Re-check.
export const CHIP_HEIGHT = sc(30);

export const dotColor = (ok: boolean, pending: boolean) =>
  pending ? "#888" : ok ? STATUS_GREEN : STATUS_ORANGE;

// The help text under a ToggleRow stops this far from the card's right edge:
// the switch's width (IOSSwitch, sc(40)) plus a clear gap, so a long line
// wraps before it reaches the switch instead of running under it.
const TOGGLE_HELP_INSET = sc(40) + sc(28);

// A labelled row with an iOS-style switch on the right and help text below.
// `nested` indents the row and draws a branch glyph (Detailed debug hangs off
// Debug logging). `trailing` renders before the switch (the Show logs button).
export const ToggleRow = ({
  label,
  help,
  value,
  onChange,
  disabled,
  nested,
  trailing,
}: {
  label: string;
  help: string;
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  nested?: boolean;
  trailing?: ReactNode;
}) => {
  const { theme } = useTheme();
  return (
    <View
      style={[{ opacity: disabled ? 0.5 : 1 }, nested && toggleStyles.nestedRow]}
    >
      <View style={toggleStyles.toggleHead}>
        {nested && (
          <Text
            size={2}
            color={`${theme.textPrimary}66`}
            style={toggleStyles.branch}
          >
            {"↳"}
          </Text>
        )}
        <Text
          semibold
          size={2}
          color={theme.textPrimary}
          style={{ flex: 1 }}
          numberOfLines={1}
        >
          {label}
        </Text>
        {trailing}
        <IOSSwitch value={value} onChange={onChange} disabled={disabled} />
      </View>
      <Text
        size={1}
        color={`${theme.textPrimary}88`}
        style={[toggleStyles.sectionSub, nested && toggleStyles.nestedSub]}
        numberOfLines={2}
      >
        {help}
      </Text>
    </View>
  );
};

const toggleStyles = StyleSheet.create({
  sectionSub: {
    lineHeight: sc(16),
    marginRight: TOGGLE_HELP_INSET,
  },
  toggleHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(12),
  },
  nestedRow: {
    marginLeft: sc(14),
  },
  branch: {
    marginRight: sc(2),
  },
  nestedSub: {
    marginLeft: sc(18),
  },
});

// The status tiles' styles, shared by General and CrossOver (spread into each
// tab's StyleSheet.create).
export const tileStyleDefs = {
  container: {
    paddingHorizontal: sc(14),
    paddingVertical: sc(12),
    gap: sc(8),
  },
  sectionHeaderRow: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
  },
  // Re-check button / result. Same box as the status pills and Show in Finder.
  statusChip: {
    height: CHIP_HEIGHT,
    paddingHorizontal: sc(10),
    borderRadius: sc(6),
    borderWidth: 1,
    justifyContent: "center" as const,
    alignItems: "center" as const,
    cursor: "pointer",
  },
  chipRow: {
    flexDirection: "row" as const,
    gap: sc(6),
  },
  tiles: {
    flexDirection: "column" as const,
    gap: sc(8),
    zIndex: 100,
  },
  tile: {
    borderRadius: sc(10),
    borderWidth: 1,
    padding: sc(10),
  },
  tileHead: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
    gap: sc(6),
  },
  tileHeadLeft: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: sc(7),
    flexShrink: 1,
  },
  // A tile's title and the line under it, beside a control on the right that's
  // centred on them (the control doesn't push the line down).
  tileText: {
    flex: 1,
    minWidth: 0,
  },
  tileTextSub: {
    marginTop: sc(4),
    lineHeight: sc(15),
  },
  tileHeadRight: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: sc(6),
    flexShrink: 1,
  },
  dot: {
    width: sc(8),
    height: sc(8),
    borderRadius: sc(4),
  },
  tileSpacer: {
    flex: 1,
  },
  tileSub: {
    flex: 1,
    marginTop: sc(8),
    lineHeight: sc(15),
  },
  tileBottom: {
    marginTop: sc(8),
    zIndex: 40,
  },
  finderButton: {
    height: CHIP_HEIGHT,
    paddingHorizontal: sc(10),
    borderRadius: sc(6),
    borderWidth: 1,
    justifyContent: "center" as const,
    alignItems: "center" as const,
    cursor: "pointer",
  },
  // Status pills match the Show in Finder button: same height and radius.
  pill: {
    height: CHIP_HEIGHT,
    paddingHorizontal: sc(10),
    borderRadius: sc(6),
    borderWidth: 1,
    justifyContent: "center" as const,
  },
  actionButton: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: sc(5),
    height: CHIP_HEIGHT,
    paddingHorizontal: sc(10),
    borderRadius: sc(6),
    borderWidth: 1,
    cursor: "pointer",
  },
  tileBottomRow: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: sc(8),
  },
  tileBottomDropdown: {
    flex: 1,
    minWidth: 0,
  },
  // The solid action buttons (Install, Uninstall, Clear cache, Reset).
  sampButton: {
    height: sc(34),
    borderRadius: sc(7),
    justifyContent: "center" as const,
    alignItems: "center" as const,
    paddingHorizontal: sc(10),
  },
  btnRow: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: sc(8),
  },
  divider: {
    height: 1,
    marginVertical: sc(6),
  },
  sectionSub: {
    lineHeight: sc(16),
  },
};
