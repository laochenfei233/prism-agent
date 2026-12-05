/**
 * Section stylesheet for the Curator settings page.
 *
 * Kept as a string because the client face has no CSS pipeline: the section
 * renders it in a `<style>` element, so it leaves with the component. Colors
 * are the shell's own `--dsw-*` tokens with literal fallbacks, which is what
 * makes the section follow the active theme, including dark mode.
 */

/** The complete section stylesheet. */
export const CURATOR_CSS = `
.pa-curator{display:grid;gap:12px;max-width:560px;color:var(--dsw-alias-label-primary,#0f1115);font:13px/20px system-ui,sans-serif}
.pa-curator p{margin:0;color:var(--dsw-alias-label-secondary,#61666b)}
.pa-curator label{display:grid;gap:4px}
.pa-curator input[type=number]{max-width:120px;font:inherit;padding:4px 8px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:inherit}
.pa-curator .pa-switch{display:flex;gap:8px;align-items:flex-start}
.pa-curator .pa-switch input{margin-top:3px}
.pa-curator .pa-hint{color:var(--dsw-alias-label-tertiary,#81858c)}
.pa-curator ul{margin:0;padding:0;display:grid;gap:4px;list-style:none}
.pa-curator li{display:flex;gap:8px;justify-content:space-between}
.pa-curator li span:last-child{color:var(--dsw-alias-label-secondary,#61666b)}
.pa-curator button{justify-self:start;font:inherit;cursor:pointer;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));border-radius:16px;background:transparent;color:inherit;padding:0 14px;min-height:32px}
.pa-curator button[data-variant=primary]{background:var(--dsw-alias-state-business-primary,#4176e6);border-color:var(--dsw-alias-state-business-primary,#4176e6);color:#fff}
.pa-curator button:disabled{cursor:default;color:var(--dsw-alias-label-tertiary,#81858c);background:transparent;border-color:var(--dsw-alias-border-l2,rgba(0,0,0,.1))}
.pa-curator .pa-notice{color:var(--dsw-alias-state-danger-primary,#e5484d)}
.pa-curator .pa-notice[data-tone=saved]{color:var(--dsw-alias-state-success-primary,#2e7d32)}
`
