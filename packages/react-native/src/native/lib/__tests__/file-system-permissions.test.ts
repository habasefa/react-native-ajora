import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: async () => ({ status: "denied" }),
  requestMediaLibraryPermissionsAsync: async () => ({ status: "denied" }),
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system/legacy", () => ({}));
vi.mock("expo-linking", () => ({}));

import { pickImages, takePhoto } from "../fileSystem";

describe("denied permissions", () => {
  it.each([
    ["camera", takePhoto],
    ["photos", pickImages],
  ] as const)("tells the caller which one is missing (%s)", async (name, add) => {
    const result = await add();

    expect(result.success).toBe(false);
    expect(result.deniedPermission).toBe(name);
    expect(result.isDismissed).toBeUndefined();
  });
});
