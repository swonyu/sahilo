import test from 'node:test';
import assert from 'node:assert/strict';
import { mountChangelog, renderChangelog } from './changelog.mjs';
import { appRelease } from './release.mjs';
import { readFile } from 'node:fs/promises';

test('release notes use this version and a local stylesheet', async () => {
  const page = renderChangelog();
  assert.ok(page.includes(appRelease.label));
  assert.match(page, /href="\/changelog-assets\/changelog.css"/);
  assert.doesNotMatch(page, /https?:|<script|file:|data:/);
  assert.ok((await readFile(new URL('./changelog-assets/changelog.css', import.meta.url))).length > 0);
});
test('both release routes require a session', () => {
  const handlers = [];
  const requireAuth = () => {};
  mountChangelog({ get: (...args) => handlers.push(args) }, { requireAuth });
  assert.equal(handlers.length, 2);
  assert.ok(handlers.every(([, guard]) => guard === requireAuth));
});
