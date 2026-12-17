/* Owner-only operational view. Browser reports are observations, not packet traces. */
(() => {
  const escape = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
  const value = (n, unit = '', digits = 1) =>
    n === null || n === undefined
      ? 'Unavailable'
      : typeof n === 'number'
        ? `${n.toLocaleString(undefined, { maximumFractionDigits: digits })}${unit}`
        : escape(n);
  const bytes = (n) =>
    n === null || n === undefined
      ? 'Unavailable'
      : n >= 1024 ** 3
        ? value(n / 1024 ** 3, ' GiB')
        : n >= 1024 ** 2
          ? value(n / 1024 ** 2, ' MiB')
          : value(n / 1024, ' KiB');
  const yesNo = (n) => (n === null || n === undefined ? 'Unavailable' : n ? 'Yes' : 'No');
  const fields = (rows) =>
    `<dl class="monitor-facts">${rows.map(([label, content]) => `<div><dt>${escape(label)}</dt><dd>${content}</dd></div>`).join('')}</dl>`;
  const time = (n) =>
    n === null || n === undefined
      ? 'Unavailable'
      : `${Math.floor(n / 3600) ? `${Math.floor(n / 3600)}:` : ''}${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(Math.floor(n) % 60).padStart(2, '0')}`;
  let timer,
    controller,
    generation = 0,
    latest;

  function markup() {
    return `<div class="monitor-page"><header class="page-head"><div><span class="eyebrow">OWNER WORKSPACE</span><h1>Playback monitor</h1><p class="subtitle">Who is watching, what the player sees, and how the website is running.</p></div><div class="head-actions"><button class="button" id="monitor-refresh">Refresh now</button><button class="button" id="monitor-export" disabled>Export diagnostics</button></div></header>
      <p class="monitor-freshness" id="monitor-freshness">Connecting to diagnostics…</p><p id="monitor-error" role="alert" hidden></p>
      <div id="monitor-totals" class="monitor-totals" aria-label="Current activity"></div>
      <section class="monitor-section" aria-labelledby="watching-heading"><div class="section-head"><h2 id="watching-heading">Watching now</h2><span>Updates every 10 seconds</span></div><div id="monitor-viewers"><p class="empty">Loading player reports…</p></div></section>
      <section class="monitor-section" aria-labelledby="usage-heading"><h2 id="usage-heading">Last 24 hours</h2><div id="monitor-usage"></div><p class="monitor-note">Watching time is an estimate. Missing reports do not prove inactivity.</p></section>
      <section class="monitor-section" aria-labelledby="accounts-heading"><h2 id="accounts-heading">Website accounts</h2><div id="monitor-accounts" class="monitor-accounts"></div><p class="monitor-note">One website login loads the shared add-ons. A signed-in session is not proof that someone is watching.</p></section>
      <section class="monitor-section" aria-labelledby="host-heading"><h2 id="host-heading">Website server</h2><p class="monitor-note">Cloudflare → Tailscale relay → this PC’s gateway. Video travels separately from the provider to the viewer.</p><div id="monitor-host">Loading host measurements…</div></section>
      <details class="monitor-limits"><summary>Measurement sources, privacy and limits</summary><p>Player reports belong to the authenticated website account. A report becomes stale after 45 seconds without an update; background tabs can be delayed. It disappears after 15 minutes, sign-out, account revocation or a server restart. Live diagnostics stay in memory. Private hourly usage totals and title names are retained for 7 days; no IP addresses or device details are retained in those totals.</p><p>Resolution and frame counts come from the browser’s video element. Codec, surround and HDR labels describe the offered file; they do not prove actual decoder or speaker output. Native/cast players may expose fewer measurements.</p><p>Connection speed and RTT are browser estimates. Gateway round-trip measures the website request, not the video CDN. This dashboard cannot measure unavailable CDN throughput, Wi-Fi signal, router/N100 health, VPN status, GPU decoder use, hardware temperatures or audio-output devices.</p><p>Host CPU/memory describes the OS environment visible to Docker (WSL here). Network counters describe this gateway container and exclude direct provider video. Hardware health for the original home server is unavailable while it is offline.</p><p>Only the owner can view or export this page. An export includes usernames, titles, device information and viewer IP addresses. Keep it private. Passwords, cookies, provider keys and full media URLs are excluded.</p></details></div>`;
  }

  function playerSummary(row) {
    const state = row.stale ? 'Stale report' : row.state.replaceAll('-', ' ');
    return `<span class="monitor-person"><strong dir="auto">${escape(row.username)}</strong><span dir="auto">${escape(row.title || 'Title unavailable')}</span><small>${escape(row.episode || row.mediaType || '')}</small></span><span class="monitor-state ${!row.stale && row.state === 'playing' ? 'is-playing' : !row.stale && ['error', 'buffering'].includes(row.state) ? 'needs-attention' : ''}">${escape(state)}</span>`;
  }
  function playerDetails(row) {
    const age = Math.max(0, (Date.now() - row.updatedAt) / 1000);
    return `<div class="monitor-detail-grid"><section><h3>Playback</h3>${fields([
      ['Position / duration', `${time(row.timeSeconds)} / ${time(row.durationSeconds)}`],
      ['Buffered ahead', value(row.bufferSeconds, ' s')],
      [
        'Decoded dimensions',
        row.width && row.height ? `${row.width} × ${row.height}` : 'Unavailable',
      ],
      [
        'Frames dropped / total',
        `${value(row.droppedFrames, '', 0)} / ${value(row.totalFrames, '', 0)}`,
      ],
      ['Speed', value(row.playbackRate, '×')],
      ['Player engine', value(row.engine)],
      [
        'Ready / network state',
        `${value(row.readyState, '', 0)} / ${value(row.networkState, '', 0)}`,
      ],
      ['Error code', row.errorCode ? escape(row.errorCode) : 'None reported'],
    ])}</section><section><h3>Audio & offered source</h3>${fields([
      ['Volume / muted', `${value(row.volume, '%', 0)} / ${yesNo(row.muted)}`],
      ['Selected audio track', value(row.audioTrack)],
      ['Audio language', value(row.audioLanguage)],
      ['Available audio tracks', value(row.audioTrackCount, '', 0)],
      [
        'Source audio label',
        [row.audioCodecLabel, row.audioChannelsLabel].filter(Boolean).map(escape).join(' · ') ||
          'Unavailable',
      ],
      [
        'Source video label',
        [row.sourceQuality, row.videoCodecLabel, row.hdrLabel]
          .filter(Boolean)
          .map(escape)
          .join(' · ') || 'Unavailable',
      ],
      ['Provider', value(row.provider)],
      ['Media host (hostname only)', value(row.sourceHost)],
    ])}</section><section><h3>Viewer device & network</h3>${fields([
      ['Browser / OS', `${value(row.browser)} / ${value(row.platform)}`],
      ['Logical CPU cores', value(row.deviceCores, '', 0)],
      ['Approximate device memory', value(row.deviceMemoryGB, ' GiB')],
      [
        'Screen size (CSS pixels)',
        row.screenWidth && row.screenHeight
          ? `${row.screenWidth} × ${row.screenHeight}`
          : 'Unavailable',
      ],
      [
        'Connection',
        [row.connectionType, row.effectiveType].filter(Boolean).map(escape).join(' · ') ||
          'Unavailable',
      ],
      ['Estimated connection speed', value(row.networkDownlinkMbps, ' Mbps')],
      ['Estimated connection RTT', value(row.networkRttMs, ' ms')],
      ['Gateway round-trip', value(row.gatewayRttMs, ' ms')],
      ['Online / save data', `${yesNo(row.online)} / ${yesNo(row.saveData)}`],
      ['Tab visibility', value(row.visibility)],
      ['Viewer IP', value(row.clientIp)],
      ['Last report', `${value(age, ' s')} ago`],
    ])}</section></div><div class="monitor-events"><h3>Recent state changes</h3><ol>${row.events
      .slice()
      .reverse()
      .map(
        (event) =>
          `<li><time>${escape(new Date(event.at).toLocaleTimeString())}</time> ${escape(event.state.replaceAll('-', ' '))}${event.errorCode ? ` · ${escape(event.errorCode)}` : ''}</li>`,
      )
      .join('')}</ol></div>`;
  }
  function paint(data) {
    latest = data;
    const fresh = data.viewers.filter((row) => !row.stale);
    const totals = [
      ['Playing', fresh.filter((row) => row.state === 'playing').length],
      [
        'Buffering / errors',
        fresh.filter((row) => ['buffering', 'error'].includes(row.state)).length,
      ],
      ['Signed-in sessions', data.accounts.reduce((sum, row) => sum + row.signedInSessions, 0)],
      ['Accounts', data.accounts.length],
    ];
    document.querySelector('#monitor-totals').innerHTML = totals
      .map(
        ([label, count]) =>
          `<div class="monitor-total"><span>${label}</span><strong>${count}</strong></div>`,
      )
      .join('');
    document.querySelector('#monitor-freshness').textContent =
      `Last updated ${new Date(data.sampledAt).toLocaleTimeString()} · Owner-only · Refresh pauses while this tab is hidden`;
    const container = document.querySelector('#monitor-viewers');
    container.querySelector('.empty')?.remove();
    const ids = new Set(data.viewers.map((row) => row.id));
    for (const old of container.querySelectorAll('[data-viewer-id]'))
      if (!ids.has(old.dataset.viewerId)) old.remove();
    for (const row of data.viewers) {
      let card = container.querySelector(`[data-viewer-id="${row.id}"]`);
      if (!card) {
        card = document.createElement('details');
        card.className = 'monitor-viewer';
        card.dataset.viewerId = row.id;
        card.innerHTML = '<summary></summary><div class="monitor-viewer-body"></div>';
        container.append(card);
      }
      card.querySelector('summary').innerHTML = playerSummary(row);
      card.querySelector('.monitor-viewer-body').innerHTML = playerDetails(row);
    }
    if (!data.viewers.length)
      container.innerHTML =
        '<p class="empty">No player is reporting. Open a video in the updated website player; its report should appear within 10 seconds.</p>';
    document.querySelector('#monitor-accounts').innerHTML = data.accounts
      .map(
        (row) =>
          `<article><strong dir="auto">${escape(row.username)}</strong><span>${row.owner ? 'Owner · monitor access' : 'Viewer'}</span><span>${row.signedInSessions} signed-in session${row.signedInSessions === 1 ? '' : 's'}</span></article>`,
      )
      .join('');
    const usage = data.usage;
    document.querySelector('#monitor-usage').innerHTML = usage?.persistenceError
      ? '<p class="empty">Usage history could not be saved. Live reports remain available.</p>'
      : usage?.accounts?.length
        ? '<div class="table-scroll"><table><thead><tr><th>Account</th><th>Sign-ins</th><th>Watching</th><th>Titles</th><th>Buffer / error reports</th></tr></thead><tbody>' +
          usage.accounts
            .map(
              (row) =>
                '<tr><td>' +
                escape(row.username) +
                '</td><td>' +
                row.signIns +
                '</td><td>' +
                time(row.estimatedWatchSeconds) +
                '</td><td>' +
                row.titles
                  .map(
                    (item) =>
                      escape(item.title) + (item.episode ? ' · ' + escape(item.episode) : ''),
                  )
                  .join('<br>') +
                '</td><td>' +
                row.bufferingReports +
                ' / ' +
                row.errorReports +
                '</td></tr>',
            )
            .join('') +
          '</tbody></table></div>'
        : '<p class="empty">No saved usage in this period yet.</p>';
    const host = data.host;
    document.querySelector('#monitor-host').innerHTML = host
      ? `<p class="monitor-note">${escape(host.scope)} · Sampled ${escape(new Date(host.sampledAt).toLocaleTimeString())}</p>${fields(
          [
            ['CPU model', value(host.cpuModel)],
            [
              'Logical cores / container CPU limit',
              `${value(host.logicalCores, '', 0)} / ${value(host.containerCpuLimit, ' cores')}`,
            ],
            ['OS CPU busy (sampled interval)', value(host.cpuBusyPercent, '%')],
            [
              'OS memory free / total',
              `${bytes(host.memoryFreeBytes)} / ${bytes(host.memoryTotalBytes)}`,
            ],
            [
              'Container memory / limit',
              `${bytes(host.containerMemoryBytes)} / ${bytes(host.containerMemoryLimitBytes)}`,
            ],
            ['Gateway process memory', bytes(host.processMemoryBytes)],
            [
              'Data volume free / total',
              `${bytes(host.diskFreeBytes)} / ${bytes(host.diskTotalBytes)}`,
            ],
            [
              'Gateway received / sent',
              `${bytes(host.receivedBytesPerSecond)}/s / ${bytes(host.sentBytesPerSecond)}/s`,
            ],
            ['Gateway uptime', time(host.uptimeSeconds)],
            [
              'OS / architecture / runtime',
              `${value(host.platform)} / ${value(host.architecture)} / ${value(host.node)}`,
            ],
            ['Requests since restart', value(data.requests.total, '', 0)],
            [
              'HTTP 4xx / 5xx / in flight',
              `${data.requests.clientErrors} / ${data.requests.serverErrors} / ${data.requests.inFlight}`,
            ],
          ],
        )}`
      : '<p class="empty">Host measurements unavailable. Player reports can still be inspected.</p>';
    document.querySelector('#monitor-export').disabled = false;
  }
  function stop() {
    generation++;
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    document.removeEventListener('visibilitychange', onVisible);
  }
  async function refresh() {
    if (document.hidden || controller) return;
    clearTimeout(timer);
    const epoch = generation;
    const request = new AbortController();
    controller = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    const button = document.querySelector('#monitor-refresh');
    if (button) button.disabled = true;
    try {
      const response = await fetch('api/monitor', {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: request.signal,
      });
      if (!response.ok)
        throw Error(
          response.status === 401
            ? 'Your website session expired. Sign in again.'
            : response.status === 403
              ? 'Owner access is required.'
              : 'Diagnostics could not be refreshed.',
        );
      const data = await response.json();
      if (epoch !== generation) return;
      paint(data);
      document.querySelector('#monitor-error').hidden = true;
    } catch (error) {
      if (epoch !== generation) return;
      const notice = document.querySelector('#monitor-error');
      notice.textContent = `${error.name === 'AbortError' ? 'Diagnostics request timed out.' : error.message} Previous measurements, if shown, are stale. Retry shortly.`;
      notice.hidden = false;
    } finally {
      clearTimeout(timeout);
      if (controller === request) controller = null;
      if (epoch === generation) {
        if (button) button.disabled = false;
        timer = setTimeout(refresh, 10000);
      }
    }
  }
  function onVisible() {
    if (!document.hidden) refresh();
  }
  function start() {
    latest = null;
    document.querySelector('#monitor-refresh').addEventListener('click', refresh);
    document.querySelector('#monitor-export').addEventListener('click', () => {
      if (!latest) return;
      const blob = new Blob([JSON.stringify(latest, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = `streamio-diagnostics-${new Date().toISOString().replaceAll(':', '-')}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    document.addEventListener('visibilitychange', onVisible);
    refresh();
  }
  window.StreamioMonitor = { markup, start, stop };
})();
