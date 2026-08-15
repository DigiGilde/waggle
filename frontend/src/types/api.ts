// Every shape the backend publishes lives in `api.generated.ts`, which is
// derived from the Pydantic schemas and guarded by a CI gate. This file only
// gives those shapes the names the app uses.

import type {
  CardList as CardListRead,
  CardRead,
  CardSource as CardSourceValues,
  MentionCandidate,
  Target,
} from './api.generated';

export type {
  AccountStatus,
  AccountStatusResponse,
  AccountsResponse,
  CancellationReason,
  CardAttachment,
  CardContent,
  CardContentResponse,
  CardSource,
  CardTrack,
  ChannelContextResponse,
  ChannelType,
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
  CardSourceData as MattermostSourceData,
  DraftRead as Draft,
  NewMessageDraftRead as NewMessageDraft,
  OutgoingFileRef as OutgoingFile,
  OutgoingState as ScheduledPostState,
  ResolvedMention as ResolvedMentionUser,
  ScheduledPostRead as ScheduledPost,
  SettingsRead as Settings,
  ConfigResponse as ClientConfig,
  DevUser,
  ThreadReactionGroup as ReactionGroup,
  ThreadReactor as Reactor,
} from './api.generated';

// The backend types `Target.kind` inline, so the generated file has no separate
// name for it.
export type TargetKind = Target['kind'];

// `source_data` now has a backend model, but it describes one source. The
// check below fails the build on the day that stops being true, because a
// second source means a second shape and `CardSourceData` has to become a
// discriminated union.
type Assert<T extends true> = T;
export type CardSourceIsStillSingular = Assert<
  CardSourceValues extends 'mattermost' ? true : false
>;

export type Card = CardRead;

export type CardList = CardListRead;

/** Resolves @-mention candidates for a query, scoped to a channel by the caller. */
export type MentionFetcher = (query: string) => Promise<MentionCandidate[]>;

/**
 * Everything an editor needs to offer @-mentions. One value, not two props: the
 * avatar proxy needs `accountId` and answers 422 without it, so a fetcher on its
 * own silently degrades every row to initials.
 */
export interface MentionSource {
  fetch: MentionFetcher;
  accountId: string | null;
}
