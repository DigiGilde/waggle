// Plain-TS module so Playwright e2e specs can import without a Vue/Vite
// transformer. The .vue component re-exports this constant.

// How many files may be attached to one outgoing message (the composer upload
// cap). Mattermost's hard per-post limit is 10; mirrors the backend
// MAX_FILE_REFS in schemas/outgoing_post.py, keep in sync.
export const MAX_ATTACHMENTS = 10;

// How many already-sent attachments a card shows before a "+N" overflow badge.
// Tied to the upload cap: a message can never carry more than MAX_ATTACHMENTS,
// so the overflow badge only ever appears if that ceiling is later raised -
// a deliberate cut-off point rather than a separate magic number.
export const MAX_VISIBLE_ATTACHMENTS = MAX_ATTACHMENTS;
