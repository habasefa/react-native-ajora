import React from "react";
import { Pressable, StyleProp, StyleSheet, ViewStyle } from "react-native";
import type { IconFamily, IconName } from "../../../../core";
import { AjoraIcon } from "../../../lib/icons";

export const ICON_SIZE = 22;
export const BUTTON_SIZE = 36;

export interface AjoraChatIconButtonProps {
  onPress?: () => void;
  disabled?: boolean;
  icon: IconName;
  /** Family of `icon`. Defaults to the built-in Ionicons. */
  iconFamily?: IconFamily;
  size?: number;
  color?: string;
  activeColor?: string;
  isActive?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityLabel?: string;
  /** Drawn instead of `icon`. */
  children?: React.ReactNode;
}

export const AjoraChatIconButton: React.FC<AjoraChatIconButtonProps> = ({
  onPress,
  disabled = false,
  icon,
  iconFamily,
  size = ICON_SIZE,
  color,
  activeColor,
  isActive = false,
  style,
  testID,
  accessibilityLabel,
  children,
}) => {
  const iconColor = isActive ? (activeColor ?? color) : color;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      style={({ pressed }) => [
        styles.iconButton,
        style,
        pressed && !disabled && styles.buttonPressed,
        disabled && styles.buttonDisabled,
      ]}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
    >
      {children ?? (
        <AjoraIcon
          name={icon}
          family={iconFamily}
          size={size}
          color={iconColor}
        />
      )}
    </Pressable>
  );
};

AjoraChatIconButton.displayName = "AjoraChatInput.IconButton";

const styles = StyleSheet.create({
  iconButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: BUTTON_SIZE / 2,
  },
  buttonPressed: {
    opacity: 0.7,
    transform: [{ scale: 0.95 }],
  },
  buttonDisabled: {
    opacity: 0.5,
  },
});
