import React, { useMemo } from "react";
import { Modal, View, StyleSheet, StyleProp, ViewStyle } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import AjoraChatView, { AjoraChatViewProps } from "./AjoraChatView";
import { AjoraModalHeader } from "./AjoraModalHeader";
import { AjoraChatToggleButton } from "./AjoraChatToggleButton";
import { renderSlot, SlotValue } from "../../lib/slots";
import { useAjoraChatConfiguration } from "../../providers/AjoraChatConfigurationProvider";

export type AjoraPopupViewProps = AjoraChatViewProps & {
  header?: SlotValue<typeof AjoraModalHeader>;
  style?: StyleProp<ViewStyle>;
};

export function AjoraPopupView({
  header,
  style,
  ...restProps
}: AjoraPopupViewProps) {
  const configuration = useAjoraChatConfiguration();
  const isPopupOpen = configuration?.isModalOpen ?? false;
  const setModalOpen = configuration?.setModalOpen;

  const headerElement = useMemo(
    () => renderSlot(header, AjoraModalHeader, {}),
    [header]
  );

  return (
    <>
      <AjoraChatToggleButton />
      <Modal
        visible={isPopupOpen}
        animationType="slide"
        onRequestClose={() => setModalOpen?.(false)}
      >
        {/* A Modal is its own window, outside the app's gesture root and insets. */}
        <GestureHandlerRootView style={[styles.container, style]}>
          <SafeAreaProvider>
            <SafeAreaView style={styles.safeArea}>
              {headerElement}
              <View style={styles.chatContainer}>
                <AjoraChatView {...restProps} style={styles.chatView} />
              </View>
            </SafeAreaView>
          </SafeAreaProvider>
        </GestureHandlerRootView>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FFFFFF",
  },
  safeArea: {
    flex: 1,
  },
  chatContainer: {
    flex: 1,
  },
  chatView: {
    flex: 1,
  },
});

AjoraPopupView.displayName = "AjoraPopupView";

export default AjoraPopupView;
