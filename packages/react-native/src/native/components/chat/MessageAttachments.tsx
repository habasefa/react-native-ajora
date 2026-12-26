import * as React from "react";
import {
  View,
  Text,
  Image,
  Pressable,
  StyleSheet,
  Linking,
  StyleProp,
  ViewStyle,
} from "react-native";
import Ionicons from "@react-native-vector-icons/ionicons/static";
import Lightbox from "react-native-lightbox-v2";
import { getOpenableUrl } from "../../../markdown/openable-url";
import type { MediaPart, Message } from "../../../ag-ui";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

function getMediaParts(content: Message["content"]): MediaPart[] {
  if (!Array.isArray(content)) return [];
  return content.filter((part): part is MediaPart => "source" in part);
}

function getSourceUri({ type, value, mimeType }: MediaPart["source"]) {
  if (type === "url") return value;
  if (type === "data" && !value.startsWith("data:")) {
    return `data:${mimeType};base64,${value}`;
  }
  // Only the server can open a file that is named by its id.
  return type === "data" ? value : undefined;
}

export interface MessageAttachmentsProps {
  content: Message["content"];
  align?: "flex-start" | "flex-end";
  style?: StyleProp<ViewStyle>;
}

const THUMBNAIL_SIZE = 120;

/**
 * The files of a message: images as thumbnails that open in a lightbox, others
 * as tappable chips. Renders nothing for a message without files.
 */
export const MessageAttachments: React.FC<MessageAttachmentsProps> = ({
  content,
  align = "flex-end",
  style,
}) => {
  const parts = React.useMemo(() => getMediaParts(content), [content]);
  const theme = useAjoraTheme();

  if (parts.length === 0) return null;

  return (
    <View style={[styles.container, { alignItems: align }, style]}>
      {parts.map((part, index) => {
        const { id, filename } = (part.metadata ?? {}) as {
          id?: string;
          filename?: string;
        };
        const key = id ?? `${index}`;
        const uri = getSourceUri(part.source);

        if (part.type === "image" && uri) {
          return (
            <View key={key} style={styles.thumbWrapper}>
              {/* @ts-expect-error - Lightbox types are incomplete */}
              <Lightbox
                renderContent={() => (
                  <Image
                    source={{ uri }}
                    style={styles.lightboxImage}
                    resizeMode="contain"
                    accessibilityLabel={filename ?? "Attached image"}
                  />
                )}
                activeProps={{
                  style: { flex: 1, width: "100%", height: "100%" },
                }}
                underlayColor="transparent"
              >
                <Image
                  source={{ uri }}
                  style={[
                    styles.thumb,
                    { backgroundColor: theme.colors.surface },
                  ]}
                  resizeMode="cover"
                  accessibilityLabel={filename ?? "Attached image"}
                />
              </Lightbox>
            </View>
          );
        }

        return (
          <FileChip
            key={key}
            filename={filename ?? "File"}
            mimeType={part.source.mimeType ?? ""}
            uri={uri}
          />
        );
      })}
    </View>
  );
};

MessageAttachments.displayName = "MessageAttachments";

interface FileChipProps {
  filename: string;
  mimeType: string;
  uri?: string;
}

const FileChip: React.FC<FileChipProps> = ({
  filename,
  mimeType,
  uri: sourceUri,
}) => {
  const theme = useAjoraTheme();
  const uri = sourceUri ? getOpenableUrl(sourceUri) : undefined;

  const iconName: React.ComponentProps<typeof Ionicons>["name"] =
    mimeType === "application/pdf"
      ? "document-text-outline"
      : mimeType.startsWith("text/")
        ? "document-outline"
        : mimeType.startsWith("audio/")
          ? "musical-notes-outline"
          : mimeType.startsWith("video/")
            ? "videocam-outline"
            : "document-outline";

  const handlePress = React.useCallback(() => {
    if (!uri) return;
    Linking.openURL(uri).catch(() => {
      // Swallow — RN throws if no handler can open the URL. The tap simply
      // becomes a no-op rather than crashing the message list.
    });
  }, [uri]);

  return (
    <Pressable
      onPress={uri ? handlePress : undefined}
      disabled={!uri}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
        },
        pressed && uri ? { opacity: 0.7 } : null,
      ]}
      accessibilityRole={uri ? "link" : "text"}
      accessibilityLabel={filename}
    >
      <Ionicons
        name={iconName}
        size={18}
        color={theme.colors.iconDefault}
        style={styles.chipIcon}
      />
      <Text
        style={[styles.chipText, { color: theme.colors.text }]}
        numberOfLines={1}
      >
        {filename}
      </Text>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    maxWidth: "85%",
    marginBottom: 4,
    justifyContent: "flex-end",
  },
  thumbWrapper: {
    borderRadius: 12,
    overflow: "hidden",
  },
  thumb: {
    width: THUMBNAIL_SIZE,
    height: THUMBNAIL_SIZE,
    borderRadius: 12,
  },
  lightboxImage: {
    width: "100%",
    height: "100%",
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 240,
  },
  chipIcon: {
    marginRight: 6,
  },
  chipText: {
    fontSize: 13,
    flexShrink: 1,
  },
});

export default MessageAttachments;
