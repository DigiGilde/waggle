/// <reference types="vite/client" />

interface ImportMetaEnv {
  // "1" only in the dev server, the preview container and the e2e stack;
  // unset in a real production build so the dev-login code is tree-shaken.
  readonly VITE_DEV_LOGIN?: string;
}
