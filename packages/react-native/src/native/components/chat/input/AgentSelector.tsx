import React, { useState } from "react";
import {
  FlatList,
  Modal,
  Platform,
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from "react-native";
import Ionicons from "@react-native-vector-icons/ionicons/static";
import type { AgentTypeOption, AjoraChatInputColors } from "./types";

export interface AgentSelectorProps {
  options: AgentTypeOption[];
  selectedId?: string;
  onSelect: (option: AgentTypeOption) => void;
  colors: AjoraChatInputColors;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const AgentSelector: React.FC<AgentSelectorProps> = ({
  options,
  selectedId,
  onSelect,
  colors,
  style,
  testID,
}) => {
  const [modalVisible, setModalVisible] = useState(false);
  const selectedOption =
    options.find((opt) => opt.id === selectedId) ?? options[0];

  const handleSelect = (option: AgentTypeOption) => {
    onSelect(option);
    setModalVisible(false);
  };

  return (
    <>
      <Pressable
        onPress={() => setModalVisible(true)}
        style={({ pressed }) => [
          styles.agentSelector,
          { borderColor: colors.border },
          style,
          pressed && styles.buttonPressed,
        ]}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={`Agent type: ${selectedOption?.label}`}
        accessibilityHint="Tap to change agent type"
      >
        {selectedOption?.icon && (
          <Ionicons
            name={selectedOption.icon}
            size={14}
            color={colors.iconActive}
            style={styles.agentSelectorIcon}
          />
        )}
        <Text style={[styles.agentSelectorText, { color: colors.text }]}>
          {selectedOption?.label ?? "Select"}
        </Text>
        <Ionicons name="chevron-down" size={14} color={colors.iconDefault} />
      </Pressable>

      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setModalVisible(false)}
      >
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setModalVisible(false)}
        >
          <View
            style={[
              styles.modalContent,
              { backgroundColor: colors.inputBackground },
            ]}
          >
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Select Agent Type
            </Text>
            <FlatList
              data={options}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[
                    styles.modalOption,
                    item.id === selectedId && {
                      backgroundColor: colors.secondary,
                    },
                  ]}
                  onPress={() => handleSelect(item)}
                >
                  {item.icon && (
                    <Ionicons
                      name={item.icon}
                      size={20}
                      color={
                        item.id === selectedId
                          ? colors.primary
                          : colors.iconDefault
                      }
                      style={styles.modalOptionIcon}
                    />
                  )}
                  <View style={styles.modalOptionText}>
                    <Text
                      style={[
                        styles.modalOptionLabel,
                        { color: colors.text },
                        item.id === selectedId && { color: colors.primary },
                      ]}
                    >
                      {item.label}
                    </Text>
                    {item.description && (
                      <Text
                        style={[
                          styles.modalOptionDescription,
                          { color: colors.placeholder },
                        ]}
                      >
                        {item.description}
                      </Text>
                    )}
                  </View>
                  {item.id === selectedId && (
                    <Ionicons
                      name="checkmark"
                      size={20}
                      color={colors.primary}
                    />
                  )}
                </TouchableOpacity>
              )}
            />
          </View>
        </Pressable>
      </Modal>
    </>
  );
};

AgentSelector.displayName = "AjoraChatInput.AgentSelector";

const styles = StyleSheet.create({
  buttonPressed: {
    opacity: 0.7,
    transform: [{ scale: 0.95 }],
  },
  agentSelector: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  agentSelectorIcon: {
    marginRight: 2,
  },
  agentSelectorText: {
    fontSize: 14,
    fontWeight: "500",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  modalContent: {
    width: "100%",
    maxWidth: 320,
    borderRadius: 16,
    padding: 16,
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.25,
        shadowRadius: 12,
      },
      android: {
        elevation: 8,
      },
    }),
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "600",
    marginBottom: 16,
    textAlign: "center",
  },
  modalOption: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderRadius: 12,
    marginBottom: 8,
  },
  modalOptionIcon: {
    marginRight: 12,
  },
  modalOptionText: {
    flex: 1,
  },
  modalOptionLabel: {
    fontSize: 16,
    fontWeight: "500",
  },
  modalOptionDescription: {
    fontSize: 13,
    marginTop: 2,
  },
});
