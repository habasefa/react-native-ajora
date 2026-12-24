import React, {
  createContext,
  ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import {
  BottomSheetModalProvider,
  useBottomSheetModalInternal,
} from "@gorhom/bottom-sheet";

interface ChatSheetValue {
  sheet: ReactNode;
  /** Takes over rendering of `sheet`; the returned function gives it back. */
  claim: () => () => void;
}

const ChatSheetContext = createContext<ChatSheetValue | null>(null);

function ClaimedChatSheet() {
  const chatSheet = useContext(ChatSheetContext);
  const claim = chatSheet?.claim;
  useLayoutEffect(() => claim?.(), [claim]);
  return <>{chatSheet?.sheet}</>;
}

/**
 * Supplies a `BottomSheetModalProvider` for the chat's sheets when the app has
 * none. With a provider further up, children render untouched and the sheets
 * keep using it.
 *
 * `ownsChatSheet` marks the host wrapped around the chat view. That view can
 * sit inside a native `Modal` or an elevated sheet, which would cover anything
 * hosted outside it, so this host also takes over the sheet that belongs to
 * the surrounding `ChatSheetProvider`.
 */
export function SheetHost({
  children,
  ownsChatSheet = false,
}: {
  children: ReactNode;
  ownsChatSheet?: boolean;
}) {
  const appProvider = useBottomSheetModalInternal(true);
  if (appProvider) return <>{children}</>;

  return (
    <BottomSheetModalProvider>
      {children}
      {ownsChatSheet && <ClaimedChatSheet />}
    </BottomSheetModalProvider>
  );
}

/** Renders `sheet` next to the chat unless the chat view's host claims it. */
export function ChatSheetProvider({
  sheet,
  children,
}: {
  sheet: ReactNode;
  children: ReactNode;
}) {
  const [claims, setClaims] = useState(0);
  const claim = useMemo(
    () => () => {
      setClaims((count) => count + 1);
      return () => setClaims((count) => count - 1);
    },
    [],
  );
  const value = useMemo(() => ({ sheet, claim }), [sheet, claim]);

  return (
    <ChatSheetContext.Provider value={value}>
      {children}
      {claims === 0 && <SheetHost>{sheet}</SheetHost>}
    </ChatSheetContext.Provider>
  );
}
