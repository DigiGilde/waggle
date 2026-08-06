import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const FRONTEND = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Build dist/ once, before any worker starts its own stack. VITE_DEV_LOGIN=1
 * ships the dev-login button that dev-login.spec.ts asserts on; a plain
 * production build tree-shakes it away.
 */
export default function globalSetup(): void {
  if (process.env.SKIP_FRONTEND_BUILD) return;
  execFileSync('npm', ['run', 'build:app'], {
    cwd: FRONTEND,
    env: { ...process.env, VITE_DEV_LOGIN: '1' },
    stdio: 'ignore',
  });
}
