import React from "react";
import { StatusBar, StyleSheet } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AjoraChat, AjoraProvider, AjoraThemeProvider } from "react-native-ajora";

const RUNTIME_URL =
  process.env.EXPO_PUBLIC_RUNTIME_URL ?? "http://localhost:3000/api/copilotkit";

export default function App() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <AjoraProvider runtimeUrl={RUNTIME_URL} useSingleEndpoint>
          <AjoraThemeProvider>
            <StatusBar barStyle="dark-content" />
            <SafeAreaView style={styles.root}>
              <AjoraChat agentId="default" />
            </SafeAreaView>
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
