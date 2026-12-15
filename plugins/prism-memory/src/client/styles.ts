/**
 * Page stylesheet.
 *
 * Kept as a string because an out-of-tree bundle has no CSS pipeline: the page
 * renders it in a `<style>` element, so it leaves with the component. Colors are
 * the shell's own `--dsw-*` tokens with literal fallbacks, which is what makes
 * the page follow the active theme, including dark mode.
 */

/** The complete page stylesheet. */
export const MEMORY_CSS = `
.pm-page{display:flex;flex-direction:column;height:100%;min-height:0;padding:20px 24px;gap:14px;color:var(--dsw-alias-label-primary,#0f1115);font:13px/20px system-ui,sans-serif}
.pm-head{display:flex;flex-direction:column;gap:12px}
.pm-headrow{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.pm-head h1{margin:0;font-size:18px;line-height:26px;font-weight:500}
.pm-counts{margin:0;color:var(--dsw-alias-label-secondary,#61666b)}
.pm-tabs{width:min(100%,280px)}
.pm-panel{display:flex;flex-direction:column;min-height:0}
.pm-panel-records{flex:1 1 auto;gap:14px}
.pm-panel-patrol{flex:1 1 auto;overflow:auto}
.pm-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.pm-bar .pm-grow{flex:1 1 240px;min-width:180px}
.pm-layer{height:32px;border-radius:9px;padding:0 8px;font:inherit;color:inherit;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1))}
.pm-notice{margin:0;min-height:20px;color:var(--dsw-alias-label-secondary,#61666b)}
.pm-notice[data-tone=error]{color:var(--dsw-alias-state-danger-primary,#e5484d)}
.pm-body{flex:1 1 auto;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:16px}
.pm-section{display:flex;flex-direction:column;gap:8px}
.pm-section h2{margin:0;font-size:12px;line-height:18px;font-weight:500;letter-spacing:.02em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary,#81858c)}
.pm-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.pm-row{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.04));border-radius:12px;background:var(--dsw-alias-bg-module-platform,#f5f6f7)}
.pm-row-meta{display:flex;gap:8px;align-items:center;flex-wrap:wrap;color:var(--dsw-alias-label-secondary,#61666b);font-size:12px;line-height:18px}
.pm-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:10px;background:var(--dsw-alias-state-business-tertiary,#eaf1fd);color:var(--dsw-alias-state-business-primary,#4176e6);font-size:12px}
.pm-badge[data-layer=rule],.pm-badge[data-layer=lesson]{background:var(--dsw-alias-state-warning-tertiary,#fdf3e6);color:var(--dsw-alias-state-warning-primary,#b7791f)}
.pm-badge[data-layer=user],.pm-badge[data-layer=soul]{background:var(--dsw-alias-state-success-tertiary,#e9f7ef);color:var(--dsw-alias-state-success-primary,#2f855a)}
.pm-row-text{margin:0;overflow-wrap:anywhere}
.pm-actions{display:flex;gap:8px}
.pm-state{margin:0;color:var(--dsw-alias-label-secondary,#61666b)}
.pm-patrol{display:flex;flex-direction:column;gap:16px;max-width:640px;padding-bottom:8px;animation:pm-patrol-in 180ms ease-out}
.pm-card{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.04));border-radius:14px;background:var(--dsw-alias-bg-module-platform,#f5f6f7);padding:18px 20px}
.pm-patrol-master{display:flex;align-items:center;justify-content:space-between;gap:16px}
.pm-patrol-mastertext{display:flex;flex-direction:column;gap:4px;min-width:0}
.pm-patrol-title{margin:0;font-size:15px;line-height:22px;font-weight:600}
.pm-patrol-summary{margin:0;color:var(--dsw-alias-label-secondary,#61666b)}
.pm-patrol-clock{display:flex;flex-direction:column;gap:10px;transition:opacity 160ms ease}
.pm-patrol-clock[data-enabled=false],.pm-patrol-options[data-enabled=false]{opacity:.55}
.pm-patrol-cardhead{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.pm-eyebrow{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-tertiary,#81858c)}
.pm-patrol-local{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#81858c)}
.pm-patrol-time{margin:0;font-size:44px;line-height:52px;font-weight:500;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.pm-patrol-range{--pm-patrol-progress:0%;-webkit-appearance:none;appearance:none;width:100%;height:24px;margin:0;background:transparent;cursor:pointer}
.pm-patrol-range:disabled{cursor:default}
.pm-patrol-range:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4176e6));outline-offset:4px;border-radius:8px}
.pm-patrol-range::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:linear-gradient(to right,var(--dsw-alias-state-business-primary,#4176e6) var(--pm-patrol-progress),var(--dsw-alias-border-l3,rgba(0,0,0,.12)) var(--pm-patrol-progress))}
.pm-patrol-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:22px;height:22px;margin-top:-9px;border:0;border-radius:50%;corner-shape:round;background:var(--dsw-alias-state-business-primary,#4176e6)}
.pm-patrol-range::-moz-range-track{height:4px;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(0,0,0,.12))}
.pm-patrol-range::-moz-range-progress{height:4px;border-radius:999px;background:var(--dsw-alias-state-business-primary,#4176e6)}
.pm-patrol-range::-moz-range-thumb{width:22px;height:22px;border:0;border-radius:50%;background:var(--dsw-alias-state-business-primary,#4176e6)}
.pm-patrol-scale{display:flex;justify-content:space-between;margin-top:-4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#81858c);font-variant-numeric:tabular-nums}
.pm-patrol-options{display:flex;flex-direction:column;padding-top:6px;padding-bottom:6px;transition:opacity 160ms ease}
.pm-patrol-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0}
.pm-patrol-row + .pm-patrol-row{border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.04))}
.pm-patrol-rowtext{display:flex;flex-direction:column;gap:2px;min-width:0}
.pm-patrol-label{font-weight:500}
.pm-hint{margin:0;color:var(--dsw-alias-label-tertiary,#81858c)}
.pm-patrol-ownedcard{display:flex;flex-direction:column;gap:10px}
.pm-patrol-ownedlist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.pm-patrol-owned{display:flex;align-items:center;gap:8px}
.pm-patrol-dot{width:7px;height:7px;flex:0 0 auto;border-radius:50%;corner-shape:round;background:var(--dsw-alias-border-l3,rgba(0,0,0,.15))}
.pm-patrol-dot[data-active=true]{background:var(--dsw-alias-state-success-primary,#2f855a)}
.pm-patrol-ownedtitle{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}
.pm-patrol-state{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#61666b)}
.pm-patrol-state[data-active=true]{color:var(--dsw-alias-state-success-primary,#2f855a)}
.pm-patrol-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-height:36px}
.pm-patrol-notice{margin:0;color:var(--dsw-alias-label-secondary,#61666b)}
.pm-patrol-notice[data-tone=saved]{color:var(--dsw-alias-state-success-primary,#2e7d32)}
.pm-patrol-notice[data-tone=error]{color:var(--dsw-alias-state-danger-primary,#e5484d)}
.pm-patrol-failure{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
@keyframes pm-patrol-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.pm-patrol{animation:none}.pm-patrol-clock,.pm-patrol-options{transition:none}}
`
