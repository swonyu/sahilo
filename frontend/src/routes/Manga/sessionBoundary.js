// A fresh authenticated API probe avoids ever framing the login page.
async function probeMangaSession(fetcher, signal, expectedAccountId) {
    const response = await fetcher('/manga/api/session', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal, headers: { Accept: 'application/json' } });
    if (response.status === 401 || response.status === 403) return { status: 'auth-required' };
    if (!response.ok) throw new Error('Reader session unavailable');
    const body = await response.json();
    if (typeof body.accountId !== 'string' || !/^[a-f0-9]{64}$/.test(body.accountId)) throw new Error('Reader identity unavailable');
    if (expectedAccountId && body.accountId !== expectedAccountId) return { status: 'account-changed' };
    return { status: 'valid', accountId: body.accountId };
}
module.exports = { probeMangaSession };
