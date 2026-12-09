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
.pb-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pb-title-row h2 {
  margin: 0 0 4px 0;
  font-size: 16px;
  font-weight: 600;
}
.pb-beta {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-secondary, #64748b);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.4));
  border-radius: 999px;
  padding: 1px 7px;
}
.pb-subtitle {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary, #64748b);
  line-height: 1.5;
}
.pb-control-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.pb-control-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pb-control-title {
  font-size: 14px;
  font-weight: 600;
}
.pb-control-sub {
  font-size: 12px;
  color: var(--text-secondary, #64748b);
}
.pb-switch {
  position: relative;
  flex: 0 0 auto;
  width: 42px;
  height: 24px;
  border-radius: 999px;
  border: none;
  cursor: pointer;
  background: rgba(148, 163, 184, 0.45);
  transition: background 0.15s ease;
  padding: 0;
}
.pb-switch::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25);
  transition: transform 0.15s ease;
}
.pb-switch.is-on {
  background: var(--accent, #4f46e5);
}
.pb-switch.is-on::after {
  transform: translateX(18px);
}
.pb-switch:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.pb-browser-rows {
  display: flex;
  flex-direction: column;
}
.pb-browser-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.18));
}
.pb-browser-row:last-child {
  border-bottom: none;
}
.pb-brand-dot {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  color: #ffffff;
  font-size: 13px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}
.pb-browser-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pb-browser-name {
  font-size: 13px;
  font-weight: 600;
}
.pb-browser-hint {
  font-size: 12px;
  color: var(--text-secondary, #64748b);
  line-height: 1.45;
}
.pb-fallback {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--surface-inset, rgba(15, 23, 42, 0.04));
  display: flex;
  align-items: center;
  gap: 12px;
}
.pb-fallback-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pb-fallback-title {
  font-size: 13px;
  font-weight: 600;
}
.pb-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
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
.pb-code-strong {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: 0.2em;
  text-align: center;
  padding: 12px 10px;
  color: var(--accent, #4f46e5);
}
.pb-details {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.pb-details summary {
  cursor: pointer;
  user-select: none;
  color: var(--text-secondary, #64748b);
}
.pb-details summary:hover {
  color: inherit;
}
.pb-brand-icon {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  object-fit: contain;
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
