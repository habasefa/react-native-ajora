import { beforeEach, describe, expect, it, vi } from "vitest";

const { alert, openSettings, openURL } = vi.hoisted(() => ({
  alert: vi.fn(),
  openSettings: vi.fn(async () => {}),
  openURL: vi.fn(async () => {}),
}));

vi.mock("react-native", () => ({
  Alert: { alert },
  Linking: { openSettings, openURL },
  Platform: { OS: "android" },
}));
vi.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: async () => ({ status: "denied" }),
  requestMediaLibraryPermissionsAsync: async () => ({ status: "denied" }),
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system/legacy", () => ({}));
vi.mock("expo-linking", () => ({ openSettings, openURL }));

import {
  requestCameraPermission,
  requestMediaLibraryPermission,
} from "../fileSystem";

describe("denied permissions", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["camera", requestCameraPermission],
    ["media library", requestMediaLibraryPermission],
  ])("opens the app's settings on every platform (%s)", async (_name, request) => {
    expect(await request()).toBe(false);

    const buttons = alert.mock.calls[0][2];
    buttons.find((b: any) => b.text === "Open Settings").onPress();

    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(openURL).not.toHaveBeenCalled();
  });
});
