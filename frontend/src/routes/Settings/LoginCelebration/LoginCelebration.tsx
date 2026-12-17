// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
import React, { useEffect, useRef, useState } from 'react';
import { Toggle } from 'stremio/components';
import { Group, Row, RowButton } from '../components';
const { celebrationRequest } = require('stremio/App/LoginCelebration/celebrationClient');

const LoginCelebration = ({ accountId }: { accountId: string }) => {
    const [preference, setPreference] = useState<{ eligible: boolean; enabled: boolean } | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [revision, setRevision] = useState(0);
    const request = useRef<AbortController | null>(null);
    const eligibleAccount = useRef<string | null>(null);
    useEffect(() => {
        request.current?.abort();
        const controller = new AbortController(); request.current = controller;
        const timer = setTimeout(() => controller.abort(), 5000);
        setBusy(true); setPreference(null); setMessage('');
        celebrationRequest(accountId, { signal: controller.signal }).then((result: { eligible: boolean; enabled: boolean }) => {
            if (request.current === controller && !controller.signal.aborted) {
                eligibleAccount.current = result.eligible ? accountId : null;
                setPreference(result);
            }
        }).catch(() => {
            if (request.current === controller) setMessage('Could not load your login celebration preference. Try again.');
        }).finally(() => {
            clearTimeout(timer);
            if (request.current === controller) { request.current = null; setBusy(false); }
        });
        return () => { if (request.current === controller) request.current = null; controller.abort(); clearTimeout(timer); };
    }, [accountId, revision]);
    useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
    const toggle = async () => {
        if (!preference?.eligible || request.current) return;
        const controller = new AbortController(); request.current = controller;
        const timer = setTimeout(() => controller.abort(), 5000);
        const enabled = !preference.enabled;
        setBusy(true); setMessage('Saving…');
        try {
            const result = await celebrationRequest(accountId, { signal: controller.signal, body: { enabled } });
            if (result.enabled !== enabled || !result.eligible) throw Error('Unconfirmed preference');
            if (request.current !== controller || controller.signal.aborted) return;
            setPreference(result); setMessage(enabled ? 'Login celebration is on.' : 'Login celebration is off.');
            window.dispatchEvent(new Event('streamio:login-celebration-updated'));
        } catch (_) {
            if (request.current === controller) { setPreference(null); setMessage('Could not confirm the change. Reload your preference before trying again.'); }
        } finally {
            clearTimeout(timer);
            if (request.current === controller) { request.current = null; setBusy(false); }
        }
    };
    if (eligibleAccount.current !== accountId || preference?.eligible === false || (!preference && !message)) return null;
    return <Group title={'Appearance'} description={'Login celebration is saved to your Sahilo account.'}>
        <Row rowId={'login-celebration'} label={'Login celebration'} stackOnPhone={true}
            description={'A brief, silent heart celebration when you sign in. You can skip it each time. Reduced motion is respected.'}>
            {preference ? <Toggle checked={preference.enabled} disabled={busy} aria-label={'Login celebration'} onClick={toggle} />
                : <RowButton label={'Reload preference'} disabled={busy} onClick={() => setRevision((value) => value + 1)} />}
        </Row>
        {message && <p role={'status'} style={{ padding: '0 1.25rem 1rem', margin: 0 }}>{message}</p>}
    </Group>;
};
export default LoginCelebration;
