const canAccessAddons = ({ websiteAccount, workspaceAccess }) =>
    websiteAccount !== true || workspaceAccess?.atlas === true;

const getVisibleNavigationTabs = (tabs, access) =>
    tabs.filter((tab) => tab.id !== 'addons' || canAccessAddons(access));

const getAddonsRouteDecision = (access) =>
    canAccessAddons(access) ? 'render' : 'redirect';

module.exports = { canAccessAddons, getVisibleNavigationTabs, getAddonsRouteDecision };
