import { useCallback } from "react";
import { Linking } from "react-native";
import { getOpenableUrl } from "./openable-url";

/**
 * Link handler for rendered markdown. The app's `onLinkPress` receives every
 * link untouched; without one, only web, mail and phone links are opened.
 */
export function useLinkPress(onLinkPress?: (url: string) => void) {
  return useCallback(
    (event: { url: string }) => {
      if (onLinkPress) {
        onLinkPress(event.url);
        return;
      }
      const url = getOpenableUrl(event.url);
      if (!url) return;
      Linking.openURL(url).catch(() => {
        // No app can handle the link (e.g. `tel:` on a tablet).
      });
    },
    [onLinkPress],
  );
}
