import { z } from "zod";
import { randomUUID } from "../../shared";
import type { FileAttachment } from "./fileSystem";

/**
 * Where the chat keeps what must survive closing the app. AsyncStorage and
 * `expo-sqlite/kv-store` fit as they are.
 */
export interface AjoraStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
  removeItem(key: string): Promise<unknown> | unknown;
}

interface Content {
  text: string;
  attachments: FileAttachment[];
}

/** Sent, but not known to have reached the server. */
interface SentMessage extends Content {
  id: string;
  threadId: string;
}

export interface Draft extends Content {
  /** The id under which this very content was sent before, without success. */
  messageId?: string;
  /** Oldest first. */
  sent?: SentMessage[];
  /** Changes when the content was replaced by something else than typing. */
  revision: number;
}

const WRITE_DELAY_MS = 300;
/** Of the threads that changed last. */
const MAX_DRAFTS = 50;

const EMPTY: Draft = { text: "", attachments: [], revision: 0 };

const attachmentSchema = z
  .object({
    id: z.string(),
    uri: z.string(),
    displayName: z.string(),
    mimeType: z.string(),
    type: z.enum(["image", "file", "document"]),
    uploadState: z.string(),
  })
  .passthrough()
  .transform((file) => file as unknown as FileAttachment);
const contentSchema = z.object({
  text: z.string(),
  attachments: z.array(attachmentSchema),
});
const storedSchema = z.object({
  version: z.literal(1),
  drafts: z.array(
    z.tuple([
      z.string(),
      contentSchema.extend({
        messageId: z.string().optional(),
        sent: z
          .array(contentSchema.extend({ id: z.string(), threadId: z.string() }))
          .optional(),
      }),
    ]),
  ),
});

const isBlank = ({ text, attachments }: Content) =>
  !text.trim() && attachments.length === 0;

const joinSent = (
  earlier: SentMessage[] = [],
  later: SentMessage[] = [],
): SentMessage[] | undefined => {
  const sent = [...earlier, ...later];
  return sent.length > 0 ? sent : undefined;
};

/**
 * What the user wrote and has not sent, for each thread.
 *
 * A message stays here until the server is known to have it, so that it is not
 * lost when the app is closed at the wrong moment. Then it returns to the
 * composer; whether to send it again is up to the user.
 */
export class DraftStore {
  /** The one that changed last is the last. */
  private drafts = new Map<string, Draft>();
  private readonly beingSent = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private revision = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isChanged = false;
  private writing: Promise<void> | undefined;

  /** Whether the stored drafts are there. */
  isLoaded: boolean;

  constructor(
    private readonly storage?: AjoraStorage,
    private readonly key = "ajora",
    private readonly onError: (error: unknown) => void = () => {},
  ) {
    this.isLoaded = !storage;
  }

  async load(): Promise<void> {
    if (this.isLoaded) return;
    try {
      const value = await this.storage?.getItem(this.key);
      if (this.isLoaded) return;
      if (value) {
        const typedSince = this.drafts;
        this.drafts = new Map(
          storedSchema
            .parse(JSON.parse(value))
            .drafts.map(([slot, draft]) => [
              slot,
              { ...draft, revision: ++this.revision },
            ]),
        );
        for (const [slot, draft] of typedSince) {
          const stored = this.get(slot);
          this.drafts.set(slot, {
            ...draft,
            ...(isBlank(draft) && {
              text: stored.text,
              attachments: stored.attachments,
              messageId: stored.messageId,
              revision: stored.revision,
            }),
            sent: joinSent(stored.sent, draft.sent),
          });
        }
      }
    } catch (error) {
      // Drafts still work until the app is closed.
      this.onError(error);
    }
    this.isLoaded = true;
    if (this.isChanged) this.scheduleWrite();
    this.notify();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  get(slot: string): Draft {
    return this.drafts.get(slot) ?? EMPTY;
  }

  setText(slot: string, text: string): void {
    const draft = this.get(slot);
    if (draft.text === text) return;
    this.set(slot, { ...draft, text, messageId: undefined });
  }

  setAttachments(slot: string, attachments: FileAttachment[]): void {
    const draft = this.get(slot);
    if (draft.attachments === attachments) return;
    if (attachments.length === 0 && draft.attachments.length === 0) return;
    const isSame =
      attachments.length === draft.attachments.length &&
      attachments.every(({ id }, index) => id === draft.attachments[index]!.id);
    this.set(slot, {
      ...draft,
      attachments,
      messageId: isSame ? draft.messageId : undefined,
    });
  }

  /** The composer was emptied to send this. Returns the id for the message. */
  send(slot: string, threadId: string, content: Content): string {
    const { messageId, revision, sent } = this.get(slot);
    // The server recognises a message that did arrive the first time.
    const id = messageId ?? randomUUID();
    this.beingSent.add(id);
    this.set(slot, {
      ...EMPTY,
      revision,
      sent: joinSent(sent, [{ ...content, id, threadId }]),
    });
    // The app may be closed before a delayed write.
    void this.flush();
    return id;
  }

  /** The request ended, whatever came of it. */
  endSending(id: string): void {
    this.beingSent.delete(id);
  }

  isBlank(slot: string): boolean {
    return isBlank(this.get(slot));
  }

  /** The messages whose fate is unknown, without those just being sent. */
  getUncertain(slot: string): SentMessage[] {
    const { sent = [] } = this.get(slot);
    return sent.filter(({ id }) => !this.beingSent.has(id));
  }

  /** The server has these messages. */
  confirm(messageIds: ReadonlySet<string>): void {
    for (const [slot, draft] of [...this.drafts]) {
      const open = draft.sent?.filter(({ id }) => !messageIds.has(id));
      if (open && open.length < draft.sent!.length) {
        this.set(slot, { ...draft, sent: joinSent(open) });
      }
    }
  }

  /** The server does not have the message, so it goes back to the composer. */
  takeBack(slot: string, id: string): void {
    const draft = this.get(slot);
    const sent = draft.sent?.find((message) => message.id === id);
    if (!sent) return;
    const isFree = isBlank(draft);
    this.set(slot, {
      text: isFree ? sent.text : [sent.text, draft.text].join("\n\n").trim(),
      attachments: [...sent.attachments, ...draft.attachments],
      messageId: isFree ? id : undefined,
      sent: joinSent(draft.sent!.filter((message) => message !== sent)),
      revision: ++this.revision,
    });
  }

  /** Write what is not written yet, e.g. because the app may be closed soon. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    // Before that, it would replace what is stored.
    if (!this.storage || !this.isLoaded) return;
    // One at a time, or an older one could finish last.
    while (this.writing) await this.writing;
    if (!this.isChanged) return;
    this.isChanged = false;
    this.writing = this.write().finally(() => (this.writing = undefined));
    await this.writing;
  }

  private async write(): Promise<void> {
    try {
      if (this.drafts.size === 0) {
        await this.storage!.removeItem(this.key);
        return;
      }
      const drafts = [...this.drafts].map(
        ([slot, { revision: _, ...draft }]) => [slot, draft],
      );
      await this.storage!.setItem(
        this.key,
        JSON.stringify({ version: 1, drafts }),
      );
    } catch (error) {
      this.onError(error);
    }
  }

  private set(slot: string, draft: Draft): void {
    this.drafts.delete(slot);
    if (!isBlank(draft) || draft.sent) this.drafts.set(slot, draft);
    while (this.drafts.size > MAX_DRAFTS) {
      this.drafts.delete(this.drafts.keys().next().value!);
    }
    this.isChanged = true;
    this.scheduleWrite();
    this.notify();
  }

  private scheduleWrite(): void {
    this.timer ??= setTimeout(() => void this.flush(), WRITE_DELAY_MS);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
