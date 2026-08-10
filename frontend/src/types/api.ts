// Every shape the backend publishes lives in `api.generated.ts`, which is
// derived from the Pydantic schemas and guarded by a CI gate. This file only
// gives those shapes the names the app uses.

import type {
  CardList as CardListRead,
  CardRead,
  CardSource as CardSourceValues,
  Target,
} from './api.generated';

export type {
  AccountStatus,
  AccountStatusResponse,
  AccountsResponse,
  CancellationReason,
  CardSource,
  CardTrack,
  ChannelType,
  DevUser,
  DraftList,
  ImportResponse,
  MeResponse,
  MentionCandidate,
  MentionCandidatesResponse,
  MessageSentResponse,
  OutgoingStateCounts,
  ResolveMentionsResponse,
  RetentionDays,
  ScheduledPostList,
  SettingsDiffEntry,
  SyncStatusEntry,
  Target,
  TargetList,
  ThreadAttachment,
  ThreadMessage,
  ThreadResponse,
} from './api.generated';

export type {
  CardCleanupStatus as CleanupStatus,
  ConfigResponse as ClientConfig,
  DraftRead as Draft,
  NewMessageDraftRead as NewMessageDraft,
  OutgoingFileRef as OutgoingFile,
  OutgoingState as ScheduledPostState,
  ResolvedMention as ResolvedMentionUser,
  ScheduledPostRead as ScheduledPost,
  SettingsRead as Settings,
  ThreadReactionGroup as ReactionGroup,
  ThreadReactor as Reactor,
} from './api.generated';

// The backend types `Target.kind` inline, so the generated file has no separate
// name for it.
export type TargetKind = Target['kind'];

// FastAPI describes `source_data` as an opaque JSON object. Narrowing it here
// holds only while a card has one possible source; the check below fails the
// build on the day that stops being true, because a second source means
// `source_data` has a second shape and this has to become a discriminated union.
type Assert<T extends true> = T;
export type CardSourceIsStillSingular = Assert<
  CardSourceValues extends 'mattermost' ? true : false
>;

// The overlay also assumes the backend still publishes source_data as an opaque
// object. Omit would happily discard a real generated type and put the guess
// below in its place, so the day it gets a model this fails instead.
export type CardSourceDataIsStillOpaque = Assert<
  Record<string, unknown> extends CardRead['source_data'] ? true : false
>;

// Pick, not a bare key, so renaming the field upstream breaks here instead of
// leaving the overlay supplying something with nothing behind it.
export type Card = Omit<CardRead, keyof Pick<CardRead, 'source_data'>> & {
  source_data: MattermostSourceData;
};

export type CardList = Omit<CardListRead, keyof Pick<CardListRead, 'items'>> & { items: Card[] };

// ---------- Shapes the backend does not publish -------------------------

// What travels inside `card.source_data`, which FastAPI describes as a bare
// JSON object. It stays hand-written on purpose: rows synced before a field
// existed still carry the older shape, so a model would have to mark those
// fields optional and would say less than this does. A `?` below is either a
// version of the payload still in the database or a key an imported bundle
// may omit; say which where it is not obvious. Change it together with the
// sync code that writes it.

// Wider than the generated `ThreadAttachment`: it carries the pixel dimensions
// the thread payload leaves out. Every key has been written by sync since the
// first commit; `kind`/`size` are optional because import copies
// `source_data` verbatim, so a bundle can leave them out.
export interface CardAttachment {
  id: string;
  name: string;
  mime_type: string;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  kind?: 'image' | 'pdf' | 'other';
}

export interface MattermostSourceData {
  post_id: string;
  channel_id: string;
  channel_name: string;
  channel_display_name?: string;
  channel_type?: string;
  team_name: string;
  permalink: string;
  author_id?: string;
  author_username: string;
  author_display_name: string;
  // MM avatar version (last_picture_update ms). Absent on cards synced
  // before this field; the UI treats a missing value as no version.
  author_avatar_version?: number;
  message: string;
  posted_at: string;
  thread_root_id: string | null;
  // Number of replies in the thread. Absent for cards synced before the
  // thread-feature; treat as 0 in the UI.
  reply_count?: number;
  // MM last-edit timestamp (ms), used to detect edits between sync cycles.
  update_at_ms?: number;
  auto_done_reason?: 'externally_unsaved' | 'externally_deleted';
  attachments?: CardAttachment[];
}
