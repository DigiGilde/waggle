export type CardTrack = 'inbox' | 'reading_list';
export type CardSource = 'mattermost';
export type CleanupStatus =
  | 'not_applicable'
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed';

export interface MattermostAttachment {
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
  auto_done_reason?: 'externally_unsaved' | 'externally_deleted';
  attachments?: MattermostAttachment[];
}

export interface Reactor {
  user_id: string;
  display_name: string;
  username: string;
  avatar_version: number;
  mine: boolean;
}

export interface ReactionGroup {
  emoji: string;
  count: number;
  mine: boolean;
  // Optional: optimistic updates and pre-reactors thread payloads omit it.
  reactors?: Reactor[];
}

export interface ThreadMessage {
  post_id: string;
  author_id: string;
  author_username: string;
  author_display_name: string;
  // MM avatar version (last_picture_update ms). Absent on threads fetched
  // before this field existed; treat as no version.
  author_avatar_version?: number;
  message: string;
  posted_at: string;
  is_root: boolean;
  is_saved: boolean;
  attachments?: MattermostAttachment[];
  reactions: ReactionGroup[];
}

export interface MentionCandidate {
  id: string;
  username: string;
  display_name: string;
  avatar_version: number;
}

export interface MentionCandidatesResponse {
  users: MentionCandidate[];
}

export interface ResolvedMentionUser {
  user_id: string;
  username: string;
  display_name: string;
  avatar_version: number;
  position: string;
}

export interface ResolveMentionsResponse {
  // Keyed by lowercase username; absent = not a channel member -> stay literal.
  users: Record<string, ResolvedMentionUser>;
}

export interface ThreadResponse {
  messages: ThreadMessage[];
  root_post_id: string;
  saved_post_id: string;
  // Current user's MM identity, for the optimistic "Jij" reactor entry.
  current_user?: Reactor;
}

export interface Card {
  id: string;
  account_id: string | null;
  source: CardSource;
  source_id: string;
  track: CardTrack;
  position: number;
  // ISO timestamp set when the user starts working on a card (inbox only).
  // Null = unstarted.
  started_at: string | null;
  // ISO timestamp set when the card is completed (done / read).
  // Null = not completed.
  completed_at: string | null;
  bubble_up_at: string | null;
  is_bubbled: boolean;
  viewed_at: string | null;
  cleanup_status: CleanupStatus;
  cleanup_attempts: number;
  cleanup_last_error: string | null;
  cleanup_last_attempt_at: string | null;
  // ISO timestamp when the cleanup tick-loop fires the MM unsave. Set to
  // ~now+10s when the card transitions to done. Null otherwise.
  cleanup_scheduled_at: string | null;
  source_data: MattermostSourceData | Record<string, unknown>;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface CardList {
  items: Card[];
  total: number;
  has_more: boolean;
}

export interface AccountStatus {
  id: string;
  provider: 'mattermost';
  connected: boolean;
  base_url: string;
  // Server-computed: user label, or base_url host fallback. Always present.
  label: string;
  status: 'ok' | 'expired' | 'error' | null;
  status_detail: string | null;
  username: string | null;
  last_verified_at: string | null;
}

export interface AccountsResponse {
  accounts: AccountStatus[];
}

export type RetentionDays = 30 | 90 | 180 | 365;

export interface Settings {
  sync_interval_seconds: number;
  theme: 'system' | 'light' | 'dark';
  open_links_in_desktop_app: boolean;
  hints_seen: string[];
  // null means "do not clean up this category", not "unset".
  retention_finished_posts_days: RetentionDays | null;
  retention_completed_cards_days: RetentionDays | null;
}

export interface SyncStatusEntry {
  provider: CardSource;
  last_started_at: string | null;
  last_finished_at: string | null;
  last_status: 'success' | 'error' | null;
  last_error: string | null;
}

export interface SyncStatus {
  mattermost: SyncStatusEntry;
}

// ---------- Outgoing posts (drafts + scheduled) -------------------------

export interface OutgoingFile {
  ref: string;
  name: string;
  mime: string;
  size: number;
}

export interface Draft {
  id: string;
  // null for the new-message draft; set for a reply draft on a card.
  card_id: string | null;
  content: string;
  files: OutgoingFile[];
  updated_at: string;
  // Target of a new-message draft (all null for a reply draft).
  channel_type?: string | null;
  channel_display_name?: string | null;
  team_display_name?: string | null;
  dm_display_name?: string | null;
}

export interface DraftList {
  items: Draft[];
}

export type ScheduledPostState =
  | 'scheduled'
  | 'sending'
  | 'sent'
  | 'cancelled'
  | 'failed';

export type CancellationReason =
  | 'cancelled_by_user'
  | 'thread_changed'
  | 'token_expired'
  | 'mm_failure'
  | null;

export interface ScheduledPost {
  id: string;
  // null for a new-message row (a new message composed outside a saved card).
  card_id: string | null;
  account_id: string | null;
  // Denormalised target, present on new-message rows (and mirrored on card rows).
  channel_id: string | null;
  channel_type: string | null;
  channel_display_name: string | null;
  team_display_name: string | null;
  state: ScheduledPostState;
  content: string;
  scheduled_at: string | null;
  sequence: number;
  abort_on_thread_change: boolean;
  mark_card_done_on_send: boolean;
  cancellation_reason: CancellationReason;
  cancellation_detail: string | null;
  files: OutgoingFile[];
  sent_post_id: string | null;
  sending_attempts: number;
  last_error: string | null;
  last_attempt_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ScheduledPostList {
  items: ScheduledPost[];
}

// ---------- New-message composer (new message) ----------

// 'channel' = O/P, 'conversation' = existing D/G, 'person' = start a new DM.
export type TargetKind = 'channel' | 'conversation' | 'person';

// Whitelist mirror of the backend Target: plain-text names only, no avatar URL
// (the frontend builds /api/mm/avatar/{mm_user_id}?v={avatar_version} itself).
export interface Target {
  kind: TargetKind;
  display_name: string;
  channel_id: string | null;
  channel_type: string | null;
  team_id: string | null;
  team_display_name: string | null;
  mm_user_id: string | null;
  username: string | null;
  avatar_version: number;
  last_viewed_at: number;
  last_post_at: number;
}

export interface TargetList {
  items: Target[];
}

// The one new-message draft (singleton per user). Target is EITHER a channel
// (channel_id + names), OR a person (dm_user_id + dm_display_name), OR neither.
export interface NewMessageDraft {
  id: string;
  content: string;
  files: OutgoingFile[];
  account_id: string | null;
  channel_id: string | null;
  channel_type: string | null;
  channel_display_name: string | null;
  team_display_name: string | null;
  dm_user_id: string | null;
  dm_display_name: string | null;
  updated_at: string;
}

export interface MessageSentResponse {
  post_id: string;
  channel_id: string;
}
