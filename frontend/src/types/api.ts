// Every shape the backend publishes lives in `api.generated.ts`, which is
// derived from the Pydantic schemas and guarded by a CI gate. This file only
// gives those shapes the names the app uses.

import type {
  CardList as CardListRead,
  CardRead,
  CardSource as CardSourceValues,
  ChannelCandidate,
  MentionCandidate,
  Target,
} from './api.generated';

export type {
  AccountStatus,
  AccountStatusResponse,
  AccountsResponse,
  AutoFollowThreadsResponse,
  CancellationReason,
  CardAttachment,
  CardContent,
  CardContentResponse,
  CardSource,
  CardTrack,
  ChannelCandidate,
  ChannelContextResponse,
  ChannelHeader,
  ChannelPostsResponse,
  ChannelReadAllResponse,
  ChannelReadResponse,
  ChannelType,
  CurrentStatus,
  CurrentStatusList,
  CustomEmoji,
  DraftList,
  ImportResponse,
  MeResponse,
  MentionCandidate,
  MentionCandidatesResponse,
  MessageSentResponse,
  OutgoingDestination,
  OutgoingStateCounts,
  PlannedStatusCreate,
  PlannedStatusFields,
  PlannedStatusList,
  PlannedStatusRead,
  PostvakReply,
  PostvakReplyResponse,
  PostvakReplyScheduled,
  PromoteRequest,
  PromoteResponse,
  ReplyRequest,
  ReplyResponse,
  ResolveMentionsResponse,
  RetentionDays,
  ScheduledPostList,
  SearchHit,
  SearchHitCard,
  SearchRequest,
  SearchResponse,
  SettingsDiffEntry,
  Sidebar,
  SidebarCategory,
  SyncStatusEntry,
  Target,
  TargetList,
  TeamSidebar,
  ThreadAttachment,
  ThreadFollowResponse,
  ThreadMessage,
  ThreadPostsResponse,
  ThreadReadResponse,
  ThreadResponse,
  TriageChannelRule,
  TriageChannelRuleList,
  TriagePriority,
  TriageRuleCleared,
  TriageRuleRead,
  UnreadList,
  UnreadPostsResponse,
  UnreadRow,
  UnreadThread,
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

/** A source of typeahead candidates for one trigger. */
export interface CandidateSource<T> {
  fetch: (query: string) => Promise<T[]>;
}

/**
 * Mentions carry `accountId` on top of the shared shape: the avatar proxy
 * needs it and answers 422 without it, so a bare fetcher silently degrades
 * every row to initials.
 */
export interface MentionSource extends CandidateSource<MentionCandidate> {
  accountId: string | null;
}

export type ChannelSource = CandidateSource<ChannelCandidate>;
