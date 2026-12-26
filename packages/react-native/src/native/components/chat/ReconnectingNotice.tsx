import { useEffect, useState } from "react";
import { StyleSheet, Text } from "react-native";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

/** Most connections are repaired sooner, and need no words. */
const DELAY_MS = 1_500;

/** Says why the answer pauses. Render it only while reconnecting. */
export function ReconnectingNotice() {
  const { colors } = useAjoraTheme();
  const labels = useAjoraChatConfiguration()?.labels ?? AjoraChatDefaultLabels;
  const [isDue, setIsDue] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsDue(true), DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!isDue) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={[styles.text, { color: colors.textSecondary }]}
    >
      {labels.chatLoadingReconnecting}
    </Text>
  );
}

const styles = StyleSheet.create({
  text: {
    fontSize: 14,
    lineHeight: 20,
    paddingHorizontal: 20,
    paddingVertical: 4,
  },
});
