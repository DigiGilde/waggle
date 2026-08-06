import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { test as base } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const START_STACK = resolve(HERE, 'start-stack.sh');
const BASE_PORT = Number(process.env.WAGGLE_E2E_PORT ?? 18190);
const BOOT_TIMEOUT_MS = 90_000;

/**
 * One backend + one database per Playwright worker.
 *
 * The suite shares a single synthetic dev-user, so parallel workers on one
 * stack would count each other's cards. start-stack.sh already creates a
 * database per process, so a worker-scoped stack is full isolation without
 * touching backend code.
 */
async function waitForHealth(url: string, child: { exitCode: number | null }): Promise<void> {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`start-stack.sh exited with code ${child.exitCode} before becoming healthy`);
    }
    try {
      const resp = await fetch(`${url}/api/health`);
      if (resp.ok) return;
    } catch {
      // connection refused while uvicorn boots
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`backend at ${url} not healthy within ${BOOT_TIMEOUT_MS}ms`);
}

export const test = base.extend<object, { stackUrl: string }>({
  stackUrl: [
    // Playwright requires a destructuring pattern here, empty or not.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, workerInfo) => {
      const port = BASE_PORT + workerInfo.workerIndex;
      const url = `http://127.0.0.1:${port}`;
      const child = spawn('bash', [START_STACK], {
        env: {
          ...process.env,
          WAGGLE_E2E_PORT: String(port),
          // globalSetup built dist/ once; three workers building into the same
          // directory would race.
          SKIP_FRONTEND_BUILD: '1',
        },
        // Own process group, so teardown kills uv and the uvicorn it spawns.
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const log: string[] = [];
      child.stdout?.on('data', (b) => log.push(String(b)));
      child.stderr?.on('data', (b) => log.push(String(b)));

      try {
        await waitForHealth(url, child);
      } catch (err) {
        throw new Error(`backend on port ${port} never came up\n${log.join('')}`, { cause: err });
      }

      await use(url);

      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
    },
    { scope: 'worker' },
  ],

  baseURL: async ({ stackUrl }, use) => {
    await use(stackUrl);
  },
});

export { expect } from '@playwright/test';
