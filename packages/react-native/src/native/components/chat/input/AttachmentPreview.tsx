import React from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Lightbox from "react-native-lightbox-v2";
import Ionicons from "@react-native-vector-icons/ionicons/static";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../../providers/AjoraChatConfigurationProvider";
import type { AjoraChatInputColors, AttachmentPreviewItem } from "./types";

interface AttachmentPreviewProps {
  attachments: AttachmentPreviewItem[];
  onRemove: (id: string) => void;
  /** Uploads a failed attachment again. */
  onRetry?: (id: string) => void;
  colors: AjoraChatInputColors;
  testID?: string;
}

const ATTACHMENT_PREVIEW_SIZE = 56;

/** Thumbnails with upload progress, retry and remove. */
export const AttachmentPreview: React.FC<AttachmentPreviewProps> = ({
  attachments,
  onRemove,
  onRetry,
  colors,
  testID,
}) => {
  const labels = useAjoraChatConfiguration()?.labels ?? AjoraChatDefaultLabels;

  if (!attachments || attachments.length === 0) return null;

  return (
    <View style={styles.container} testID={testID}>
      {attachments.map((attachment) => (
        <View key={attachment.id} style={styles.itemWrapper}>
          {/* Image Thumbnail */}
          <View
            style={[
              styles.thumbnailContainer,
              { backgroundColor: colors.secondary },
            ]}
          >
            {attachment.type === "image" && attachment.uri ? (
              // @ts-expect-error - Lightbox types are incomplete
              <Lightbox
                renderContent={() => (
                  <Image
                    source={{ uri: attachment.uri }}
                    style={{
                      width: "100%",
                      height: "100%",
                      resizeMode: "contain",
                    }}
                  />
                )}
                activeProps={{
                  style: { flex: 1, width: "100%", height: "100%" },
                }}
                underlayColor="transparent"
                style={styles.thumbnail}
              >
                <Image
                  source={{ uri: attachment.uri }}
                  style={styles.thumbnail}
                  resizeMode="cover"
                  accessibilityLabel={
                    attachment.displayName || "Attached image"
                  }
                />
              </Lightbox>
            ) : (
              <View
                style={[
                  styles.filePlaceholder,
                  { backgroundColor: colors.secondary },
                ]}
              >
                <Ionicons
                  name={
                    attachment.type === "document"
                      ? "document-text-outline"
                      : "document-outline"
                  }
                  size={24}
                  color={colors.iconDefault}
                />
              </View>
            )}

            {/* Upload Spinner Overlay */}
            {attachment.uploadState === "uploading" && (
              <View
                style={[
                  styles.spinnerOverlay,
                  { backgroundColor: "rgba(0, 0, 0, 0.5)" },
                ]}
              >
                <ActivityIndicator
                  size="small"
                  // On the dark scrim, whatever the theme.
                  color="#FFFFFF"
                  accessibilityLabel="Uploading attachment"
                />
                {attachment.uploadProgress !== undefined && (
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 11,
                      marginTop: 4,
                      fontWeight: "600",
                    }}
                  >
                    {Math.round(attachment.uploadProgress)}%
                  </Text>
                )}
              </View>
            )}

            {/* Error indicator */}
            {attachment.uploadState === "error" &&
              (onRetry && attachment.uploadError?.retryable !== false ? (
                <Pressable
                  onPress={() => onRetry(attachment.id)}
                  style={[
                    styles.spinnerOverlay,
                    { backgroundColor: colors.error, opacity: 0.8 },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={labels.attachmentRetryLabel}
                  accessibilityHint={attachment.uploadError?.message}
                >
                  <Ionicons
                    name="refresh"
                    size={24}
                    color={colors.background}
                  />
                </Pressable>
              ) : (
                <View
                  style={[
                    styles.spinnerOverlay,
                    // Use error color with opacity for error state
                    { backgroundColor: colors.error, opacity: 0.8 },
                  ]}
                >
                  <Ionicons
                    name="alert-circle"
                    size={20}
                    color={colors.background}
                  />
                </View>
              ))}
          </View>

          {/* Remove Button */}
          <Pressable
            onPress={() => onRemove(attachment.id)}
            style={({ pressed }) => [
              styles.removeButton,
              {
                backgroundColor: colors.inputBackground,
                borderColor: colors.border,
              },
              pressed && { opacity: 0.7, transform: [{ scale: 0.9 }] },
            ]}
            accessibilityLabel="Remove attachment"
            accessibilityRole="button"
            hitSlop={11}
          >
            <Ionicons name="close" size={14} color={colors.text} />
          </Pressable>
        </View>
      ))}
    </View>
  );
};

AttachmentPreview.displayName = "AjoraChatInput.AttachmentPreview";

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginBottom: 8,
  },
  itemWrapper: {
    position: "relative",
  },
  thumbnailContainer: {
    width: ATTACHMENT_PREVIEW_SIZE,
    height: ATTACHMENT_PREVIEW_SIZE,
    borderRadius: 12,
    overflow: "hidden",
  },
  thumbnail: {
    width: "100%",
    height: "100%",
  },
  filePlaceholder: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  spinnerOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
  },
  removeButton: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.2,
        shadowRadius: 2,
      },
      android: {
        elevation: 3,
      },
    }),
  },
});

