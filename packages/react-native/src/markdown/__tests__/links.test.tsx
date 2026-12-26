/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openURL = vi.hoisted(() => vi.fn(async (_url: string) => {}));

vi.mock("react-native", async () => {
  const { reactNative } = await import(
    "../../native/components/chat/__tests__/native-mocks"
  );
  return { ...reactNative, Linking: { openURL } };
});
vi.mock("@react-native-vector-icons/ionicons/static", () => ({
  default: () => null,
}));
vi.mock("react-native-lightbox-v2", () => ({
  default: ({ children }: any) => children,
}));

import { MessageAttachments } from "../../native/components/chat/MessageAttachments";
import { getOpenableUrl } from "../openable-url";
import { useLinkPress } from "../use-link-press";

const Link = ({
  url,
  onLinkPress,
}: {
  url: string;
  onLinkPress?: (url: string) => void;
}) => {
  const press = useLinkPress(onLinkPress);
  return <button onClick={() => press({ url })}>link</button>;
};

const press = (url: string, onLinkPress?: (url: string) => void) => {
  render(<Link url={url} onLinkPress={onLinkPress} />);
  fireEvent.click(screen.getByText("link"));
};

beforeEach(() => openURL.mockClear());
afterEach(cleanup);

describe("getOpenableUrl", () => {
  it.each([
    ["https://example.com/a?b=1", "https://example.com/a?b=1"],
    ["HTTP://example.com", "HTTP://example.com"],
    ["  mailto:a@example.com ", "mailto:a@example.com"],
    ["tel:+15550100", "tel:+15550100"],
    ["ht\ntps://example.com", "https://example.com"],
  ])("allows %j", (url, expected) => {
    expect(getOpenableUrl(url)).toBe(expected);
  });

  it.each([
    "javascript:alert(1)",
    "java\u0000script:alert(1)",
    "intent://scan/#Intent;end",
    "file:///etc/hosts",
    "app-settings:",
    "myapp://pay",
    "sms:+15550100",
    "/relative",
    "",
  ])("ignores %j", (url) => {
    expect(getOpenableUrl(url)).toBeUndefined();
  });
});

describe("markdown links", () => {
  it("opens web links and ignores other schemes", () => {
    press("myapp://pay");
    expect(openURL).not.toHaveBeenCalled();
    cleanup();

    press("https://example.com");
    expect(openURL).toHaveBeenCalledWith("https://example.com");
  });

  it("hands every link to the app's own handler", () => {
    const onLinkPress = vi.fn();
    press("myapp://pay", onLinkPress);

    expect(onLinkPress).toHaveBeenCalledWith("myapp://pay");
    expect(openURL).not.toHaveBeenCalled();
  });
});

describe("message attachments", () => {
  const chip = (url: string) =>
    render(
      <MessageAttachments
        content={[
          {
            type: "document",
            source: { type: "url", value: url, mimeType: "application/pdf" },
            metadata: { filename: "a.pdf" },
          },
        ]}
      />,
    );

  it("opens only allowed schemes", () => {
    chip("intent://scan/#Intent;end");
    fireEvent.click(screen.getByLabelText("a.pdf"));
    expect(openURL).not.toHaveBeenCalled();
    cleanup();

    chip("https://example.com/a.pdf");
    fireEvent.click(screen.getByLabelText("a.pdf"));
    expect(openURL).toHaveBeenCalledWith("https://example.com/a.pdf");
  });
});
