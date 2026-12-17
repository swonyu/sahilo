import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { summarizeTorboxAccount, createTorboxReader } from './integrations/torbox.mjs';

test('TorBox response contains only approved summary fields', () => {
  const result = summarizeTorboxAccount(
    {
      plan: 2,
      email: 'private@example.test',
      api_key: 'secret',
      settings: {
        mega_password: 'secret',
        webhook_url: 'secret',
        rss_notifications: true,
        stremio_disable_your_media_streams: false,
      },
    },
    [
      {
        name: 'Anime',
        type: 'torrent',
        url: 'secret',
        do_regex: '(?!)',
        status: 'active',
        scan_interval: 60,
      },
    ],
  );
  assert.equal(result.plan, 'Pro');
  assert.equal(result.settings.personalMedia, true);
  assert.equal(result.feeds[0].reviewOnly, true);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.ok(!JSON.stringify(result).includes('@example'));
});

test('TorBox credentials are per-account; requests coalesce and do not follow redirects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-test-'));
  try {
    await writeFile(join(dir, 'owner.json'), JSON.stringify({ apiKey: 'synthetic-test-key-1234' }));
    let calls = 0;
    const read = createTorboxReader({
      directory: dir,
      fetchImpl: async (url, options) => {
        calls++;
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers.Authorization, 'Bearer synthetic-test-key-1234');
        assert.ok(url.startsWith('https://api.torbox.app/v1/api/'));
        return Response.json({
          success: true,
          data: url.includes('user/me') ? { plan: 2, settings: {} } : [],
        });
      },
    });
    const [a, b] = await Promise.all([read('owner'), read('owner')]);
    assert.deepEqual(a, b);
    assert.equal(calls, 2);
    assert.deepEqual(await read('viewer'), { connected: false });
    assert.equal(calls, 2);
    await assert.rejects(read('../owner'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
