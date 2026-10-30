import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { test as base } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
const START_STACK = resolve(HERE, 'start-stack.sh');
const DROP_DB = resolve(HERE, 'drop-db.sh');
const BASE_PORT = Number(process.env.WAGGLE_E2E_PORT ?? 18190);
const BOOT_TIMEOUT_MS = 90_000;
const EXIT_TIMEOUT_MS = 10_000;

/**
 * One backend + one database per Playwright worker.
 *
 * The suite shares a single synthetic dev-user, so parallel workers on one
 * stack would count each other's cards. start-stack.sh already creates a
 * database per process, so a worker-scoped stack is full isolation without
 * touching backend code.
 */
/**
 * start-stack.sh cannot drop its own database: it ends in `exec uvicorn`, so
 * no shell survives to trap anything, and the teardown below SIGKILLs the
 * process group. Without this, every run left one database per worker behind -
 * 76 of them, 641MB, by the time anyone counted.
 *
 * Never throws: a leaked database costs disk, a throwing teardown costs a red
 * run for a reason that has nothing to do with the tests.
 */
function dropDatabase(dbName: string): void {
  try {
    execFileSync('bash', [DROP_DB, dbName], { stdio: 'ignore' });
  } catch {
    // Postgres unreachable, or already gone. The next run with this name drops
    // it (start-stack.sh does DROP ... IF EXISTS before CREATE).
  }
}

function portInUse(port: number): Promise<boolean> {
  return new Promise<boolean>((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') resolvePort(true);
      else reject(err);
    });
    probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      probe.close(() => resolvePort(false));
    });
  });
}

// A leftover backend would pass waitForHealth and serve its old database.
async function assertPortFree(port: number, workerIndex: number): Promise<void> {
  if (!(await portInUse(port))) return;
  throw new Error(
    `port ${port} (WAGGLE_E2E_PORT ${BASE_PORT} + worker ${workerIndex}) is already in use, ` +
      'probably by a backend left over from an earlier e2e run. Find it with ' +
      `\`ss -ltnp 'sport = :${port}'\` (Linux) or \`lsof -nP -iTCP:${port} -sTCP:LISTEN\` (macOS) ` +
      'and stop it, or set WAGGLE_E2E_PORT to another base port.',
  );
}

// Not kill(-pgid, 0): without a reaping init (CI container) uvicorn stays a zombie.
async function killStack(child: ChildProcess, port: number): Promise<void> {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
  const deadline = Date.now() + EXIT_TIMEOUT_MS;
  const exited = child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : once(child, 'exit');
  await Promise.race([exited, new Promise((r) => setTimeout(r, EXIT_TIMEOUT_MS))]);
  while (await portInUse(port)) {
    if (Date.now() > deadline) {
      throw new Error(`port ${port} still in use ${EXIT_TIMEOUT_MS}ms after killing backend process group ${child.pid}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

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
      await assertPortFree(port, workerInfo.workerIndex);
      // Named here so teardown can drop exactly this one. Per process and per
      // worker: two worktrees running against the same Postgres must not
      // collide.
      const dbName = `waggle_e2e_${process.pid}_${workerInfo.workerIndex}`;
      const child = spawn('bash', [START_STACK], {
        env: {
          ...process.env,
          WAGGLE_E2E_DB: dbName,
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
      const pgid = child.pid;
      // For a worker that exits without reaching the teardown below.
      const killOnExit = () => {
        if (pgid === undefined) return;
        try {
          process.kill(-pgid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      process.once('exit', killOnExit);
      const stop = async () => {
        try {
          await killStack(child, port);
        } finally {
          process.off('exit', killOnExit);
          dropDatabase(dbName);
        }
      };

      try {
        await waitForHealth(url, child);
      } catch (err) {
        await stop();
        throw new Error(`backend on port ${port} never came up\n${log.join('')}`, { cause: err });
      }

      await use(url);
      await stop();
    },
    { scope: 'worker' },
  ],

  baseURL: async ({ stackUrl }, use) => {
    await use(stackUrl);
  },

  // A test can end while a route handler is still awaiting (the card-content
  // stub fetches /api/cards), and closing the context then fails that test.
  page: async ({ page }, use) => {
    await use(page);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  },
});

export { expect } from '@playwright/test';
