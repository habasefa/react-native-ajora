import React, { createContext, useContext } from "react";
import Ionicons from "@react-native-vector-icons/ionicons/static";
import type { IconFamily } from "../../core";

export type AjoraIconComponent = React.ComponentType<{
  name: any;
  size?: number;
  color?: string;
}>;

/** Icon components by the name used as `iconFamily`. */
export type AjoraIconFamilies = Record<string, AjoraIconComponent>;

const FALLBACK_ICON = "sparkles-outline";

const IconFamiliesContext = createContext<AjoraIconFamilies>({});

export const AjoraIconFamiliesProvider = IconFamiliesContext.Provider;

const warnedFamilies = new Set<string>();

const warnMissingFamily = (family: string) => {
  if (process.env.NODE_ENV === "production" || warnedFamilies.has(family)) {
    return;
  }
  warnedFamilies.add(family);
  console.warn(
    `[ajora] Unknown icon family "${family}". Only Ionicons is built in: pass ` +
      `iconFamilies={{ ${family} }} to AjoraProvider to use it.`,
  );
};

export interface AjoraIconProps {
  name: string;
  /** A family given to `AjoraProvider`. Defaults to the built-in Ionicons. */
  family?: IconFamily;
  size?: number;
  color?: string;
}

/** Draws an icon from any family that the app gave to `AjoraProvider`. */
export function AjoraIcon({
  name,
  family = "Ionicons",
  size,
  color,
}: AjoraIconProps) {
  const families = useContext(IconFamiliesContext);
  const Icon = families[family] as AjoraIconComponent | undefined;

  if (Icon) return <Icon name={name} size={size} color={color} />;
  if (family === "Ionicons") {
    return <Ionicons name={name as any} size={size} color={color} />;
  }
  warnMissingFamily(family);
  return <Ionicons name={FALLBACK_ICON} size={size} color={color} />;
}
