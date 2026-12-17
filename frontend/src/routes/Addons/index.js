// Copyright (C) 2017-2023 Smart code 203358507

const React = require('react');
const { useNavigate } = require('react-router');
const { useTranslation } = require('react-i18next');
const Addons = require('./Addons');
const { default: useWorkspaceAccess } = require('stremio/common/useWorkspaceAccess');
const { isWebsiteAccount } = require('stremio/core/accountStorage');
const { getAddonsRouteDecision } = require('stremio/common/addonsAccess');
const { getWorkspaceAccess } = require('stremio/common/workspaceAccessRequest');

const AddonsRoute = () => {
    const { t } = useTranslation();
    const workspace = useWorkspaceAccess();
    const navigate = useNavigate();
    const websiteAccount = isWebsiteAccount();
    const [accessSettled, setAccessSettled] = React.useState(false);
    React.useEffect(() => {
        if (!websiteAccount) return undefined;
        let active = true;
        // Join the hook's bounded request; an unknown role is not a denied role.
        const settled = () => { if (active) setAccessSettled(true); };
        getWorkspaceAccess().then(settled, settled);
        return () => { active = false; };
    }, [websiteAccount]);
    const decision = websiteAccount && !workspace && !accessSettled ? 'pending' :
        getAddonsRouteDecision({ websiteAccount, workspaceAccess: workspace });

    React.useEffect(() => {
        if (decision === 'redirect') navigate('/', { replace: true });
    }, [decision, navigate]);

    if (decision === 'pending') return <p role={'status'}>{t('ADDONS_CHECKING_ACCESS', { defaultValue: 'Checking account access…' })}</p>;
    return decision === 'render' ? <Addons /> : null;
};

module.exports = AddonsRoute;
