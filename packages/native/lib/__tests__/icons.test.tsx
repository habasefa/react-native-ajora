/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@react-native-vector-icons/ionicons/static", () => ({
  default: ({ name }: { name: string }) => <i>{`ionicons:${name}`}</i>,
}));

import { AjoraIcon, AjoraIconFamiliesProvider } from "../icons";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("uses the built-in family by default and the app's families by name", () => {
  const Brand = ({ name }: { name: string }) => <i>{`brand:${name}`}</i>;
  render(
    <AjoraIconFamiliesProvider value={{ Brand }}>
      <AjoraIcon name="add" />
      <AjoraIcon name="logo" family="Brand" />
    </AjoraIconFamiliesProvider>,
  );

  expect(screen.getByText("ionicons:add")).toBeTruthy();
  expect(screen.getByText("brand:logo")).toBeTruthy();
});

it("shows a default icon for an unknown family, and warns once", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  render(
    <>
      <AjoraIcon name="home" family="Entypo" />
      <AjoraIcon name="star" family="Entypo" />
    </>,
  );

  expect(screen.getAllByText("ionicons:sparkles-outline")).toHaveLength(2);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain("iconFamilies={{ Entypo }}");
});
