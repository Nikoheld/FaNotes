/** Where the app begins below the top of the window: under the bar of the audit access while that is on (AuditBar.tsx), else 0. */
export const windowTop = () => (typeof document === 'undefined' ? 0 : document.getElementById('audit-bar-root')?.offsetHeight ?? 0)
