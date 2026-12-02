import { t } from "i18next";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { images } from "../constants/images";
import { useTheme } from "../states/theme";
import { ensureResources, useResources } from "../utils/resources";
import { sc } from "../utils/sizeScaler";
import Icon from "./Icon";
import Text from "./Text";

const WARN_COLOR = "#E08A33";

// The game files' download, in the title bar: shown only while something
// downloads (mostly the first start) or when it failed (with Retry). Checking
// files that are already there shows nothing.
const ResourceStatus = () => {
  const { theme } = useTheme();
  const { stage, task, percent } = useResources();

  if (stage === "downloading") {
    const what =
      task === "samp"
        ? t("resources_samp", { defaultValue: "SA-MP files" })
        : task === "omp"
          ? t("resources_omp", { defaultValue: "open.mp plugin" })
          : task === "injector"
            ? t("resources_injector", { defaultValue: "injector" })
            : t("resources_wine", { defaultValue: "Wine overlay" });
    return (
      <View
        style={[
          styles.chip,
          {
            backgroundColor: theme.itemBackgroundColor,
            borderColor: `${theme.textPrimary}40`,
          },
        ]}
      >
        <ActivityIndicator size="small" color={theme.textPrimary} />
        <Text size={1} color={theme.textPrimary}>
          {t("resources_downloading", {
            defaultValue: "Downloading {{what}}… {{percent}}%",
            what,
            percent: Math.round(percent),
          })}
        </Text>
      </View>
    );
  }

  if (stage === "failed") {
    return (
      <Pressable
        onPress={() => ensureResources()}
        style={({ hovered }: any) => [
          styles.chip,
          {
            backgroundColor: hovered ? `${WARN_COLOR}30` : `${WARN_COLOR}1F`,
            borderColor: `${WARN_COLOR}66`,
          },
        ]}
      >
        <Icon
          svg
          image={images.icons.warning}
          size={sc(13)}
          color={WARN_COLOR}
        />
        <Text size={1} semibold color={WARN_COLOR}>
          {t("resources_failed", {
            defaultValue: "Couldn't get the game files · Retry",
          })}
        </Text>
      </Pressable>
    );
  }

  return null;
};

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: sc(6),
    height: sc(30),
    paddingHorizontal: sc(10),
    marginRight: sc(8),
    borderRadius: sc(6),
    borderWidth: 1,
    // @ts-ignore
    cursor: "default",
  },
});

export default ResourceStatus;
