// Streamio additions, 2026. GPL-2.0; see frontend/LICENSE.md.
import React, { useEffect, useRef, useState } from 'react';
import { Toggle } from 'stremio/components';
import { Group, Row, RowButton } from '../components';

const CommunitySharing = ({ accountId }: { accountId: string }) => {
    const [enabled, setEnabled] = useState<boolean | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('Loading sharing preference…');
    const [revision, setRevision] = useState(0);
    const request = useRef<AbortController | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        request.current = controller;
        const timer = setTimeout(() => controller.abort(), 8000);
        setBusy(true);
        setEnabled(null);
        setMessage('Loading sharing preference…');
        fetch('/account/profile.json', { credentials: 'same-origin', cache: 'no-store',
            headers: { Accept: 'application/json' }, signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) throw new Error('profile');
                const profile = await response.json();
                if (profile.accountId !== accountId || typeof profile.communitySharing !== 'boolean') throw new Error('identity');
                if (!controller.signal.aborted) { setEnabled(profile.communitySharing); setMessage(''); }
            }).catch(() => {
                if (request.current === controller) setMessage('Could not load sharing preferences. Try again.');
            }).finally(() => {
                clearTimeout(timer);
                if (request.current === controller) { request.current = null; setBusy(false); }
            });
        return () => {
            if (request.current === controller) request.current = null;
            controller.abort(); clearTimeout(timer);
        };
    }, [accountId, revision]);

    useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

    const toggle = async () => {
        if (enabled === null || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const timer = setTimeout(() => controller.abort(), 8000);
        setBusy(true); setMessage('Saving…');
        try {
            const response = await fetch('/account/community-sharing', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Streamio-Account': accountId },
                body: JSON.stringify({ enabled: !enabled }), signal: controller.signal });
            if (!response.ok) throw new Error('save');
            const result = await response.json();
            if (result.accountId !== accountId || result.communitySharing !== !enabled) throw new Error('identity');
            if (controller.signal.aborted || request.current !== controller) return;
            setEnabled(result.communitySharing);
            setMessage(result.communitySharing ? 'Sharing is on.' : 'Sharing is off. Your activity no longer contributes.');
            window.dispatchEvent(new Event('streamio:community-sharing-updated'));
        } catch (_) {
            if (request.current === controller) {
                setEnabled(null);
                setMessage('Could not confirm the change. Reload your preference before trying again.');
            }
        } finally {
            clearTimeout(timer);
            if (request.current === controller) { request.current = null; setBusy(false); }
        }
    };

    return <Group title={'Community picks'}>
        <Row rowId={'community-sharing'} label={'Contribute to community picks'} stackOnPhone={true}
            description={'Off by default. When enabled, your synced viewing from the last 30 days helps rank public titles. A title needs at least 3 participating accounts; names and exact viewer counts are never shown. Turn this off at any time.'}>
            {enabled !== null ? <Toggle checked={enabled} disabled={busy} aria-label={'Contribute to community picks'} onClick={toggle} />
                : <RowButton label={'Reload preference'} disabled={busy} onClick={() => setRevision((value) => value + 1)} />}
        </Row>
        {message ? <p role={'status'} aria-live={'polite'} style={{ padding: '0 1.25rem 1rem', margin: 0 }}>{message}</p> : null}
    </Group>;
};

export default CommunitySharing;
