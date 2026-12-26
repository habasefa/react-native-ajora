import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StatusBar, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AjoraChat, AjoraProvider, AjoraThemeProvider } from "@ajora/react-native";
import { SpeedTest } from "./SpeedTest";

const IS_SPEED_TEST = process.env.EXPO_PUBLIC_SPEED_TEST === "1";
const RUNTIME_URL =
  process.env.EXPO_PUBLIC_RUNTIME_URL ?? "http://localhost:3000/api/ajora";

export default function App() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <AjoraProvider runtimeUrl={RUNTIME_URL} storage={AsyncStorage}>
          <AjoraThemeProvider>
            <StatusBar barStyle="dark-content" />
            {IS_SPEED_TEST ? (
              <SafeAreaView style={styles.root}>
                <SpeedTest />
              </SafeAreaView>
            ) : (
              <AjoraChat agentId="default" safeAreaEdges={["top", "bottom"]} />
            )}
          </AjoraThemeProvider>
        </AjoraProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
