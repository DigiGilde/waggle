// Regenerates src/types/api.generated.ts from the backend's OpenAPI document.
// Run it with `npm run gen:types` (or `just gen-types` from the repo root).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = resolve(frontendDir, '..', 'backend');
const documentPath = resolve(frontendDir, 'node_modules/.tmp/openapi.json');
const outputPath = resolve(frontendDir, 'src/types/api.generated.ts');

const HEADER = `/**
 * Generated from the backend's OpenAPI document. Do not edit by hand.
 *
 * Regenerate with \`just gen-types\` (or \`cd frontend && npm run gen:types\`)
 * and commit the result; CI fails when this file and the backend schemas
 * disagree.
 */
`;

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`gen-types: \`${command} ${args.join(' ')}\` failed`);
    process.exit(result.status ?? 1);
  }
}

mkdirSync(dirname(documentPath), { recursive: true });
run('uv', ['run', 'python', '-m', 'devtools.dump_openapi', documentPath], backendDir);
// Bare aliases per schema (`CardRead` instead of `components["schemas"]["CardRead"]`).
// `npm exec --no`, not `npx`: npx silently fetches the newest release from the
// registry when node_modules is absent, which floats past the pinned version.
run(
  'npm',
  [
    'exec',
    '--no',
    '--',
    'openapi-typescript',
    documentPath,
    '--root-types',
    '--root-types-no-schema-prefix',
    '--output',
    outputPath,
  ],
  frontendDir,
);

writeFileSync(outputPath, HEADER + readFileSync(outputPath, 'utf8'), 'utf8');

// Root-type names are sanitised to identifiers, so two schemas can collapse
// onto one alias (`Thing-Input` and `ThingInput`, or `HTTPValidationError` and
// `HttpValidationError`). The generator resolves that last-wins, drops the
// loser and exits 0, and the drift gate sees a file that changed and was
// committed. Counting is the only thing that notices.
const schemaCount = Object.keys(
  JSON.parse(readFileSync(documentPath, 'utf8')).components?.schemas ?? {},
).length;
const aliasCount = [
  ...readFileSync(outputPath, 'utf8').matchAll(/^export type (\w+) = components\['schemas'\]/gm),
].length;
if (aliasCount !== schemaCount) {
  console.error(
    `gen-types: ${schemaCount} schemas but ${aliasCount} root aliases. ` +
      'Two schema names collide once sanitised to identifiers; rename one.',
  );
  process.exit(1);
}
