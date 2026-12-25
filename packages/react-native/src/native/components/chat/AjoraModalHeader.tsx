import * as React from "react";
import { useCallback } from "react";
import { View, Text, StyleSheet, Pressable, StyleProp, ViewStyle, TextStyle } from "react-native";
import { useAjoraChatConfiguration, AjoraChatDefaultLabels } from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import { AjoraIcon } from "../../lib/icons";
import { renderSlot, WithSlots } from "../../lib/slots";

type HeaderSlots = {
  titleContent: typeof AjoraModalHeader.Title;
  closeButton: typeof AjoraModalHeader.CloseButton;
};

type HeaderRestProps = {
  title?: string;
  style?: StyleProp<ViewStyle>;
};

export type AjoraModalHeaderProps = WithSlots<HeaderSlots, HeaderRestProps>;

export function AjoraModalHeader({
  title,
  titleContent,
  closeButton,
  children,
  style,
  ...rest
}: AjoraModalHeaderProps) {
  const { colors } = useAjoraTheme();
  const configuration = useAjoraChatConfiguration();

  const fallbackTitle = configuration?.labels.modalHeaderTitle ?? AjoraChatDefaultLabels.modalHeaderTitle;
  const resolvedTitle = title ?? fallbackTitle;

  const handleClose = useCallback(() => {
    configuration?.setModalOpen(false);
  }, [configuration]);

  const BoundTitle = renderSlot(titleContent, AjoraModalHeader.Title, {
    children: resolvedTitle,
  });

  const BoundCloseButton = renderSlot(closeButton, AjoraModalHeader.CloseButton, {
    onPress: handleClose,
  });

  if (children) {
    return (
      <React.Fragment>
        {children({
          titleContent: BoundTitle,
          closeButton: BoundCloseButton,
          title: resolvedTitle,
          ...rest,
        })}
      </React.Fragment>
    );
  }

   
  return (
     
    <View
      style={[
        styles.header,
        {
          backgroundColor: colors.background,
          borderBottomColor: colors.border,
        },
        style,
      ]}
      {...rest}
    >
      {/* @ts-ignore */}
      <View style={styles.titleContainer}>{BoundTitle}</View>
      {/* @ts-ignore */}
      <View style={styles.closeContainer}>{BoundCloseButton}</View>
    </View>
  );
}

export namespace AjoraModalHeader {
  export const Title: React.FC<{ children: React.ReactNode; style?: StyleProp<TextStyle> }> = ({ children, style, ...props }) => {
    const { colors } = useAjoraTheme();
    return (
      <Text
        style={[styles.title, { color: colors.text }, style]}
        numberOfLines={1}
        accessibilityRole="header"
        {...props}
      >
        {children}
      </Text>
    );
  };

  export const CloseButton: React.FC<{ onPress?: () => void; style?: StyleProp<ViewStyle> }> = ({
    style,
    onPress,
    ...props
  }) => {
    const { colors } = useAjoraTheme();
    const labels =
      useAjoraChatConfiguration()?.labels ?? AjoraChatDefaultLabels;
    return (
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [
          styles.closeButton,
          pressed && styles.pressed,
          style,
        ]}
        accessibilityRole="button"
        accessibilityLabel={labels.chatToggleCloseLabel}
        {...props}
      >
        <AjoraIcon name="close" size={24} color={colors.iconDefault} />
      </Pressable>
    );
  };
}

const styles = StyleSheet.create({
  header: {
    height: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
  },
  titleContainer: {
    flex: 1,
    alignItems: "center",
    paddingLeft: 44,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
  },
  closeContainer: {
    width: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  pressed: {
    opacity: 0.5,
  },
});

export default AjoraModalHeader;
