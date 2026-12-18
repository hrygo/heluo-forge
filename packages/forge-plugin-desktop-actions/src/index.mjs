/**
 * Cordis Host entry point for `@heluo/forge-plugin-desktop-actions`.
 *
 * The extension is a browser-side client plugin: it holds no Host service,
 * route, storage or background work. This entry only gives the bundled patch
 * row an assembly target; the action handling lives in `client.js`.
 */
export const name = 'forge-desktop-actions';
export const inject = [];

export function apply() {}

export default Object.freeze({ name, inject, apply });
