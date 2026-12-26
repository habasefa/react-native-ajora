import React, { useEffect } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { AjoraIcon } from "../../../lib/icons";
import type { AttachmentRejection } from "../../../hooks/use-attachment-uploader";
import type { AjoraChatLabels } from "../../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../../providers/AjoraThemeProvider";

/** Why attachments were refused, one sentence for each reason. */
export function describeRejections(
  rejections: AttachmentRejection[],
  labels: AjoraChatLabels,
): string {
  const texts = rejections.map(({ code, file, limit = 0 }) => {
    switch (code) {
      case "too_many":
        return labels.attachmentTooManyError.replace("{count}", String(limit));
      case "too_large":
        return labels.attachmentTooLargeError
          .replace("{name}", () => file.displayName)
          .replace("{size}", formatBytes(limit));
      case "type":
        return labels.attachmentTypeError.replace(
          "{name}",
          () => file.displayName,
        );
    }
  });
  return [...new Set(texts)].join(" ");
}

function formatBytes(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  return megabytes >= 1
    ? `${Number(megabytes.toFixed(1))} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

/** Says next to the text box what the last action there could not do. */
export function ComposerNotice({
  text,
  action,
  onDismiss,
  dismissLabel,
}: {
  text: string;
  action?: { label: string; onPress: () => void };
  onDismiss: () => void;
  dismissLabel: string;
}) {
  const { colors } = useAjoraTheme();
  useEffect(() => {
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(text);
  }, [text]);

  return (
    <View style={[styles.notice, { backgroundColor: colors.errorBackground }]}>
      <Text
        style={[styles.text, { color: colors.error }]}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        {text}
      </Text>
      {action ? (
        <Pressable
          onPress={action.onPress}
          hitSlop={{ top: 13, bottom: 13 }}
          accessibilityRole="button"
          accessibilityLabel={action.label}
        >
          <Text style={[styles.action, { color: colors.error }]}>
            {action.label}
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        onPress={onDismiss}
        hitSlop={13}
        accessibilityRole="button"
        accessibilityLabel={dismissLabel}
      >
        <AjoraIcon name="close" size={18} color={colors.error} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
  },
  text: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  action: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
  },
});
