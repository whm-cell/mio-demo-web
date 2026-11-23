// Standalone replacement for the optional neighboring mio-apifox test launcher.
// The database is used only for an empty, unique lifecycle marker schema, preserving
// the original E2E isolation/teardown assertions. All API responses use local fixture data.
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAudioFixture } from './audio-backend.mjs';

const directory = dirname(fileURLToPath(import.meta.url));
const mioRoot = resolve(directory, '../../../mio');
function databaseUrl() {
  if (process.env.MIO_TEST_DATABASE_URL) return process.env.MIO_TEST_DATABASE_URL;
  const path = resolve(mioRoot, '.env');
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const match = /^\s*MIO_TEST_DATABASE_URL\s*=\s*(.*?)\s*$/.exec(line);
      if (match) return match[1].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  throw new Error('MIO_TEST_DATABASE_URL required for isolated regression schema marker');
}
const requireFromMio = createRequire(resolve(mioRoot, 'package.json'));
const { Client } = requireFromMio('pg');
const client = new Client({ connectionString: databaseUrl() });
await client.connect();
const schema = 'apifox_sbx_' + randomUUID().replaceAll('-', '');
await client.query('CREATE SCHEMA ' + schema);
const fixture = createAudioFixture();
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  try {
    await fixture.close();
    await client.query('DROP SCHEMA ' + schema + ' CASCADE');
  } finally { await client.end(); }
}
try {
  const url = await fixture.listen(Number(process.env.MIO_SANDBOX_PORT || 4319));
  console.log(JSON.stringify({ status: 'sandbox_ready', url, kind: 'local-fixture' }));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void close().then(() => process.exit(0), () => process.exit(1)));
} catch (error) {
  await client.query('DROP SCHEMA ' + schema + ' CASCADE');
  await client.end();
  throw error;
}
