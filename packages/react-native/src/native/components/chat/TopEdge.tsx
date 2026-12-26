import React from "react";
import { StyleSheet, View } from "react-native";
import { withAlpha } from "../../lib/color";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

const FADE_HEIGHT = 16;

/**
 * Keeps the status bar readable: messages fade out below it, also when an open
 * keyboard moves the chat up.
 */
export function TopEdge({ height }: { height: number }) {
  const { background } = useAjoraTheme().colors;
  // Not `transparent`, which is black without opacity.
  const clear = withAlpha(background, 0);
  return (
    <View pointerEvents="none" style={styles.container}>
      <View style={{ height, backgroundColor: background }} />
      {clear === background ? null : <View
        style={{
          height: FADE_HEIGHT,
          experimental_backgroundImage: `linear-gradient(to bottom, ${background}, ${clear})`,
        }}
      />}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { position: "absolute", top: 0, left: 0, right: 0 },
});
