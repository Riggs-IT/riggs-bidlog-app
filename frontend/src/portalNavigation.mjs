// Fixed native routes. Server-derived visibility is navigation only; each
// workspace still fetches its authorized /me and domain APIs independently.
const native = Object.freeze([
  Object.freeze({key: 'bid-log', label: 'Estimating', description: 'Bid Log · Active Projects · Forecasting', href: '/'}),
  Object.freeze({key: 'accounting', label: 'Accounting', description: 'Projects · Contracts · Tickets', href: '/accounting'}),
]);
export const LEGACY_OPERATIONS = Object.freeze({key: 'operations', label: 'Operations', description: 'Existing workspace — migration pending', href: 'https://ops.riggscompanies.com/'});
const sections = Object.freeze({tickets: '/accounting/tickets', projects: '/accounting/projects', contracts: '/accounting/contracts'});
export function portalRoute(pathname) {
  const path = typeof pathname === 'string' && pathname !== '/' && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  if (path === '/accounting' || path === sections.tickets) return {module: 'accounting', section: 'tickets', path: path === '/accounting' ? path : sections.tickets};
  for (const section of ['projects', 'contracts']) if (path === sections[section]) return {module: 'accounting', section, path};
  if (path === '/estimating') return {module: 'bid-log', path};
  return {module: 'bid-log', path: '/'};
}
export function visibleNativeModules(modules) {
  return native.filter(module => Array.isArray(modules) && modules.includes(module.key));
}
export function moduleKeysForUser(currentModule, user) {
  // Transitional compatibility with older /me responses. Never infer a role
  // from a different module, local storage, browser query or visible menu.
  if (Array.isArray(user?.portalModules)) return visibleNativeModules(user.portalModules).map(m => m.key);
  if (!user) return [];
  return [
    ...(currentModule === 'bid-log' || user.canViewBidLog === true ? ['bid-log'] : []),
    ...(currentModule === 'accounting' || user.canViewAccounting === true ? ['accounting'] : []),
  ];
}
export function accountingSectionAllowed(section, user) {
  if (!user) return false;
  if (section === 'tickets') return true;
  if (section === 'projects') return user.projectsEnabled === true || user.numberingReviewEnabled === true;
  return section === 'contracts' && user.contractsEnabled === true;
}
export function accountingSectionPath(section) {
  return Object.hasOwn(sections, section) ? sections[section] : '/accounting';
}
export function portalSignInHref(pathname) {
  return '/api/auth/login?return_to=' + encodeURIComponent(portalRoute(pathname).path);
}
