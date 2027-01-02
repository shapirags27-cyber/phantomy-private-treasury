// Phorva Veil: shared interface pieces (icons, market categories, theme).
import { esc } from './core.js';

// ---------------------------------------------------------------- icons (stroke, currentColor)
const P = {
  home: '<path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.2" fill="currentColor" stroke="none"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="M21 3l-6.5 18-4-7.5L3 9.5 21 3Z"/>',
  bot: '<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4"/><circle cx="12" cy="3.5" r="1" fill="currentColor" stroke="none"/><circle cx="9" cy="13.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="13.5" r="1.2" fill="currentColor" stroke="none"/>',
  chart: '<path d="M5 20V11"/><path d="M12 20V5"/><path d="M19 20v-6"/>',
  pie: '<path d="M12 3v9h9"/><path d="M20.5 15A9 9 0 1 1 9 3.5"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M3 3l18 18"/><path d="M10.6 5.7A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3.2 3.9M6.6 6.9A15.6 15.6 0 0 0 2.5 12S6 18.5 12 18.5c1.5 0 2.8-.4 4-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  shield: '<path d="M12 3 5 6v5.5c0 4.5 3 7.7 7 9.5 4-1.8 7-5 7-9.5V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  diamond: '<path d="M12 3 3 12l9 9 9-9-9-9Z"/><path d="m12 8-4 4 4 4 4-4-4-4Z" fill="currentColor" stroke="none"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  dots: '<circle cx="5.5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  trend: '<path d="M3 17l6-6 4 4 8-9"/><path d="M15 6h6v6"/>',
  news: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8 9h8M8 13h8M8 16.5h5"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2Z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  recv: '<path d="M18 6 6.5 17.5"/><path d="M6.5 8v9.5H16"/>',
  up: '<path d="M6 18 17.5 6.5"/><path d="M8 6.5h9.5V16"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M14.8 9.2c-.5-1-1.6-1.5-2.8-1.5-1.6 0-2.8.8-2.8 2 0 3 5.8 1.4 5.8 4.3 0 1.2-1.3 2-3 2-1.3 0-2.4-.6-3-1.6M12 6v1.7M12 16.3V18"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};
export const ico = (name, size = 18) =>
  `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;

// ---------------------------------------------------------------- market categories
/** Football markets stay hidden until one has settled from real ESPN data on the live keeper. */
export const SPORTS_ON = false;
export const CATS = [
  ['all', 'All'],
  ['crypto', 'Crypto'],
  ['finance', 'Finance'],
  ['tech', 'Tech'],
  ['business', 'Business'],
  ['world', 'World'],
  ...(SPORTS_ON ? [['sports', 'Sports']] : []),
];
export const CAT_LABEL = Object.fromEntries(CATS);
const CRYPTO = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'SUI', 'LTC', 'NEAR', 'SHIB', 'BONK'];
const FINANCE = ['SPX', 'NDX', 'GOLD', 'OIL', 'DXY', 'US10Y', 'VIX'];
const TECH = ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA'];
const NAMES = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', BNB: 'BNB', XRP: 'XRP', DOGE: 'Dogecoin',
  ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink', DOT: 'Polkadot', SUI: 'Sui', LTC: 'Litecoin', NEAR: 'NEAR', SHIB: 'Shiba Inu', BONK: 'Bonk',
  NVDA: 'Nvidia', AAPL: 'Apple', MSFT: 'Microsoft', GOOGL: 'Alphabet', AMZN: 'Amazon', META: 'Meta', TSLA: 'Tesla',
  SPX: 'S&P 500', NDX: 'Nasdaq', GOLD: 'Gold', OIL: 'Brent oil', DXY: 'US dollar index', US10Y: 'US 10y yield', VIX: 'VIX',
};
const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Data series the keeper settles from public numbers (Fed decision, CPI, jobs, earthquakes) instead of a price. */
export function dataSeries(sym) {
  const a = String(sym || '');
  let m;
  if ((m = /^FED(\d{4})-(\d{2})-(\d{2})$/.exec(a))) return { name: `Fed decision, ${MON[+m[2] - 1]} ${+m[3]}`, unit: 'pct', src: 'FRED (St. Louis Fed)' };
  if ((m = /^(CPI|UNR)(\d{4})-(\d{2})$/.exec(a))) return { name: `${m[1] === 'CPI' ? 'US inflation' : 'US unemployment'}, ${MON[+m[3] - 1]} ${m[2]}`, unit: 'pct', src: 'FRED (St. Louis Fed)' };
  if (/^SP[HADGBSTRFP]\d{5,10}$/.test(a)) return { name: 'Football match data', unit: 'match', src: 'ESPN match data', plain: true };
  if ((m = /^QK([56])$/.exec(a))) return { name: `Magnitude ${m[1]}+ earthquakes`, unit: 'count', src: 'the USGS earthquake catalog' };
  return null;
}
export const assetName = (sym) => NAMES[String(sym || '').toUpperCase()] || dataSeries(sym)?.name || String(sym || '');

/** crypto | finance | tech | business | world. Read from the market's news source tag, else from its asset. */
export function categoryOf(m) {
  const tag = /\|\s*(crypto|finance|tech|business|world|sports)\//i.exec(m.newsSource || '');
  if (tag) return tag[1].toLowerCase();
  const a = String(m.asset || '').toUpperCase();
  if (!a) return 'world';
  if (CRYPTO.includes(a)) return 'crypto';
  if (FINANCE.includes(a)) return 'finance';
  if (TECH.includes(a)) return 'tech';
  return 'finance';
}
export const isCurator = (m) => (m.newsSource || '').startsWith('Phorva AI curator');
export const catChip = (m) => `<span class="cat cat-${categoryOf(m)}">${esc(CAT_LABEL[categoryOf(m)])}</span>`;

/** A voided market that nobody traded or forecast in. These sit in a collapsed group. */
export const isEmptyVoid = (m) =>
  Number(m.status) === 6 && Number(m.forecastYes) + Number(m.forecastNo) === 0 && Number(m.yesPoolClear) + Number(m.noPoolClear) === 0;

/** Open first (soonest close first), then waiting for a result, then settled, newest first. */
export function sortMarkets(items) {
  const now = Math.floor(Date.now() / 1000);
  const rank = ({ m }) => {
    const s = Number(m.status);
    if (s === 0 && Number(m.closeTime) > now) return 0;
    if (s <= 4) return 1;
    return 2;
  };
  return [...items].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0) return Number(a.m.closeTime) - Number(b.m.closeTime);
    return Number(b.id) - Number(a.id);
  });
}

export const splitPct = (m) => {
  const y = Number(m.forecastYes);
  const n = Number(m.forecastNo);
  return { y, n, total: y + n, pct: y + n === 0 ? 50 : Math.round((y / (y + n)) * 100) };
};
export const splitBar = (m) => {
  const { y, n, total, pct } = splitPct(m);
  return `<div class="split-bar ${total ? '' : 'none'}" role="img" aria-label="Community forecasts: ${y} yes, ${n} no"><i style="width:${total ? pct : 0}%"></i></div>
    <div class="split-meta"><span><b>${y}</b> YES</span><span>${total ? '' : 'No forecasts yet'}</span><span><b>${n}</b> NO</span></div>`;
};

// ---------------------------------------------------------------- theme
const KEY = 'pv-theme';
let theme = 'light';
export function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* storage can be blocked */ }
  theme = saved || 'dark';
  apply();
}
function apply() {
  document.documentElement.dataset.theme = theme;
  const b = document.getElementById('theme');
  if (b) {
    b.innerHTML = ico(theme === 'dark' ? 'sun' : 'moon', 19);
    b.setAttribute('aria-label', theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
  }
}
export function toggleTheme() {
  theme = theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(KEY, theme); } catch { /* ignore */ }
  apply();
}
export const refreshThemeButton = apply;


// ---------------------------------------------------------------- feed pieces
export const left = (ts) => {
  const s = Number(ts) - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'ended';
  if (s < 3600) return `${Math.max(1, Math.ceil(s / 60))} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
};

/** Three-quarter ring with the community YES share inside, like a gauge. */
export function gauge(m) {
  const { total, pct } = splitPct(m);
  const R = 19;
  const C = 2 * Math.PI * R;
  const arc = C * 0.75;
  const val = total ? (arc * pct) / 100 : 0;
  return `<div class="gauge" role="img" aria-label="${total ? `${pct}% of forecasts say yes` : 'No forecasts yet'}">
    <svg viewBox="0 0 48 48" width="52" height="52" aria-hidden="true">
      <circle cx="24" cy="24" r="${R}" fill="none" stroke="var(--gauge-track)" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="${arc} ${C}" transform="rotate(135 24 24)"/>
      <circle cx="24" cy="24" r="${R}" fill="none" stroke="var(--yes-ink)" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="${val} ${C}" transform="rotate(135 24 24)" ${total ? '' : 'opacity="0"'}/>
    </svg>
    <b>${total ? `${pct}%` : '–'}</b><small>${total ? 'chance' : 'no votes'}</small>
  </div>`;
}

const badgeText = (a) => (/^FED\d/.test(a) ? 'FED' : /^CPI\d/.test(a) ? 'CPI' : /^UNR\d/.test(a) ? 'JOBS' : /^QK\d$/.test(a) ? 'QUAKE' : /^SP[A-Z]\d/.test(a) ? 'MATCH' : String(a).slice(0, 4));
/** Round badge for a market: the asset ticker, or a globe for questions with no price. */
export const avatar = (m) =>
  `<span class="av cat-${categoryOf(m)}" aria-hidden="true">${m.asset ? esc(badgeText(m.asset)) : ico('globe', 20)}</span>`;

// ---------------------------------------------------------------- bottom sheet / modal
let drawer = null;
let onKey = null;
export function closeDrawer() {
  if (!drawer) return;
  drawer.remove();
  drawer = null;
  document.body.classList.remove('noscroll');
  if (onKey) document.removeEventListener('keydown', onKey);
  onKey = null;
}
export function openDrawer(html, title = 'Details') {
  closeDrawer();
  drawer = document.createElement('div');
  drawer.className = 'drawer-wrap';
  drawer.innerHTML = `<div class="drawer-bg" data-close></div>
    <section class="drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="grab" aria-hidden="true"></div>
      <button class="icon-btn drawer-x" data-close type="button" aria-label="Close">${ico('x', 18)}</button>
      <div class="drawer-body">${html}</div>
    </section>`;
  document.body.appendChild(drawer);
  document.body.classList.add('noscroll');
  drawer.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) closeDrawer();
  });
  onKey = (e) => { if (e.key === 'Escape') closeDrawer(); };
  document.addEventListener('keydown', onKey);
  return drawer.querySelector('.drawer-body');
}
