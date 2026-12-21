import { state, esc } from '../core.js';

export const head = (title, text) =>
  `<div class="page-head"><h1>${esc(title)}</h1><p>${esc(text)}</p></div>`;

export const refresh = () => window.dispatchEvent(new Event('veil:refresh'));

export const needsWallet = () =>
  state.account
    ? ''
    : '<p class="hint">Connect your wallet to use this page. You can still read public activity without one.</p>';

export function showError(root, selector, message) {
  const el = root.querySelector(selector);
  if (el) el.innerHTML = message ? `<p class="err-text">${esc(message)}</p>` : '';
}
