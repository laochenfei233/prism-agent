/**
 * Scoped stylesheet for the Prism Browser Web Settings section.
 * Uses Prism theme variables with safe neutral fallbacks.
 * @module @prism/prism-browser/client/css
 */

export const BROWSER_SETTINGS_CSS = `
.pb-root {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 720px;
}
.pb-header h2 {
  margin: 0 0 4px 0;
  font-size: 16px;
  font-weight: 600;
}
.pb-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary, #64748b);
  line-height: 1.5;
}
.pb-card {
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.25));
  background: var(--surface-elevated, rgba(148, 163, 184, 0.05));
  border-radius: 10px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pb-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.pb-card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.pb-status-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pb-dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  flex: 0 0 auto;
  background: #94a3b8;
}
.pb-dot.is-on {
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2);
}
.pb-meta {
  font-size: 12px;
  color: var(--text-secondary, #64748b);
}
.pb-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.28));
  background: var(--surface-inset, rgba(15, 23, 42, 0.04));
  word-break: break-all;
  user-select: all;
}
.pb-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pb-btn {
  cursor: pointer;
  border-radius: 7px;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 500;
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.35));
  background: transparent;
  color: inherit;
}
.pb-btn:hover:not(:disabled) {
  background: var(--surface-hover, rgba(148, 163, 184, 0.12));
}
.pb-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.pb-btn-primary {
  background: var(--accent, #4f46e5);
  border-color: transparent;
  color: #ffffff;
}
.pb-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--accent, #4f46e5);
}
.pb-steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  line-height: 1.5;
}
.pb-notice {
  margin: 0;
  font-size: 12px;
  color: var(--accent, #4f46e5);
}
.pb-error {
  margin: 0;
  font-size: 12px;
  color: #dc2626;
}
`
