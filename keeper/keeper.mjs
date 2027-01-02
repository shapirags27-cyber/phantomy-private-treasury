// Phorva Veil keeper: the automated resolver and curator.
// Each run walks every market and does whatever is due:
//   Open past closeTime      -> closeMarket (pool totals become publicly decryptable)
//   Closed                   -> public decrypt (KMS-signed) -> finalizeMarket
//   Finalized past measure   -> read the LIVE price, propose YES/NO with the evidence
//   Proposed past dispute    -> finalizeResult
// Rules are deterministic, by market kind (see PhorvaMarkets.sol): THRESHOLD, RELATIVE (A beats B), MOVE (|change| >= x bps).
// No free-form AI judgment on money outcomes.
// It also CURATES: through the day it reads live news (RSS) in five categories (crypto, finance, tech, business, world),
// drafts a structured market from a headline over a tradable proxy (a crypto coin, an index, gold, oil, a stock...) and
// publishes it from the keeper account (the bond is recycled after settlement). It is rule-based, not an LLM.
// Prices: crypto = CoinGecko cross-checked with Coinbase. Everything else = Yahoo Finance (single source, stated in the evidence).
// The key (KEEPER_KEY) is the contract's `resolver`. It must hold gas money only, never user funds.
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

// ------------------------------------------------------------------ assets

// bps = [3-hour, 24-hour] size of a "meaningful" move for that asset. cls: crypto (24/7), us (US stock hours), fx24 (24x5).
export const ASSETS = {
  BTC: { name: 'Bitcoin', cls: 'crypto', cg: 'bitcoin', cb: 'BTC-USD', bps: [120, 250] },
  ETH: { name: 'Ethereum', cls: 'crypto', cg: 'ethereum', cb: 'ETH-USD', bps: [150, 300] },
  SOL: { name: 'Solana', cls: 'crypto', cg: 'solana', cb: 'SOL-USD', bps: [200, 400] },
  BNB: { name: 'BNB', cls: 'crypto', cg: 'binancecoin', cb: null, bps: [120, 250] },
  XRP: { name: 'XRP', cls: 'crypto', cg: 'ripple', cb: 'XRP-USD', bps: [200, 400] },
  DOGE: { name: 'Dogecoin', cls: 'crypto', cg: 'dogecoin', cb: 'DOGE-USD', bps: [250, 500] },
  ADA: { name: 'Cardano', cls: 'crypto', cg: 'cardano', cb: 'ADA-USD', bps: [220, 450] },
  AVAX: { name: 'Avalanche', cls: 'crypto', cg: 'avalanche-2', cb: 'AVAX-USD', bps: [220, 450] },
  LINK: { name: 'Chainlink', cls: 'crypto', cg: 'chainlink', cb: 'LINK-USD', bps: [220, 450] },
  DOT: { name: 'Polkadot', cls: 'crypto', cg: 'polkadot', cb: 'DOT-USD', bps: [220, 450] },
  SUI: { name: 'Sui', cls: 'crypto', cg: 'sui', cb: 'SUI-USD', bps: [250, 500] },
  LTC: { name: 'Litecoin', cls: 'crypto', cg: 'litecoin', cb: 'LTC-USD', bps: [180, 380] },
  NEAR: { name: 'NEAR Protocol', cls: 'crypto', cg: 'near', cb: 'NEAR-USD', bps: [250, 500] },
  SHIB: { name: 'Shiba Inu', cls: 'crypto', cg: 'shiba-inu', cb: 'SHIB-USD', bps: [280, 550] },
  BONK: { name: 'Bonk', cls: 'crypto', cg: 'bonk', cb: 'BONK-USD', bps: [300, 600] },
  SPX: { name: 'the S&P 500', cls: 'us', yh: '^GSPC', bps: [40, 100], unit: 'index' },
  NDX: { name: 'the Nasdaq', cls: 'us', yh: '^IXIC', bps: [60, 140], unit: 'index' },
  VIX: { name: 'the VIX volatility index', cls: 'us', yh: '^VIX', bps: [500, 1000], unit: 'index' },
  GOLD: { name: 'gold', cls: 'fx24', yh: 'GC=F', bps: [40, 100], unit: 'oz' },
  OIL: { name: 'Brent crude oil', cls: 'fx24', yh: 'BZ=F', bps: [80, 200], unit: 'bbl' },
  DXY: { name: 'the US dollar index', cls: 'fx24', yh: 'DX-Y.NYB', bps: [20, 50], unit: 'index' },
  US10Y: { name: 'the US 10-year yield', cls: 'fx24', yh: '^TNX', bps: [100, 250], unit: 'pct' },
  NVDA: { name: 'Nvidia', cls: 'us', yh: 'NVDA', bps: [150, 300] },
  AAPL: { name: 'Apple', cls: 'us', yh: 'AAPL', bps: [80, 180] },
  MSFT: { name: 'Microsoft', cls: 'us', yh: 'MSFT', bps: [80, 180] },
  GOOGL: { name: 'Alphabet (Google)', cls: 'us', yh: 'GOOGL', bps: [90, 200] },
  AMZN: { name: 'Amazon', cls: 'us', yh: 'AMZN', bps: [100, 220] },
  META: { name: 'Meta', cls: 'us', yh: 'META', bps: [120, 250] },
  TSLA: { name: 'Tesla', cls: 'us', yh: 'TSLA', bps: [200, 400] },
};
export const isYahoo = (a) => !!ASSETS[a]?.yh;

// ------------------------------------------------------------------ data assets (no price: settled from a public number)

// Tentative FOMC decision days (second day of each meeting), from federalreserve.gov/monetarypolicy/fomccalendars.htm.
// 2027-10-27 is a strategy meeting with no rate decision. Add the next year's dates when the Fed publishes them.
export const FOMC = ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-11-17', '2028-01-26'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const fmtDay = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;
export const fmtMonth = (m) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
/** Asset strings (max 16 chars) that name a public data series instead of a price. */
export function dataAsset(a) {
  let m;
  if ((m = /^FED(\d{4}-\d{2}-\d{2})$/.exec(a || ''))) return { type: 'fed', date: m[1], cls: 'data', name: `the Fed rate decision of ${fmtDay(m[1])}` };
  if ((m = /^(CPI|UNR)(\d{4}-(?:0[1-9]|1[0-2]))$/.exec(a || ''))) return { type: m[1].toLowerCase(), month: m[2], cls: 'data', name: m[1] === 'CPI' ? `US inflation for ${fmtMonth(m[2])}` : `US unemployment for ${fmtMonth(m[2])}` };
  if ((m = /^SP([HADGBSTRFP])(\d{5,10})$/.exec(a || ''))) return { type: 'sport', code: m[1], id: m[2], cls: 'data', name: 'football match data' };
  if ((m = /^QK([56])$/.exec(a || ''))) return { type: 'quake', mag: Number(m[1]), cls: 'data', name: `magnitude ${m[1]}+ earthquakes` };
  return null;
}
export const info = (a) => ASSETS[a] || dataAsset(a);
const MAX_SOURCE_GAP = 0.01; // two crypto sources must agree within 1%
const MAX_SAMPLE_AGE = 15 * 60; // sample must be within 15 min of the measurement time
const MAX_CLOSED_AGE = 4 * 86400; // a closed exchange's last trade may be up to 4 days old
const UA = 'Mozilla/5.0 (compatible; phorva-veil-keeper)';

// ------------------------------------------------------------------ trading hours

// "us" = US stocks/indices. Winter hours are 14:30-21:00 UTC and summer 13:30-20:00, so the window below is inside both.
// "fx24" = gold/oil/dollar/yields: nearly 24x5, Mon 00:00 UTC to Fri 20:55 UTC.
export function isOpen(cls, ts) {
  if (cls === 'crypto' || cls === 'data') return true;
  const d = new Date(ts * 1000);
  const dow = d.getUTCDay();
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (dow === 0 || dow === 6) return false;
  if (cls === 'us') return mins >= 14 * 60 + 35 && mins <= 19 * 60 + 55;
  if (dow === 5) return mins <= 20 * 60 + 55;
  return true;
}
/** The market must be open now AND when the price is measured, so "unchanged because closed" cannot decide a market. */
export const eligible = (asset, nowSec, horizon) =>
  !!info(asset) && isOpen(info(asset).cls, nowSec) && isOpen(info(asset).cls, nowSec + horizon);

// ------------------------------------------------------------------ price parsing (pure, tested offline)

/** Last 1-minute bar at or before `ts`. closed=true when it is older than 15 min (exchange closed). */
export function parseYahoo(json, ts) {
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error('yahoo: empty response');
  const t = r.timestamp || [];
  const c = r.indicators?.quote?.[0]?.close || [];
  let idx = -1;
  for (let i = t.length - 1; i >= 0; i--) {
    if (t[i] <= ts && Number.isFinite(c[i]) && c[i] > 0) { idx = i; break; }
  }
  if (idx < 0) throw new Error('yahoo: no valid bar at or before the measurement time');
  const gap = ts - t[idx];
  if (gap > MAX_CLOSED_AGE) throw new Error('yahoo: last trade is more than 4 days old');
  return { price: c[idx], at: t[idx], closed: gap > MAX_SAMPLE_AGE };
}
export function parseYahooSpot(json) {
  const r = json?.chart?.result?.[0];
  let p = r?.meta?.regularMarketPrice;
  if (!(Number.isFinite(p) && p > 0)) {
    const c = (r?.indicators?.quote?.[0]?.close || []).filter((x) => Number.isFinite(x) && x > 0);
    p = c[c.length - 1];
  }
  if (!(Number.isFinite(p) && p > 0)) throw new Error('yahoo: no usable spot price');
  return p;
}

// ------------------------------------------------------------------ curator logic (pure, tested offline)

export const CATS = ['crypto', 'finance', 'tech', 'business', 'world', 'sports'];
const SLOT_HOURS = 4; // up to 6 markets a day, spread out
export const MAX_PER_DAY = 6;
export const MAX_PER_CAT = 2;
export const H3 = 10800;
export const H24 = 86400;
export const H72 = 259200;
const MIN_KEEPER_BALANCE = 0.03; // tBNB: a few bonds (0.005 each) + gas

export const RSS = [
  { cat: 'crypto', outlet: 'coindesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  { cat: 'crypto', outlet: 'cointelegraph', url: 'https://cointelegraph.com/rss' },
  { cat: 'finance', outlet: 'cnbc', url: 'https://www.cnbc.com/id/10000664/device/rss/rss.html' },
  { cat: 'finance', outlet: 'marketwatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories' },
  { cat: 'tech', outlet: 'techcrunch', url: 'https://techcrunch.com/feed/' },
  { cat: 'tech', outlet: 'theverge', url: 'https://www.theverge.com/rss/index.xml' },
  { cat: 'business', outlet: 'bbc', url: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  { cat: 'world', outlet: 'bbc', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { cat: 'world', outlet: 'aljazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml' },
  { cat: 'sports', outlet: 'bbc', url: 'https://feeds.bbci.co.uk/sport/football/rss.xml' },
  { cat: 'sports', outlet: 'skysports', url: 'https://www.skysports.com/rss/12040' },
  { cat: 'sports', outlet: 'espn', url: 'https://www.espn.com/espn/rss/soccer/news' },
];

/** Feeds for the public news page (headlines only, shown as links). */
export const NEWS_FEEDS = [
  { cat: 'crypto', source: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  { cat: 'crypto', source: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
  { cat: 'crypto', source: 'Decrypt', url: 'https://decrypt.co/feed' },
  { cat: 'crypto', source: 'The Block', url: 'https://www.theblock.co/rss.xml' },
  { cat: 'finance', source: 'CNBC', url: 'https://www.cnbc.com/id/10000664/device/rss/rss.html' },
  { cat: 'finance', source: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories' },
  { cat: 'finance', source: 'Yahoo Finance', url: 'https://finance.yahoo.com/news/rssindex' },
  { cat: 'tech', source: 'TechCrunch', url: 'https://techcrunch.com/feed/' },
  { cat: 'tech', source: 'The Verge', url: 'https://www.theverge.com/rss/index.xml' },
  { cat: 'tech', source: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/index' },
  { cat: 'business', source: 'BBC Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml' },
  { cat: 'business', source: 'CNBC Business', url: 'https://www.cnbc.com/id/10001147/device/rss/rss.html' },
  { cat: 'world', source: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml' },
  { cat: 'world', source: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml' },
  { cat: 'world', source: 'NPR World', url: 'https://feeds.npr.org/1004/rss.xml' },
  { cat: 'sports', source: 'BBC Sport', url: 'https://feeds.bbci.co.uk/sport/football/rss.xml' },
  { cat: 'sports', source: 'Sky Sports', url: 'https://www.skysports.com/rss/12040' },
  { cat: 'sports', source: 'ESPN Football', url: 'https://www.espn.com/espn/rss/soccer/news' },
];

const decode = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();

/** Titles from RSS (<item>) or Atom (<entry>). */
export function parseFeed(xml, limit = 25) {
  const out = [];
  for (const m of xml.matchAll(/<(?:item|entry)[\s>][\s\S]*?<title[^>]*>([\s\S]*?)<\/title>/g)) {
    const t = decode(m[1]);
    if (t.length > 20) out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

const plain = (s) => decode(decode(String(s || '')).replace(/<[^>]*>/g, ' ')).replace(/<[^>]*>/g, ' ').replace(/[<>\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const tagOf = (blk, name) => { const m = blk.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')); return m ? m[1] : ''; };
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t);

/** Full items (title, link, date, summary) from RSS or Atom. Everything is plain text; links are http(s) only. */
export function parseNews(xml, { cat, source }, nowSec = Math.floor(Date.now() / 1000)) {
  const out = [];
  for (const m of String(xml).matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)) {
    const blk = m[0];
    const title = clip(plain(tagOf(blk, 'title')), 180);
    let link = decode(tagOf(blk, 'link').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim();
    if (!link) { const h = blk.match(/<link[^>]*\shref=["']([^"']+)["']/i); if (h) link = decode(h[1]).trim(); }
    if (!/^https?:\/\/[^\s<>"']+$/i.test(link) || link.length > 500) continue;
    const dateRaw = decode(tagOf(blk, 'pubDate') || tagOf(blk, 'published') || tagOf(blk, 'updated') || tagOf(blk, 'dc:date'));
    const ts = Math.floor(Date.parse(dateRaw) / 1000);
    if (!title || title.length < 8 || !Number.isFinite(ts)) continue;
    if (ts < nowSec - 48 * 3600 || ts > nowSec + 600) continue;
    out.push({ cat, title, link, source, ts, summary: clip(plain(tagOf(blk, 'description') || tagOf(blk, 'summary')), 200) });
  }
  return out;
}

const normTitle = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// ---- Sorting the news: drop lifestyle/advice/sports, put each story in the right topic, rank what several outlets cover.
const JUNK = /\b(secret santa|moneyist|co-?workers?|conversation starters|horoscopes?|recipes?|crosswords?|wordle|gift guide|gift ideas|today only|deal alert|on sale|\d+ ?(?:%|percent) off|cricket|t20|premier league|champions league|nba|nfl|nhl|mlb|world cup|tennis|golf|formula 1|\bf1\b|oscars?|grammys?|box office|celebrity|royal family|animal oddballs|netflix (?:series|docuseries)|reality tv)\b/i;
const ADVICE = /(?:^|[\s‘'"“])(?:do i|am i|should i|how do i|can i|would i|is it ok(?:ay)? to)\b|^[‘'"“]?(?:i|i['’]m|i['’]ve|my|we|our)\s/i;
const KEYWORDS = {
  crypto: /\b(bitcoin|btc|ethereum|ether|eth|crypto\w*|stablecoins?|tokens?|tokeniz\w*|blockchain|solana|xrp|binance|bnb|defi|altcoins?|memecoins?|nft|wallets?|exchange hack|etfs?)\b/i,
  finance: /\b(stocks?|stock market|wall street|s&p|nasdaq|dow|share prices?|fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|treasur(?:y|ies)|yields?|bonds?|earnings|ipo|investors?|analysts?|gold|silver|oil prices?|crude|brent|dollar|currency|markets?|portfolio|dividends?|etf)\b/i,
  tech: /\b(tech|technology|ai|a\.i\.|openai|anthropic|chatgpt|chips?|semiconductors?|nvidia|software|apps?|iphone|android|google|microsoft|apple|meta|startups?|cyber\w*|hack\w*|robots?|robotics|quantum|data centers?|cloud|smartphones?|gadgets?|spacex|nasa|spacewalk|games?|gaming|roblox|privacy|astronauts?|satellites?|rockets?|space station)\b/i,
  business: /\b(companies|company|bank|banks|retail\w*|jobs|layoffs?|job cuts|merger|acquisition|acquires?|economy|economic|consumer|supply chain|tariffs?|trade|airlines?|carmaker|automaker|factory|exports?|imports?|ceo|profits?|revenue|bankrupt\w*|buybacks?|ban(?:ned)? on sale|sales? (?:banned))\b/i,
  world: /\b(war|ceasefire|truce|president|prime minister|election|military|army|troops|ukraine|russia|gaza|israel|iran|china|sudan|syria|iraq|lebanon|cuba|venezuela|un|nato|protests?|storms?|floods?|earthquake|explosion|killed|attack|sanctions?|diplomat\w*|summit|government)\b/i,
};
const CAT_ORDER = ['crypto', 'finance', 'tech', 'business', 'world']; // sports items come only from sports feeds and are kept as they are

/** Returns the item with the right topic, or null if it should not be shown. */
export function classify(it) {
  const title = it.title || '';
  if (it.cat === 'sports') return /\b(vs?\.?|beat|win|wins|goal|goals|transfer|sign|signs|signing|loan|deal|injur\w*|manager|coach|league|cup|match|derby|draw|defeat|victory|striker|midfielder|defender|goalkeeper|captain|fc|united|city)\b/i.test(title) ? it : null;
  const flat = (x) => String(x || '').replace(/west bank/gi, 'westbank');
  const text = flat(`${title} ${it.summary || ''}`);
  if (JUNK.test(title)) return null;
  if ((it.cat === 'finance' || it.cat === 'business') && ADVICE.test(title)) return null;
  const score = {};
  for (const c of CAT_ORDER) score[c] = (text.match(new RegExp(KEYWORDS[c].source, 'gi')) || []).length + (new RegExp(KEYWORDS[c].source, 'i').test(flat(title)) ? 1 : 0);
  // a crypto word anywhere in a crypto-feed headline keeps it crypto; otherwise the best keyword match wins, ties go to the feed's own topic
  let cat = it.cat;
  const best = CAT_ORDER.reduce((a, c) => (score[c] > score[a] ? c : a), it.cat);
  if (score[best] > score[it.cat]) cat = best;
  if (score[cat] === 0 && it.cat !== 'world') return null; // no signal at all in a topic feed = off-topic filler
  if (it.cat === 'crypto' && score.crypto === 0 && cat === 'crypto') return null;
  if (cat === 'world' && it.cat !== 'world' && score.world < 2) return null;
  return cat === it.cat ? it : { ...it, cat };
}

const STOP = new Set('about after again against amid being could every first from have into more most over says said than that their there these they this those under what when where which while will with would your year years news live update how why who new now just still back make makes made take takes'.split(' '));
const tokens = (t) => new Set(normTitle(t).split(' ').filter((w) => w.length >= 4 && !STOP.has(w)));

/** hot = number of different outlets that cover the same story (1 = only one outlet). Trending = hot first, then newest. */
export function rankTrending(items, nowSec = Math.floor(Date.now() / 1000)) {
  const tk = items.map((i) => tokens(i.title));
  return items.map((it, i) => {
    const outlets = new Set([it.source]);
    for (let j = 0; j < items.length; j++) {
      if (j === i || items[j].source === it.source) continue;
      let shared = 0;
      for (const w of tk[i]) if (tk[j].has(w)) shared++;
      if (shared >= 3 || (shared >= 2 && shared / Math.min(tk[i].size, tk[j].size) >= 0.5)) outlets.add(items[j].source);
    }
    const hot = outlets.size;
    const ageH = Math.max(0, (nowSec - it.ts) / 3600);
    return { ...it, hot, _s: hot * 10 + Math.max(0, 6 - ageH / 2) };
  });
}

/** Merge, dedupe, cap (20 per category, 100 overall), newest first. */
export function buildNews(items, nowSec = Math.floor(Date.now() / 1000)) {
  const seenT = new Set(), seenL = new Set(), per = {};
  const out = [];
  for (const it0 of [...items].sort((a, b) => b.ts - a.ts)) {
    const it = classify(it0);
    if (!it) continue;
    const nt = normTitle(it.title), nl = it.link.replace(/[?#].*$/, '');
    if (seenT.has(nt) || seenL.has(nl)) continue;
    if ((per[it.cat] = (per[it.cat] || 0) + 1) > 20) continue;
    seenT.add(nt); seenL.add(nl);
    out.push(it);
    if (out.length >= 100) break;
  }
  const ranked = rankTrending(out, nowSec).map(({ _s, ...r }) => r);
  return ranked.length ? { updated: nowSec, items: ranked } : null;
}

export async function fetchNews({ get = async (url) => { const r = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000) }); if (!r.ok) throw new Error(`status ${r.status}`); return r.text(); }, nowSec = Math.floor(Date.now() / 1000), log = console.log } = {}) {
  const all = [];
  await Promise.all(NEWS_FEEDS.map(async (f) => {
    try { all.push(...parseNews(await get(f.url), f, nowSec)); } catch (e) { log(`  news page: ${f.source}: ${String(e.message).split('\n')[0]}`); }
  }));
  return buildNews(all, nowSec);
}

// Topic rules: headline -> specs. Spec = kind:A[:B], kind in rise|fall|move|rel. {CO} = the company named in the headline.
const COMPANIES = [
  ['NVDA', /\b(nvidia|nvda)\b/i], ['AAPL', /\b(apple|iphone|ipad)\b/i], ['MSFT', /\b(microsoft|openai|azure|copilot)\b/i],
  ['GOOGL', /\b(google|alphabet|gemini|youtube)\b/i], ['AMZN', /\b(amazon|aws)\b/i],
  ['META', /\b(meta platforms|facebook|instagram|whatsapp|zuckerberg|meta)\b/i], ['TSLA', /\b(tesla|musk)\b/i],
];
const CRYPTO_WORDS = [
  ['BTC', /\b(bitcoin|btc)\b/i], ['ETH', /\b(ethereum|ether|eth)\b/i], ['SOL', /\b(solana|sol)\b/i],
  ['BNB', /\b(bnb|binance)\b/i], ['XRP', /\bxrp\b/i], ['DOGE', /\b(doge|dogecoin)\b/i],
  ['ADA', /\b(cardano|ada)\b/i], ['AVAX', /\b(avalanche|avax)\b/i], ['LINK', /\b(chainlink|link)\b/i], ['DOT', /\b(polkadot|dot)\b/i],
  ['SUI', /\bsui\b/i], ['LTC', /\b(litecoin|ltc)\b/i], ['NEAR', /\bnear protocol\b/i], ['SHIB', /\b(shiba inu|shib)\b/i], ['BONK', /\bbonk\b/i],
];
export const company = (title) => COMPANIES.find(([, re]) => re.test(title))?.[0] || null;
export const mentionedCrypto = (title) => CRYPTO_WORDS.find(([, re]) => re.test(title))?.[0] || null;

const TOPICS = [
  { tag: 'Earnings watch', test: /\b(earnings|quarterly results|revenue|profit|ipo|merger|acquisition|acquire|layoffs?|job cuts)\b/i, drafts: ['above:{CO}', 'rel:{CO}:NDX', 'below:{CO}', 'move:{CO}'] },
  { tag: 'AI boom', test: /\b(nvidia|nvda|chips?|semiconductors?|\bAI\b|artificial intelligence|data centers?|openai)\b/i, drafts: ['rel:NVDA:NDX', 'above:NVDA', 'above:MSFT', 'rel:NVDA:TSLA', 'above:NDX'] },
  { tag: 'Ceasefire watch', test: /\b(ceasefire|truce|peace talks?|peace deal|peace plan|armistice)\b/i, drafts: ['below:OIL', 'below:GOLD', 'above:SPX', 'rel:SPX:GOLD', 'below:VIX'] },
  { tag: 'Oil and conflict', test: /\b(oil|opec|crude|brent|iran|israel|gaza|russia|ukraine|war|sanctions?|shipping|red sea|strait|missile)\b/i, drafts: ['above:OIL', 'below:OIL', 'above:GOLD', 'rel:GOLD:SPX', 'rel:OIL:GOLD'] },
  { tag: 'Rate decision', test: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|inflation|cpi|central bank|jobs report|unemployment|payrolls?|recession|gdp)\b/i, drafts: ['above:SPX', 'below:US10Y', 'rel:BTC:GOLD', 'above:BTC', 'below:DXY', 'above:GOLD', 'rel:BTC:SPX', 'above:NDX', 'above:ETH'] },
  { tag: 'Trade war', test: /\b(tariffs?|trade war|trade deal|trade talks|china|export controls?)\b/i, drafts: ['below:SPX', 'rel:NDX:SPX', 'above:GOLD', 'above:DXY', 'below:OIL'] },
  { tag: 'Dollar watch', test: /\b(dollar|yen|euro|currency|currencies|forex|devaluation)\b/i, drafts: ['above:DXY', 'below:DXY', 'rel:GOLD:DXY', 'above:GOLD'] },
  { tag: 'Bond market', test: /\b(bonds?|yields?|treasur(?:y|ies)|debt ceiling|deficit)\b/i, drafts: ['below:US10Y', 'above:US10Y', 'below:DXY', 'above:SPX'] },
  { tag: 'Market fear', test: /\b(volatility|sell-?off|crash|plunge|tumble|slump|panic|rout)\b/i, drafts: ['above:VIX', 'below:SPX', 'rel:GOLD:SPX', 'below:VIX'] },
  { tag: 'Safe haven', test: /\b(gold|silver|safe haven)\b/i, drafts: ['above:GOLD', 'below:GOLD', 'rel:GOLD:SPX', 'rel:GOLD:BTC'] },
  { tag: 'Stocks', test: /\b(stocks?|wall street|shares|dow|s&p|nasdaq|markets? (?:rally|close|open))\b/i, drafts: ['above:SPX', 'above:NDX', 'rel:NDX:SPX', 'below:SPX'] },
  { tag: 'Crypto regulation', cats: ['crypto'], test: /\b(etf|sec|approval|approves|approved|regulat\w*|lawsuit|court|ban|bill)\b/i, drafts: ['above:ETH', 'rel:SOL:ETH', 'above:XRP', 'rel:ADA:ETH', 'above:SOL', 'above:LINK', 'rel:BTC:GOLD'] },
  { tag: 'Stablecoins', cats: ['crypto'], test: /\b(stablecoins?|tether|usdt|usdc|circle)\b/i, drafts: ['rel:SOL:ETH', 'above:BNB', 'rel:ETH:BTC', 'above:SOL'] },
  { tag: 'Memecoins', cats: ['crypto'], test: /\b(memecoins?|meme coins?|doge\w*|bonk|shib\w*|pepe)\b/i, drafts: ['rel:BONK:DOGE', 'rel:SHIB:DOGE', 'above:DOGE', 'rel:DOGE:BTC', 'below:DOGE'] },
  { tag: 'Bitcoin treasuries', cats: ['crypto'], test: /\b(treasur(?:y|ies)|strategy|microstrategy|saylor|etf (?:inflows?|outflows?)|institutional)\b/i, drafts: ['above:BTC', 'rel:BTC:GOLD', 'rel:BTC:SPX', 'below:BTC'] },
  { tag: 'Security incident', cats: ['crypto'], test: /\b(hack\w*|exploit\w*|breach\w*|stolen|drain\w*|outage|liquidat\w*)\b/i, drafts: ['below:ETH', 'below:SOL', 'rel:BNB:ETH', 'below:LINK', 'below:AVAX'] },
];

/** Short event label for the topic that suggested this spec, used to open the question, e.g. "Rate decision". */
export function tagForHeadline(title, cat, spec = '') {
  const co = company(title) || 'SPX';
  for (const t of TOPICS) {
    if (t.cats && !t.cats.includes(cat)) continue;
    if (!t.test.test(title)) continue;
    if (!spec || t.drafts.some((d) => d.replaceAll('{CO}', co) === spec)) return t.tag;
  }
  return '';
}

/** Specs suggested by one headline (empty if it matches nothing). */
export function draftsForHeadline(title, cat) {
  const out = [];
  const co = company(title);
  for (const t of TOPICS) {
    if (t.cats && !t.cats.includes(cat)) continue;
    if (!t.test.test(title)) continue;
    out.push(...t.drafts.map((s) => s.replaceAll('{CO}', co || 'SPX')));
  }
  if (co) out.push(`above:${co}`, `rel:${co}:NDX`, `move:${co}`);
  const cr = mentionedCrypto(title);
  if (cr) out.push(`above:${cr}`, cr === 'BTC' ? 'rel:BTC:GOLD' : `rel:${cr}:BTC`, `below:${cr}`, `move:${cr}`);
  return [...new Set(out.filter((s) => specAssets(s).every((a) => ASSETS[a] && (cat !== 'crypto' || ASSETS[a].cls === 'crypto'))))].filter((s) => {
    const [k, a, b] = s.split(':');
    return !(k === 'rel' && a === b);
  });
}

// "market watch" fallbacks per category (no headline needed) and a crypto proxy that is tradable at weekends.
export const WATCH = {
  crypto: ['above:BTC', 'rel:ADA:SOL', 'below:ETH', 'rel:DOGE:BONK', 'above:SOL', 'rel:LINK:ETH', 'above:ADA', 'below:BTC', 'rel:SHIB:DOGE', 'above:DOT', 'rel:BTC:GOLD', 'above:XRP', 'rel:ETH:BTC', 'rel:AVAX:SOL', 'above:BNB', 'rel:BNB:ETH', 'move:BONK', 'above:LTC', 'below:SOL', 'rel:SUI:NEAR'],
  finance: ['above:SPX', 'below:GOLD', 'above:GOLD', 'below:US10Y', 'rel:NDX:SPX', 'above:NDX', 'rel:GOLD:SPX', 'below:DXY', 'above:VIX', 'rel:GOLD:BTC', 'rel:BTC:SPX', 'move:US10Y'],
  tech: ['above:NVDA', 'below:AAPL', 'above:MSFT', 'rel:NVDA:NDX', 'rel:AAPL:MSFT', 'above:GOOGL', 'rel:META:GOOGL', 'above:META', 'rel:NVDA:TSLA', 'move:NVDA'],
  business: ['above:AMZN', 'below:TSLA', 'above:OIL', 'rel:TSLA:NDX', 'rel:AMZN:AAPL', 'below:OIL', 'rel:OIL:GOLD', 'above:TSLA', 'move:AMZN'],
  world: ['below:OIL', 'above:GOLD', 'rel:GOLD:SPX', 'above:VIX', 'below:DXY', 'rel:OIL:GOLD', 'above:OIL', 'below:GOLD', 'move:OIL'],
  sports: [],
};
export const CRYPTO_PROXY = ['above:ADA', 'rel:AVAX:SOL', 'below:SOL', 'above:LINK', 'rel:DOT:ADA', 'above:BNB', 'rel:SHIB:BONK', 'above:BTC', 'rel:ETH:BTC', 'below:ETH', 'rel:SOL:ETH', 'above:XRP', 'rel:DOGE:BTC', 'above:SUI', 'below:BTC', 'move:BONK', 'above:LTC', 'rel:NEAR:AVAX'];

export const specAssets = (spec) => {
  const [k, a, b] = spec.split(':');
  return k === 'rel' ? [a, b] : [a];
};

/** Categories to try, fewest markets today first (rotating the tie-break by day), skipping any at the cap. */
export function rankCategories(counts, dayIndex = 0) {
  return CATS.map((c, i) => ({ c, n: counts[c] || 0, r: (i + dayIndex) % CATS.length }))
    .filter((x) => x.n < MAX_PER_CAT)
    .sort((a, b) => a.n - b.n || a.r - b.r)
    .map((x) => x.c);
}
export const pickCategory = (counts, dayIndex = 0) => rankCategories(counts, dayIndex)[0] || null;

/** Deterministic shuffle (same seed = same order) so the curator does not always start with the same coin. */
export function shuffled(list, seed) {
  const a = [...list];
  let x = (Math.imul(seed | 0, 2654435761) ^ 0x9e3779b9) >>> 0;
  for (let i = a.length - 1; i > 0; i--) {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 0x7f4a7c15) >>> 0;
    const j = x % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const span = (s) => (s < 86400 ? `${s / 3600} hours` : `${s / 86400} day${s === 86400 ? '' : 's'}`);
const moveBps = (A, horizon) => { const b = ASSETS[A].bps[horizon >= 86400 ? 1 : 0] * (horizon >= H72 ? 1.7 : 1); return horizon >= H72 ? Math.round(b / 10) * 10 : Math.round(b); };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const pct = (bps) => `${bps / 100}%`;
function fmt(a, p) {
  const u = ASSETS[a].unit;
  const n = p >= 100 ? p.toFixed(2) : p >= 1 ? p.toFixed(3) : p >= 0.01 ? p.toFixed(5) : p.toFixed(8);
  if (u === 'pct') return `${p.toFixed(3)}%`;
  if (u === 'oz') return `$${p.toFixed(2)} per ounce`;
  if (u === 'bbl') return `$${p.toFixed(2)} per barrel`;
  if (u === 'index') return `${p.toFixed(2)} points`;
  return `$${n}`;
}
function sourceNote(assets) {
  const y = assets.some(isYahoo);
  const c = assets.some((a) => !isYahoo(a));
  const parts = [];
  if (c) parts.push('crypto prices from CoinGecko, cross-checked with Coinbase where available');
  if (y) parts.push('other prices from Yahoo Finance (single source; if the exchange is closed the last trade is used)');
  return `Data: ${parts.join('; ')}. The keeper posts the numbers as evidence and anyone can dispute within the dispute window.`;
}

/** A round price level a little above (dir=1) or below (dir=-1) the current price, e.g. 98,000 or 0.55. */
export function niceLevel(price, bps, dir) {
  const raw = (price * bps) / 10000 / 2;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).filter((x) => x <= raw).pop() || mag;
  const t = price * (1 + (dir * bps * 0.8) / 10000);
  const lvl = (dir > 0 ? Math.ceil(t / step) : Math.floor(t / step)) * step;
  return Number(lvl.toPrecision(6));
}

/** Round level for display: $102,000 / $0.66 / $0.00002500, trailing zeros removed. */
function fmtLevel(a, p) {
  if (ASSETS[a].unit) {
    const n = p >= 1000 ? Math.round(p).toLocaleString('en-US') : Math.abs(p * 100 - Math.round(p * 100)) < 1e-6 ? p.toFixed(2) : p.toFixed(3);
    return fmt(a, p).replace(/[\d.,]+/, n);
  }
  if (p >= 1000) return `$${Math.round(p).toLocaleString('en-US')}`;
  if (p >= 1) return `$${String(+p.toFixed(3))}`;
  return `$${p.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')}`;
}

/** Build the NewMarket struct (without bond) for a spec. prices = { SYMBOL: number }. */
export function buildMarket(spec, title, cat, outlet, horizon, prices, nowSec, tag = '') {
  const [kind, A, B] = spec.split(':');
  const bps = moveBps(A, horizon);
  const lead = tag ? `${tag}: ` : '';
  const q = (text) => (lead + text).slice(0, 270);
  const closeTime = BigInt(nowSec + Math.max(600, Math.floor(horizon / 4)));
  const resolveAfter = BigInt(nowSec + horizon);
  const base = {
    newsSource: `Phorva AI curator | ${new Date(nowSec * 1000).toISOString().slice(0, 10)} | ${cat}/${outlet} | ${title}`.slice(0, 690),
    asset: A, asset2: '', kind: 0, baselinePrice: BigInt(Math.round(prices[A] * 1e8)), baselinePrice2: 0n,
    targetPrice: 0n, yesIfBelow: false, closeTime, resolveAfter,
  };
  const note = sourceNote(specAssets(spec));
  const nm = ASSETS[A].name;
  if (kind === 'fall' || kind === 'rise') {
    const target = prices[A] * (kind === 'fall' ? 1 - bps / 10000 : 1 + bps / 10000);
    return {
      ...base, targetPrice: BigInt(Math.round(target * 1e8)), yesIfBelow: kind === 'fall',
      question: q(`${lead ? 'will' : 'Will'} ${nm} ${kind} at least ${pct(bps)} within ${span(horizon)}?`),
      resolutionRule: `${cap(nm)} was ${fmt(A, prices[A])} when created. YES if its value ${span(horizon)} later is ${kind === 'fall' ? 'below' : 'at or above'} ${fmt(A, target)}. ${note}`,
    };
  }
  if (kind === 'above' || kind === 'below') {
    const target = niceLevel(prices[A], bps, kind === 'above' ? 1 : -1);
    const when = span(horizon);
    return {
      ...base, targetPrice: BigInt(Math.round(target * 1e8)), yesIfBelow: kind === 'below',
      question: q(`${lead ? 'will' : 'Will'} ${nm} be ${kind === 'below' ? 'below' : 'above'} ${fmtLevel(A, target)} in ${when}?`),
      resolutionRule: `${cap(nm)} was ${fmt(A, prices[A])} when created. YES if its value ${when} later is ${kind === 'below' ? 'below' : 'at or above'} ${fmtLevel(A, target)}. ${note}`,
    };
  }
  if (kind === 'move') {
    return {
      ...base, kind: 2, targetPrice: BigInt(bps),
      question: q(`${lead ? 'will' : 'Will'} ${nm} move at least ${pct(bps)} (up or down) within ${span(horizon)}?`),
      resolutionRule: `${cap(nm)} was ${fmt(A, prices[A])} when created. YES if its value ${span(horizon)} later differs from that by ${pct(bps)} or more in either direction (percent change of the quoted value). ${note}`,
    };
  }
  const nb = ASSETS[B].name;
  return {
    ...base, kind: 1, asset2: B, baselinePrice2: BigInt(Math.round(prices[B] * 1e8)),
    question: q(`${lead ? 'will' : 'Will'} ${nm} outperform ${nb} over the next ${span(horizon)}?`),
    resolutionRule: `${cap(nm)} was ${fmt(A, prices[A])} and ${nb} was ${fmt(B, prices[B])} when created. YES if ${nm}'s percentage change over ${span(horizon)} is greater than ${nb}'s (a tie is NO). ${note}`,
  };
}

/** The same structural checks the contract does, so a bad draft is never sent. Returns an error string or null. */
export function validateMarket(m, nowSec) {
  if (!m.question || !m.resolutionRule) return 'empty text';
  if (!info(m.asset)) return 'unknown asset';
  if (m.baselinePrice <= 0n && !dataAsset(m.asset)) return 'baseline must be positive';
  if (m.kind === 0 && m.targetPrice <= 0n) return 'threshold target must be positive';
  if (m.kind === 1) {
    if (!ASSETS[m.asset2]) return 'relative needs a second asset';
    if (m.asset2 === m.asset) return 'relative needs two different assets';
    if (m.baselinePrice2 <= 0n) return 'second baseline must be positive';
  }
  if (m.kind === 2 && !(m.targetPrice >= 1n && m.targetPrice <= 10000n)) return 'move size must be 1..10000 bps';
  if (![0, 1, 2].includes(m.kind)) return 'unknown kind';
  if (Number(m.closeTime) <= nowSec) return 'close time must be in the future';
  if (Number(m.resolveAfter) < Number(m.closeTime) + 600) return 'measurement must be 10+ minutes after close';
  return null;
}

// ------------------------------------------------------------------ data markets: Fed decisions, CPI, jobs, earthquakes

const DAY = 86400;
const dayTs = (d, h = 0) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000) + h * 3600;
const isoDay = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);
const addDays = (d, n) => isoDay(dayTs(d) + n * DAY);
const monthOf = (d) => d.slice(0, 7);
function addMonths(m, n) {
  const k = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
}
const round1 = (x) => Math.round(x * 10) / 10;
const e8 = (x) => BigInt(Math.round(x * 100)) * 1_000_000n; // x with at most 2 decimals -> 1e8 scale

/** FRED "fredgraph.csv": header line then `date,value` rows; "." or empty = no observation yet. */
export function parseFredCsv(text) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const [d, v] = line.split(',');
    if (!/^\d{4}-\d{2}-\d{2}$/.test((d || '').trim())) continue;
    if (v === undefined || v.trim() === '' || v.trim() === '.') continue;
    const n = Number(v);
    if (Number.isFinite(n)) rows.push({ date: d.trim(), value: n });
  }
  if (!rows.length) throw new Error('fred: no observations in the response');
  return rows.sort((a, b) => (a.date < b.date ? -1 : 1));
}
const exact = (rows, date) => rows.find((r) => r.date === date)?.value;
const upTo = (rows, date) => { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].date <= date) return rows[i]; return null; };

/** 12-month change in percent, one decimal, from CPIAUCNS index rows. Both months must exist. */
export function cpiYoy(rows, month) {
  const cur = exact(rows, `${month}-01`);
  const prev = exact(rows, `${addMonths(month, -12)}-01`);
  if (!(cur > 0) || !(prev > 0)) throw new Error(`fred: CPIAUCNS has no reading for ${month} yet`);
  return round1((cur / prev - 1) * 100);
}
export function unrValue(rows, month) {
  const v = exact(rows, `${month}-01`);
  if (v === undefined) throw new Error(`fred: UNRATE has no reading for ${month} yet`);
  return round1(v);
}
/** Upper end of the Fed's target range on the day after the decision (changes take effect the next day). */
export function fedValue(rows, decisionDay) {
  const eff = addDays(decisionDay, 1);
  if (rows[rows.length - 1].date < eff) throw new Error(`fred: DFEDTARU only runs to ${rows[rows.length - 1].date}, need ${eff}`);
  return upTo(rows, eff).value;
}

const getText = async (url) => {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.text();
};
const fredUrl = (id, fromDay) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${fromDay}`;
const isoSec = (s) => new Date(s * 1000).toISOString().slice(0, 19);

/** Settled value of a data asset at `ts` as { price, evidence } (price = the number, same shape as priceAt). */
export async function dataValueAt(d, ts, f = {}) {
  const text = f.text || getText;
  const json = f.json || getJson;
  if (d.type === 'sport') {
    const [lg, athlete = ''] = String(f.asset2 || '').split(':');
    if (!LEAGUES[lg]) throw new Error(`unknown league ${lg}`);
    return sportStat(d.code, await json(espn(LEAGUES[lg], 'summary', `event=${d.id}`)), athlete);
  }
  if (d.type === 'fed') {
    const v = fedValue(parseFredCsv(await text(fredUrl('DFEDTARU', addDays(d.date, -40)))), d.date);
    return { price: v, evidence: `FRED DFEDTARU (Fed target range, upper limit) = ${v}% on ${addDays(d.date, 1)}` };
  }
  if (d.type === 'cpi') {
    const v = cpiYoy(parseFredCsv(await text(fredUrl('CPIAUCNS', `${addMonths(d.month, -14)}-01`))), d.month);
    return { price: v, evidence: `FRED CPIAUCNS: 12-month change for ${d.month} = ${v}%` };
  }
  if (d.type === 'unr') {
    const v = unrValue(parseFredCsv(await text(fredUrl('UNRATE', `${addMonths(d.month, -2)}-01`))), d.month);
    return { price: v, evidence: `FRED UNRATE for ${d.month} = ${v}%` };
  }
  if (d.type === 'quake') {
    const r = await json(`https://earthquake.usgs.gov/fdsnws/event/1/count?format=geojson&starttime=${isoSec(ts - DAY)}&endtime=${isoSec(ts)}&minmagnitude=${d.mag}`);
    const n = Number(r?.count);
    if (!Number.isInteger(n) || n < 0) throw new Error('usgs: no count in the response');
    return { price: n, evidence: `USGS earthquake catalog: ${n} events of magnitude ${d.mag}+ between ${isoSec(ts - DAY)}Z and ${isoSec(ts)}Z` };
  }
  throw new Error(`unsupported data asset ${d.type}`);
}

/** Latest readings the curator needs: { fed: rows, cpi: rows, unr: rows } (a failed series is simply left out). */
export async function loadMacro({ text = getText, nowSec = Math.floor(Date.now() / 1000), log = console.log } = {}) {
  const out = {};
  for (const [key, id, back] of [['fed', 'DFEDTARU', 40 * DAY], ['cpi', 'CPIAUCNS', 800 * DAY], ['unr', 'UNRATE', 120 * DAY]]) {
    try { out[key] = parseFredCsv(await text(fredUrl(id, isoDay(nowSec - back)))); } catch (e) { log(`  macro ${id}: ${e.message}`); }
  }
  return out;
}

const DATA_TAG = { fed: 'Rate decision', cpi: 'Inflation watch', unr: 'Jobs report', quake: 'Quake watch' };
const DATA_NOTE = {
  fred: 'Data: FRED (Federal Reserve Bank of St. Louis), public series. The keeper posts the number as evidence and anyone can dispute within the dispute window. If the number is not published within 7 days the market is voided and everyone is refunded.',
  usgs: 'Data: USGS public earthquake catalog (count of events by magnitude). The keeper posts the count as evidence and anyone can dispute within the dispute window.',
};
export const DATA_TOPICS = {
  fed: /\b(fed|fomc|rate cuts?|rate hikes?|interest rates?|powell|central bank)\b/i,
  cpi: /\b(inflation|cpi|consumer prices?|cost of living|prices rose|price rises?)\b/i,
  unr: /\b(jobs? report|unemployment|payrolls?|jobless|labou?r market|hiring|layoffs?|job cuts)\b/i,
  quake: /\b(earthquakes?|quakes?|tsunami|seismic|magnitude)\b/i,
};
export const dataTopicsFor = (title) => Object.keys(DATA_TOPICS).filter((k) => DATA_TOPICS[k].test(title));

/** Markets the data layer can offer right now for one topic (fed | cpi | unr | quake). */
export function dataMarkets(topic, macro, nowSec, title, cat, outlet) {
  const out = [];
  const tag = DATA_TAG[topic];
  const newsSource = `Phorva AI curator | ${isoDay(nowSec)} | ${cat}/${outlet} | ${title}`.slice(0, 690);
  const mk = (asset, question, rule, targetPrice, yesIfBelow, closeTime, resolveAfter) => ({
    newsSource, asset, asset2: '', kind: 0, baselinePrice: 0n, baselinePrice2: 0n, targetPrice, yesIfBelow,
    closeTime: BigInt(closeTime), resolveAfter: BigInt(resolveAfter), question: question.slice(0, 270), resolutionRule: rule.slice(0, 690),
  });
  if (topic === 'fed') {
    const rows = macro?.fed;
    if (!rows?.length) return out;
    const cur = upTo(rows, isoDay(nowSec))?.value;
    const day = FOMC.find((d) => dayTs(d, 12) > nowSec + 3600 && dayTs(d, 12) < nowSec + 45 * DAY);
    if (!(cur > 0) || !day) return out;
    const asset = `FED${day}`;
    const eff = addDays(day, 1);
    const hike = +(cur + 0.25).toFixed(2);
    const close = dayTs(day, 12);
    const res = dayTs(day, 62); // two days after the decision, 14:00 UTC
    out.push(mk(asset, `${tag}: will the Fed cut interest rates at its ${fmtDay(day)} meeting?`,
      `The upper limit of the Fed's target range is ${cur}% today (FRED series DFEDTARU). YES if the upper limit on ${eff}, the day after the decision, is below ${cur}%. A hold or a hike is NO. ${DATA_NOTE.fred}`, e8(cur), true, close, res));
    out.push(mk(asset, `${tag}: will the Fed raise interest rates at its ${fmtDay(day)} meeting?`,
      `The upper limit of the Fed's target range is ${cur}% today (FRED series DFEDTARU). YES if the upper limit on ${eff}, the day after the decision, is ${hike}% or higher. A hold or a cut is NO. ${DATA_NOTE.fred}`, e8(hike), false, close, res));
    return out;
  }
  if (topic === 'cpi' || topic === 'unr') {
    const rows = macro?.[topic];
    if (!rows?.length) return out;
    const lastMonth = monthOf(rows[rows.length - 1].date);
    const next = addMonths(lastMonth, 1);
    const after = addMonths(next, 1);
    const close = dayTs(`${after}-01`);
    if (close < nowSec + 3 * 3600) return out;
    let last;
    try { last = topic === 'cpi' ? cpiYoy(rows, lastMonth) : unrValue(rows, lastMonth); } catch { return out; }
    const asset = `${topic === 'cpi' ? 'CPI' : 'UNR'}${next}`;
    const res = dayTs(`${after}-${topic === 'cpi' ? '20' : '12'}`, 14);
    const what = topic === 'cpi' ? 'US annual inflation (the 12-month change in consumer prices)' : 'the US unemployment rate';
    const series = topic === 'cpi' ? 'CPIAUCNS (CPI-U, all items, not seasonally adjusted; 12-month change rounded to one decimal)' : 'UNRATE (civilian unemployment rate, one decimal)';
    const up = +(last + 0.1).toFixed(1);
    if (up > 0) {
      out.push(mk(asset, `${tag}: will ${what} for ${fmtMonth(next)} come in at ${up.toFixed(1)}% or higher?`,
        `The latest reading, for ${fmtMonth(lastMonth)}, was ${last.toFixed(1)}%. YES if the ${fmtMonth(next)} figure is ${up.toFixed(1)}% or higher. FRED series ${series}. ${DATA_NOTE.fred}`, e8(up), false, close, res));
    }
    if (last > 0) {
      out.push(mk(asset, `${tag}: will ${what} for ${fmtMonth(next)} come in below ${last.toFixed(1)}%?`,
        `The latest reading, for ${fmtMonth(lastMonth)}, was ${last.toFixed(1)}%. YES if the ${fmtMonth(next)} figure is below ${last.toFixed(1)}%. FRED series ${series}. ${DATA_NOTE.fred}`, e8(last), true, close, res));
    }
    return out;
  }
  if (topic === 'quake') {
    const close = nowSec + 6 * 3600;
    const res = close + DAY; // the 24 hours that count start when betting closes
    const win = `${isoSec(close).slice(0, 16).replace('T', ' ')} and ${isoSec(res).slice(0, 16).replace('T', ' ')} UTC`;
    out.push(mk('QK6', `${tag}: will a magnitude 6.0 or stronger earthquake strike anywhere on Earth between ${win}?`,
      `YES if the USGS earthquake catalog lists at least 1 event of magnitude 6.0 or higher anywhere in the world between ${win}. ${DATA_NOTE.usgs}`, e8(1), false, close, res));
    out.push(mk('QK5', `${tag}: will there be 4 or more magnitude 5.0+ earthquakes on Earth between ${win}?`,
      `YES if the USGS earthquake catalog lists at least 4 events of magnitude 5.0 or higher anywhere in the world between ${win}. ${DATA_NOTE.usgs}`, e8(4), false, close, res));
  }
  return out;
}

/** A data market is a duplicate when the same question already exists (dates are part of the asset; quakes repeat daily). */
export function isDataDuplicate(m, markets, nowSec) {
  const sport = /^SP/.test(m.asset);
  return markets.some((x) => x.asset === m.asset && Boolean(x.yesIfBelow) === Boolean(m.yesIfBelow) && Number(x.kind) === 0
    && (!/^QK/.test(m.asset) || Number(x.resolveAfter) > nowSec - 12 * 3600)
    && (!sport || (x.asset2 === m.asset2 && BigInt(x.targetPrice) === BigInt(m.targetPrice))));
}

// ------------------------------------------------------------------ football: match markets settled from live match data (ESPN public JSON)

/** Football markets are off unless the keeper runs with SPORTS=1 (turn on once real ESPN data has been checked). */
export const SPORTS_ON = process.env.SPORTS === '1';
export const LEAGUES = { EPL: 'eng.1', LAL: 'esp.1', BUN: 'ger.1', SEA: 'ita.1', LI1: 'fra.1', MLS: 'usa.1', ERE: 'ned.1', POR: 'por.1' };
const espn = (slug, what, q) => `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/${what}?${q}`;
const ymd = (ts) => isoDay(ts).replaceAll('-', '');
const MATCH_SECONDS = 3.5 * 3600; // kickoff to a safe full-time reading

/** Upcoming fixtures from one ESPN scoreboard response (state "pre" only). */
export function parseScoreboard(json, league, nowSec) {
  const out = [];
  for (const ev of json?.events || []) {
    const comp = ev?.competitions?.[0];
    const home = comp?.competitors?.find((c) => c.homeAway === 'home')?.team?.displayName;
    const away = comp?.competitors?.find((c) => c.homeAway === 'away')?.team?.displayName;
    const ts = Math.floor(Date.parse(ev?.date || comp?.date || '') / 1000);
    if (!/^\d{5,10}$/.test(String(ev?.id)) || !home || !away || !Number.isFinite(ts)) continue;
    if ((comp?.status?.type?.state || ev?.status?.type?.state) !== 'pre') continue;
    if (ts < nowSec + 1800 || ts > nowSec + 3 * DAY) continue;
    out.push({ id: String(ev.id), league, home: String(home).slice(0, 40), away: String(away).slice(0, 40), ts });
  }
  return out;
}

const FWD = /^(F|FW|CF|ST|SS|LF|RF|LW|RW|AM|CAM)$/i;
/** Likely scorers from a published line-up (starters in attacking positions, at most two per team). */
export function parseLineup(json) {
  const out = [];
  for (const side of json?.rosters || []) {
    const picks = (side.roster || []).filter((p) => p.starter && FWD.test(p.position?.abbreviation || '') && p.athlete?.id && p.athlete?.displayName).slice(0, 2);
    for (const p of picks) out.push({ id: String(p.athlete.id), name: String(p.athlete.displayName).slice(0, 40), team: String(side.team?.displayName || '').slice(0, 40) });
  }
  return out;
}

export async function loadFixtures({ json = getJson, nowSec = Math.floor(Date.now() / 1000), log = console.log } = {}) {
  const out = [];
  const range = `${ymd(nowSec)}-${ymd(nowSec + 3 * DAY)}`;
  await Promise.all(Object.entries(LEAGUES).map(async ([code, slug]) => {
    try { out.push(...parseScoreboard(await json(espn(slug, 'scoreboard', `dates=${range}&limit=100`)), code, nowSec)); } catch (e) { log(`  fixtures ${code}: ${String(e.message).split('\n')[0]}`); }
  }));
  out.sort((a, b) => a.ts - b.ts);
  const top = out.slice(0, 40);
  for (const f of top.filter((x) => x.ts < nowSec + 2 * 3600)) { // line-ups appear about an hour before kickoff
    try { f.players = parseLineup(await json(espn(LEAGUES[f.league], 'summary', `event=${f.id}`))); } catch { /* no line-up yet */ }
  }
  return top;
}

const SPORT_NOTE = 'Data: ESPN public match data. Full time means 90 minutes plus stoppage time. The keeper posts the numbers as evidence and anyone can dispute within the dispute window. If the match data is not published within 7 days (or the match is postponed) the market is voided and everyone is refunded.';

/** Every market one fixture can offer. `code` is the statistic the keeper will read (see sportStat). */
export function sportMarkets(f, nowSec, title = '', outlet = 'espn') {
  const out = [];
  const seed = Number(f.id) % 3;
  const close = f.ts;
  const res = f.ts + MATCH_SECONDS;
  const newsSource = `Phorva AI curator | ${isoDay(nowSec)} | sports/${outlet} | ${title || `${f.home} vs ${f.away}`}`.slice(0, 690);
  const mk = (code, tag, question, rule, n, below = false, athlete = '') => out.push({
    newsSource, asset: `SP${code}${f.id}`, asset2: athlete ? `${f.league}:${athlete}`.slice(0, 16) : f.league, kind: 0, baselinePrice: 0n, baselinePrice2: 0n,
    targetPrice: BigInt(n) * 100_000_000n, yesIfBelow: below, closeTime: BigInt(close), resolveAfter: BigInt(Math.floor(res)),
    question: `${tag}: ${question}`.slice(0, 270), resolutionRule: `${rule} ${SPORT_NOTE}`.slice(0, 690),
  });
  const vs = `${f.home} vs ${f.away}`;
  mk('H', 'Match result', `will ${f.home} beat ${f.away}?`, `YES if ${f.home} win ${vs} (more goals than ${f.away} at full time). A draw or an ${f.away} win is NO.`, 1);
  mk('A', 'Match result', `will ${f.away} win away at ${f.home}?`, `YES if ${f.away} win ${vs} (more goals than ${f.home} at full time). A draw or a ${f.home} win is NO.`, 1);
  mk('D', 'Match result', `will ${f.home} and ${f.away} draw?`, `YES if ${vs} ends level at full time. Any winner is NO.`, 1, true);
  const g = [3, 4, 3][seed];
  mk('G', 'Goals', `will ${vs} have ${g} or more goals?`, `YES if the two teams score ${g} or more goals in total at full time (own goals count).`, g);
  mk('B', 'Both teams score', `will both ${f.home} and ${f.away} score?`, `YES if ${f.home} and ${f.away} each score at least 1 goal at full time.`, 1);
  const s = [22, 24, 26][seed];
  mk('S', 'Shots', `will ${vs} have ${s} or more shots combined?`, `YES if the total shots of both teams in ${vs} (shots on and off target, from the ESPN match statistics) is ${s} or more.`, s);
  const t = [7, 8, 9][seed];
  mk('T', 'Shots on target', `will ${vs} have ${t} or more shots on target combined?`, `YES if the total shots on target of both teams in ${vs} is ${t} or more.`, t);
  mk('R', 'Red card', `will a player be sent off in ${vs}?`, `YES if at least 1 red card is shown (straight red or second yellow) in ${vs}.`, 1);
  mk('F', 'First-half substitution', `will a substitution be made before half-time in ${vs}?`, `YES if at least 1 substitution is made in the first half (before half-time) of ${vs}.`, 1);
  for (const p of (f.players || []).slice(0, 4)) {
    mk('P', 'Anytime scorer', `will ${p.name} score for ${p.team} in ${vs}?`, `YES if ${p.name} scores at least 1 goal (own goals do not count) in ${vs}. If ${p.name} does not play, the answer is NO.`, 1, false, p.id);
  }
  return out;
}

/** Ready-made drafts for the website's Create page (it only displays them and sends the transaction). */
export function buildFixtureBoard(fixtures, nowSec) {
  const list = (fixtures || []).slice(0, 24).map((f) => ({
    id: f.id, league: f.league, home: f.home, away: f.away, ts: f.ts,
    drafts: sportMarkets(f, nowSec).map((m) => ({ asset: m.asset, asset2: m.asset2, question: m.question, rule: m.resolutionRule, target: String(m.targetPrice), below: m.yesIfBelow, close: Number(m.closeTime), resolve: Number(m.resolveAfter) })),
  }));
  return list.length ? { updated: nowSec, fixtures: list } : null;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\bman (?:utd|united)\b/g, 'manchester united').replace(/\bman city\b/g, 'manchester city').replace(/\bspurs\b/g, 'tottenham').replace(/\bwolves\b/g, 'wolverhampton').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ');
const GENERIC = new Set(['united', 'city', 'real', 'athletic', 'sporting', 'club', 'football', 'town', 'rovers', 'borussia', 'inter', 'atletico', 'olympique', 'saint', 'fc']);
/** Fixtures whose team is named in a headline (e.g. "Man United's January targets" -> Manchester United's next match). */
export function fixturesForHeadline(title, fixtures) {
  const t = ` ${norm(title)} `;
  return fixtures.filter((f) => [f.home, f.away].some((team) => {
    const n = norm(team);
    if (t.includes(` ${n} `)) return true;
    return n.split(' ').some((w) => w.length >= 6 && !GENERIC.has(w) && t.includes(` ${w} `));
  }));
}

/** Evidence from one ESPN match summary: { ok, home, away, goals, ... } or throws while the match is not final. */
export function readSummary(json) {
  const comp = json?.header?.competitions?.[0];
  const st = comp?.status?.type;
  if (!comp || !st) throw new Error('espn: no match header');
  if (st.state !== 'post' || st.completed === false) throw new Error(`espn: match not finished (${st.state || '?'})`);
  if (/extra|pen|shootout/i.test(`${st.description || ''} ${st.detail || ''}`)) throw new Error('espn: extra time or penalties, not settled automatically');
  const side = (ha) => comp.competitors?.find((c) => c.homeAway === ha);
  const home = Number(side('home')?.score), away = Number(side('away')?.score);
  if (!Number.isInteger(home) || !Number.isInteger(away)) throw new Error('espn: no final score');
  const key = Array.isArray(json.keyEvents) ? json.keyEvents : [];
  const kind = (e) => `${e?.type?.text || ''} ${e?.type?.type || ''}`.toLowerCase();
  const isGoal = (e) => (e.scoringPlay === true || /goal|penalty - scored|penalty scored/.test(kind(e))) && !/no goal|disallow|cancel|missed|saved/.test(kind(e));
  const stat = (name) => {
    const vals = (json.boxscore?.teams || []).map((t) => (t.statistics || []).find((s) => String(s.name).toLowerCase() === name.toLowerCase()));
    return vals.length >= 2 && vals.every((v) => v && Number.isFinite(Number(v.displayValue ?? v.value))) ? vals.reduce((a, v) => a + Number(v.displayValue ?? v.value), 0) : null;
  };
  return { home, away, key, kind, isGoal, stat, goals: home + away };
}

/** The number a statistic code stands for in a finished match (home/away are 0 or 1 stat names, see sportMarkets). */
export function sportStat(code, json, athleteId = '') {
  const r = readSummary(json);
  switch (code) {
    case 'H': return { price: r.home - r.away, evidence: `ESPN final score ${r.home}-${r.away} (home minus away = ${r.home - r.away})` };
    case 'A': return { price: r.away - r.home, evidence: `ESPN final score ${r.home}-${r.away} (away minus home = ${r.away - r.home})` };
    case 'D': return { price: Math.abs(r.home - r.away), evidence: `ESPN final score ${r.home}-${r.away}` };
    case 'G': return { price: r.goals, evidence: `ESPN final score ${r.home}-${r.away}: ${r.goals} goals` };
    case 'B': return { price: Math.min(r.home, r.away), evidence: `ESPN final score ${r.home}-${r.away}` };
    case 'S': case 'T': {
      const n = r.stat(code === 'S' ? 'totalShots' : 'shotsOnTarget');
      if (n === null) throw new Error('espn: shot statistics not published yet');
      return { price: n, evidence: `ESPN match statistics: ${code === 'S' ? 'total shots' : 'shots on target'} (both teams) = ${n}` };
    }
    case 'R': {
      let n = r.stat('redCards');
      if (n === null) {
        if (!r.key.some((e) => /card/.test(r.kind(e)))) throw new Error('espn: card data not published');
        n = r.key.filter((e) => /red card/.test(r.kind(e))).length;
      }
      return { price: n, evidence: `ESPN: ${n} red card(s) in the match` };
    }
    case 'F': {
      const subs = r.key.filter((e) => /substitution/.test(r.kind(e)));
      if (!subs.length) throw new Error('espn: substitution data not published');
      const first = subs.filter((e) => (e.period?.number ? e.period.number === 1 : Number(e.clock?.value) <= 2820)).length;
      return { price: first, evidence: `ESPN: ${first} first-half substitution(s) out of ${subs.length}` };
    }
    case 'P': {
      const goals = r.key.filter((e) => r.isGoal(e));
      if (goals.length !== r.goals) throw new Error(`espn: goal events (${goals.length}) do not match the score (${r.goals}) yet`);
      const n = goals.filter((e) => !/own goal/.test(r.kind(e)) && String(e.participants?.[0]?.athlete?.id) === String(athleteId)).length;
      return { price: n, evidence: `ESPN: player ${athleteId} scored ${n} goal(s)` };
    }
    default: throw new Error(`unknown football statistic ${code}`);
  }
}

// --- reading what is already on chain
const horizonClass = (m) => { const g = Number(m.resolveAfter) - Number(m.closeTime); return g >= 150000 ? H72 : g >= 40000 ? H24 : H3; };
const isActive = (m) => Number(m.status) <= 4; // Open..Disputed
const keyOf = (asset, kind, asset2, h) => `${asset}|${Number(kind)}|${asset2 || ''}|${h}`;
export function parseCurator(m) {
  const f = (m.newsSource || '').split(' | ');
  if (f[0] !== 'Phorva AI curator') return null;
  const third = f[2] || '';
  const cat = third.includes('/') && CATS.includes(third.split('/')[0]) ? third.split('/')[0] : 'crypto'; // old format = crypto feeds
  return { date: f[1], cat, outlet: third.split('/')[1] || third, title: f.slice(3).join(' | ') };
}
/** Skip a (asset, kind, second asset, horizon) that is still active, or was created in the last 12 hours. */
export function isDuplicate(spec, horizon, markets, nowSec) {
  const [k, A, B] = spec.split(':');
  const kind = k === 'move' ? 2 : k === 'rel' ? 1 : 0;
  const want = keyOf(A, kind, k === 'rel' ? B : '', horizon);
  return markets.some((m) => {
    if (keyOf(m.asset, m.kind, m.asset2, horizonClass(m)) !== want) return false;
    const h = horizonClass(m);
    const created = Number(m.resolveAfter) - h;
    return isActive(m) || created > nowSec - 12 * 3600;
  });
}

/**
 * Choose at most one market to publish now. deps.headlines() -> [{ cat, outlet, title }], deps.spot(symbols) -> {SYM: price}.
 * Returns { market, cat, title, outlet, spec, horizon } or { skip: reason }.
 */
export async function planMarket({ nowSec, markets, keeper, headlines, spot, macro = null, fixtures = [], maxAttempts = 16 }) {
  const day = new Date(nowSec * 1000);
  const today = day.toISOString().slice(0, 10);
  const mine = markets.filter((m) => m.creator.toLowerCase() === keeper.toLowerCase()).map((m) => ({ m, p: parseCurator(m) })).filter((x) => x.p);
  const todays = mine.filter((x) => x.p.date === today);
  const allowed = Math.min(MAX_PER_DAY, Math.floor(day.getUTCHours() / SLOT_HOURS) + 1);
  if (todays.length >= allowed) return { skip: `${todays.length}/${allowed} markets published so far today, waiting for the next slot` };
  const counts = {};
  for (const x of todays) counts[x.p.cat] = (counts[x.p.cat] || 0) + 1;
  const dayIndex = Math.floor(nowSec / 86400);
  const used = new Set(mine.map((x) => x.p.title));
  const all = (await headlines()).filter((h) => !used.has(h.title));
  // rotate the measurement time (3 hours / 1 day / 3 days) and spread the day over different assets and question styles
  const horizons = shuffled([H3, H24, H72], dayIndex * 13 + todays.length * 5);
  const usedAsset = {}; const usedKind = {};
  for (const x of todays) { for (const a of [x.m.asset, x.m.asset2]) if (a) usedAsset[a] = (usedAsset[a] || 0) + 1; usedKind[Number(x.m.kind)] = (usedKind[Number(x.m.kind)] || 0) + 1; }
  const wear = (spec) => {
    const [k, A, B] = spec.split(':');
    return (usedAsset[A] || 0) * 2 + (B ? usedAsset[B] || 0 : 0) + (usedKind[k === 'move' ? 2 : k === 'rel' ? 1 : 0] || 0) + (k === 'move' ? 1.5 : 0) + (k === 'rise' || k === 'fall' ? 0.5 : 0);
  };
  let attempts = 0;
  const dataToday = todays.filter((x) => dataAsset(x.m.asset)).length;
  /** Event markets settled from public data (Fed decision, CPI, jobs, earthquakes); at most 2 a day. */
  function tryData(topics, cat, title, outlet) {
    if (dataToday >= 2) return null;
    for (const topic of shuffled(topics, dayIndex * 7 + todays.length)) {
      for (const market of shuffled(dataMarkets(topic, macro, nowSec, title, cat, outlet), dayIndex * 3 + todays.length)) {
        if (isDataDuplicate(market, markets, nowSec) || validateMarket(market, nowSec)) continue;
        return { market, cat, title, outlet, spec: `data:${market.asset}`, horizon: Number(market.resolveAfter) - nowSec };
      }
    }
    return null;
  }

  const sportsToday = todays.filter((x) => /^SP/.test(x.m.asset)).length;
  /** Match markets for fixtures (the ones a headline names first), one new market per call. */
  function trySport(list, title, outlet) {
    if (sportsToday >= 3) return null;
    for (const f of list) {
      const offers = sportMarkets(f, nowSec, title, outlet);
      const have = new Set(markets.filter((x) => x.asset?.endsWith(f.id) && /^SP/.test(x.asset)).map((x) => x.asset[2]));
      const fresh = shuffled(offers.filter((o) => !have.has(o.asset[2]) || o.asset[2] === 'P'), dayIndex * 11 + todays.length + Number(f.id) % 97);
      for (const market of fresh) {
        if (isDataDuplicate(market, markets, nowSec) || validateMarket(market, nowSec)) continue;
        return { market, cat: 'sports', title: title || `${f.home} vs ${f.away}`, outlet, spec: `sport:${market.asset}`, horizon: Number(market.resolveAfter) - nowSec };
      }
    }
    return null;
  }

  async function tryCandidates(specs, cat, title, outlet) {
    for (const horizon of horizons) {
      const order = shuffled(specs, dayIndex * 31 + todays.length * 7 + horizon).map((spec, i) => ({ spec, i })).sort((a, b) => wear(a.spec) - wear(b.spec) || a.i - b.i).map((x) => x.spec);
      for (const spec of order) {
        if (!specAssets(spec).every((a) => eligible(a, nowSec, horizon))) continue;
        if (isDuplicate(spec, horizon, markets, nowSec)) continue;
        if (attempts++ >= maxAttempts) return null;
        const syms = specAssets(spec);
        let prices;
        try { prices = await spot(syms); } catch { continue; }
        if (syms.some((s) => !(prices?.[s] > 0))) continue;
        if (syms.some((s) => prices[s] * 1e8 < 5000)) continue; // prices are stored with 8 decimals: too tiny a price would be too coarse to settle fairly
        const market = buildMarket(spec, title, cat, outlet, horizon, prices, nowSec, tagForHeadline(title, cat, spec));
        if (validateMarket(market, nowSec)) continue;
        return { market, cat, title, outlet, spec, horizon };
      }
    }
    return null;
  }

  const stamp = (spec) => {
    const [, A, B] = spec.split(':');
    return B ? `${cap(ASSETS[A].name)} vs ${ASSETS[B].name}, daily check` : `${cap(ASSETS[A].name)}, daily check`;
  };
  // Pass 1 keeps each category on its own kind of asset (a tech market is about a tech stock). Only when nothing is
  // tradable right now (nights, weekends) does pass 2 allow the crypto proxy, so the day still reaches 5+ markets.
  for (const proxy of [false, true]) {
    for (const cat of rankCategories(counts, dayIndex)) {
      if (cat === 'sports') {
        if (proxy) continue;
        for (const h of all.filter((x) => x.cat === 'sports').slice(0, 20)) {
          const r = trySport(fixturesForHeadline(h.title, fixtures), h.title, h.outlet);
          if (r) return r;
        }
        const r = trySport(shuffled(fixtures, dayIndex * 5 + todays.length), '', 'espn');
        if (r) return r;
        continue;
      }
      for (const h of all.filter((x) => x.cat === cat).slice(0, 12)) {
        if (!proxy) {
          const dt = dataTopicsFor(h.title);
          const r = dt.length ? tryData(dt, cat, h.title, h.outlet) : null;
          if (r) return r;
        }
        const specs = draftsForHeadline(h.title, cat);
        if (!specs.length) continue;
        const r = await tryCandidates(specs, cat, h.title, h.outlet);
        if (r) return r;
      }
      if (!proxy && (cat === 'finance' || cat === 'world')) {
        const r = tryData(cat === 'finance' ? ['fed', 'cpi', 'unr'] : ['quake'], cat, cat === 'finance' ? 'Economic calendar' : 'Earthquake watch', 'market-watch');
        if (r) return r;
      }
      // no usable headline for this category: a clearly labelled market-watch market keeps the day moving
      for (const spec of shuffled(proxy ? CRYPTO_PROXY : WATCH[cat] || [], dayIndex * 17 + todays.length).sort((a, b) => wear(a) - wear(b))) {
        const r = await tryCandidates([spec], cat, stamp(spec), 'market-watch');
        if (r) return r;
      }
    }
  }
  return { skip: 'no eligible market right now (all categories at the cap, closed, or duplicated)' };
}

// ------------------------------------------------------------------ network helpers

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

// Price sample closest to `ts` (unix seconds) from CoinGecko, as { price, at }.
async function coingecko(id, ts) {
  const d = await getJson(`https://api.coingecko.com/api/v3/coins/${id}/market_chart/range?vs_currency=usd&from=${ts - 1800}&to=${ts + 1800}`);
  const pts = (d.prices || []).map(([ms, p]) => ({ at: Math.floor(ms / 1000), price: p })).filter((p) => Number.isFinite(p.price) && p.price > 0);
  if (!pts.length) throw new Error('coingecko: no samples');
  return pts.sort((a, b) => Math.abs(a.at - ts) - Math.abs(b.at - ts))[0];
}
async function coinbase(product, ts) {
  const rows = await getJson(
    `https://api.exchange.coinbase.com/products/${product}/candles?granularity=60&start=${new Date((ts - 300) * 1000).toISOString()}&end=${new Date((ts + 300) * 1000).toISOString()}`,
  ); // [time, low, high, open, close, volume]
  if (!rows.length) throw new Error('coinbase: no candles');
  const c = rows.sort((a, b) => Math.abs(a[0] - ts) - Math.abs(b[0] - ts))[0];
  return { at: c[0], price: Number(c[4]) };
}
const yahooUrl = (t, q) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(t)}?interval=1m&${q}`;
const iso = (s) => new Date(s * 1000).toISOString().slice(0, 16) + 'Z';

/** Returns { price, evidence } or throws if the data is missing / broken / sources disagree. */
export async function priceAt(asset, ts, opts = {}) {
  const maxAge = opts.maxAge ?? MAX_SAMPLE_AGE;
  const maxGap = opts.maxGap ?? MAX_SOURCE_GAP;
  const dat = dataAsset(asset);
  if (dat) return dataValueAt(dat, ts, { ...(opts.fetchers || {}), asset2: opts.asset2 });
  const a = ASSETS[asset];
  if (!a) throw new Error(`unsupported asset ${asset}`);
  if (a.yh) {
    const d = await getJson(yahooUrl(a.yh, `period1=${ts - 4 * 86400}&period2=${ts + 180}`));
    const s = parseYahoo(d, ts);
    const evidence = `Yahoo Finance ${a.yh} ${s.price} @${iso(s.at)} (single source)${s.closed ? `; exchange closed at the measurement time, last trade ${iso(s.at)}` : ''}`;
    return { price: s.price, evidence };
  }
  const samples = [];
  try { samples.push({ src: 'CoinGecko', ...(await coingecko(a.cg, ts)) }); } catch (e) { console.log(`  ${e.message}`); }
  if (a.cb) {
    try { samples.push({ src: 'Coinbase', ...(await coinbase(a.cb, ts)) }); } catch (e) { console.log(`  ${e.message}`); }
  }
  const fresh = samples.filter((s) => Math.abs(s.at - ts) <= maxAge && Number.isFinite(s.price) && s.price > 0);
  if (!fresh.length) throw new Error('no sample close enough to the measurement time');
  if (fresh.length > 1) {
    const [x, y] = [fresh[0].price, fresh[1].price];
    if (Math.abs(x - y) / Math.min(x, y) > maxGap) throw new Error(`sources disagree: ${x} vs ${y}`);
  }
  return { price: fresh[0].price, evidence: fresh.map((s) => `${s.src} ${s.price} @${s.at}`).join('; ') };
}

/** Live prices for the baseline of new markets: { SYM: number }. */
async function spot(symbols) {
  const out = {};
  const crypto = symbols.filter((s) => !isYahoo(s));
  if (crypto.length) {
    const res = await getJson(`https://api.coingecko.com/api/v3/simple/price?ids=${crypto.map((s) => ASSETS[s].cg).join(',')}&vs_currencies=usd`);
    for (const s of crypto) out[s] = res[ASSETS[s].cg]?.usd;
  }
  for (const s of symbols.filter(isYahoo)) {
    try { out[s] = parseYahooSpot(await getJson(yahooUrl(ASSETS[s].yh, 'range=5d'))); } catch (e) { console.log(`  spot ${s}: ${e.message}`); }
  }
  return out;
}

// ------------------------------------------------------------------ price board (browsers cannot call Yahoo, so the keeper publishes one file)

/** Latest trade { price, at } from a Yahoo chart response. */
export function parseYahooQuote(json) {
  const price = parseYahooSpot(json);
  const r = json?.chart?.result?.[0];
  const t = (r?.timestamp || []).filter(Number.isFinite);
  const at = Number.isFinite(r?.meta?.regularMarketTime) ? r.meta.regularMarketTime : t[t.length - 1];
  return { price, at: Number.isFinite(at) ? at : null };
}

const round6 = (x) => Math.round(x * 1e6) / 1e6;

/** { updated, prices: {SYM: usd}, asOf: {SYM: unix} } or null when nothing could be fetched. `get` is injectable for tests. */
export async function buildBoard({ get = getJson, nowSec = Math.floor(Date.now() / 1000), log = console.log } = {}) {
  const prices = {};
  const asOf = {};
  const crypto = Object.keys(ASSETS).filter((s) => !isYahoo(s));
  try {
    const res = await get(`https://api.coingecko.com/api/v3/simple/price?ids=${crypto.map((s) => ASSETS[s].cg).join(',')}&vs_currencies=usd`);
    for (const s of crypto) {
      const p = res?.[ASSETS[s].cg]?.usd;
      if (Number.isFinite(p) && p > 0) prices[s] = round6(p);
    }
  } catch (e) { log(`  board: coingecko ${e.message}`); }
  await Promise.all(crypto.filter((s) => !(s in prices) && ASSETS[s].cb).map(async (s) => {
    try {
      const d = await get(`https://api.coinbase.com/v2/prices/${ASSETS[s].cb}/spot`);
      const p = Number(d?.data?.amount);
      if (Number.isFinite(p) && p > 0) prices[s] = round6(p);
    } catch (e) { log(`  board: coinbase ${s} ${e.message}`); }
  }));
  await Promise.all(Object.keys(ASSETS).filter(isYahoo).map(async (s) => {
    try {
      const q = parseYahooQuote(await get(yahooUrl(ASSETS[s].yh, 'range=5d')));
      prices[s] = round6(q.price);
      if (q.at) asOf[s] = q.at;
    } catch (e) { log(`  board: ${s} ${e.message}`); }
  }));
  if (!Object.keys(prices).length) return null;
  return { updated: nowSec, prices, asOf };
}

export const scrub = (text, token) => (token ? String(text).split(token).join('***') : String(text));

/** The git commands that publish the board. Pure, so tests can inspect them. */
export function pushCommands(repo, token, files = ['prices.json']) {
  return [
    ['init', '-q', '-b', 'data'],
    ['add', ...files],
    ['-c', 'user.name=phorva-keeper', '-c', 'user.email=keeper@users.noreply.github.com', 'commit', '-q', '-m', 'price board'],
    ['push', '-q', '--force', `https://x-access-token:${token}@github.com/${repo}.git`, 'HEAD:refs/heads/data'],
  ];
}

/** Force-push prices.json to the `data` branch from a throwaway repo. Never throws; never logs the token. */
export async function publishBoard(board, { env = process.env, run = promisify(execFile), log = console.log, news = null, fixtureBoard = null } = {}) {
  if (!board) return false;
  const file = env.PRICES_FILE;
  if (file) { try { writeFileSync(file, JSON.stringify(board)); } catch (e) { log(`  board: could not write ${file}: ${e.message}`); } }
  const nfile = env.NEWS_FILE;
  if (nfile && news) { try { writeFileSync(nfile, JSON.stringify(news)); } catch (e) { log(`  news: could not write ${nfile}: ${e.message}`); } }
  const token = env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  if (!token || !repo || env.PUBLISH_PRICES === 'off') return false;
  let dir;
  try {
    dir = await mkdtemp(join(tmpdir(), 'pv-board-'));
    await writeFile(join(dir, 'prices.json'), JSON.stringify(board));
    const files = ['prices.json'];
    if (news) { await writeFile(join(dir, 'news.json'), JSON.stringify(news)); files.push('news.json'); }
    if (fixtureBoard) { await writeFile(join(dir, 'fixtures.json'), JSON.stringify(fixtureBoard)); files.push('fixtures.json'); }
    for (const args of pushCommands(repo, token, files)) {
      await run('git', args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 60_000 });
    }
    log(`  price board published (${Object.keys(board.prices).length} assets${news ? `, ${news.items.length} headlines` : ''})`);
    return true;
  } catch (e) {
    log(`  price board not published: ${scrub(String(e.stderr || e.message).split('\n')[0], token)}`);
    return false;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ------------------------------------------------------------------ baseline check for markets created in a browser

/** When was the market created? The site sets closeTime = c + max(600, (resolveAfter - c) / 4). */
export function creationTime(closeTime, resolveAfter) {
  const close = Number(closeTime);
  const res = Number(resolveAfter);
  const cB = (4 * close - res) / 3;
  return Math.round((res - cB) / 4 >= 600 ? cB : close - 600);
}
export const baselineLimit = (asset) => (ASSETS[asset]?.cls === 'crypto' ? 0.025 : 0.03);

/**
 * Compare a creator-supplied baseline with the real price at creation time.
 * `lookup(asset, ts)` returns { price }. Returns { status: 'ok' | 'skip' | 'unverifiable', pct?, asset? }.
 */
export async function baselineCheck(m, keeper, lookup) {
  if (String(m.creator).toLowerCase() === String(keeper).toLowerCase()) return { status: 'ok', why: 'curator' };
  if (m.kind !== 1 && m.kind !== 2) return { status: 'ok', why: 'threshold' };
  const c = creationTime(m.closeTime, m.resolveAfter);
  const legs = [[m.asset, m.baselinePrice]];
  if (m.kind === 1) legs.push([m.asset2, m.baselinePrice2]);
  let worst = null;
  for (const [asset, base] of legs) {
    let real;
    try { real = (await lookup(asset, c)).price; } catch { return { status: 'unverifiable', asset }; }
    const dev = Math.abs(Number(base) / 1e8 / real - 1);
    if (dev > baselineLimit(asset) && (!worst || dev > worst.dev)) worst = { dev, asset };
  }
  return worst ? { status: 'skip', pct: Math.round(worst.dev * 1000) / 10, asset: worst.asset } : { status: 'ok' };
}

async function headlines() {
  // same cleaned, re-sorted news as the public page, stories covered by several outlets first
  try {
    const n = await fetchNews();
    if (n?.items?.length) {
      return [...n.items].sort((a, b) => b.hot - a.hot || b.ts - a.ts).map((i) => ({ cat: i.cat, outlet: i.source, title: i.title }));
    }
  } catch (e) { console.log(`  news for curator: ${e.message}`); }
  const out = [];
  await Promise.all(RSS.map(async (f) => {
    try {
      const res = await fetch(f.url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      for (const title of parseFeed(await res.text())) { const c = classify({ cat: f.cat, title }); if (c) out.push({ cat: c.cat, outlet: f.outlet, title }); }
    } catch (e) {
      console.log(`  news feed ${f.outlet} (${f.cat}): ${e.message}`);
    }
  }));
  return out;
}

// ------------------------------------------------------------------ main (only when run directly)

async function main() {
  const { createPublicClient, createWalletClient, http } = await import('viem');
  const { privateKeyToAccount } = await import('viem/accounts');
  const { bscTestnet: viemBsc } = await import('viem/chains');
  const { ZamaSDK, memoryStorage } = await import('@zama-fhe/sdk');
  const { createConfig } = await import('@zama-fhe/sdk/viem');
  const { node } = await import('@zama-fhe/sdk/node');
  const { bscTestnet } = await import('@zama-fhe/sdk/chains');

  const here = (f) => new URL(f, import.meta.url);
  const art = JSON.parse(readFileSync(here('../deploy/PhorvaVeil.json'), 'utf8'));
  const deployed = JSON.parse(readFileSync(here('../deploy/bsc-testnet.veil.json'), 'utf8'));
  const { KEEPER_KEY, RPC_URL = 'https://bsc-testnet-dataseed.bnbchain.org' } = process.env;
  if (!KEEPER_KEY) throw new Error('KEEPER_KEY is required');

  const CONTRACT = deployed.address;
  const chain = { ...viemBsc, rpcUrls: { default: { http: [RPC_URL] } } };
  const publicClient = createPublicClient({ chain, transport: http(RPC_URL) });
  const account = privateKeyToAccount(KEEPER_KEY.startsWith('0x') ? KEEPER_KEY : `0x${KEEPER_KEY}`);
  const walletClient = createWalletClient({ account, chain, transport: http(RPC_URL) });
  const sdk = new ZamaSDK(
    createConfig({ chains: [bscTestnet], publicClient, walletClient, storage: memoryStorage, relayers: { [bscTestnet.id]: node() } }),
  );

  const S = { Open: 0, Closed: 1, Finalized: 2, Proposed: 3, Disputed: 4, Resolved: 5, Voided: 6 };
  const read = (fn, args = []) => publicClient.readContract({ address: CONTRACT, abi: art.abi, functionName: fn, args });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function send(functionName, args, opts = {}) {
    const hash = await walletClient.writeContract({
      address: CONTRACT, abi: art.abi, functionName, args, account, chain, ...(opts.value !== undefined ? { value: opts.value } : {}),
    });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${functionName} reverted`);
    console.log(`  ${functionName} ok (${hash})`);
  }

  const warned = new Set();
  let fixtures = null;
  let fixturesAt = 0;
  let lastBoard = 0;
  let lastNews = null;
  let lastNewsAt = 0;
  async function maybePublishBoard() {
    const every = Number(process.env.PRICE_PUBLISH_MIN || 4) * 60_000;
    if (Date.now() - lastBoard < every) return;
    lastBoard = Date.now();
    try {
      const newsEvery = Number(process.env.NEWS_PUBLISH_MIN || 10) * 60_000;
      if (!lastNews || Date.now() - lastNewsAt >= newsEvery) {
        lastNewsAt = Date.now();
        const fresh = await fetchNews().catch(() => null);
        if (fresh) lastNews = fresh; // never replace good news with nothing
      }
      if (SPORTS_ON && (!fixtures || Date.now() - fixturesAt > 20 * 60_000)) { fixturesAt = Date.now(); const fx = await loadFixtures().catch(() => null); if (fx) fixtures = fx; }
      await publishBoard(await buildBoard(), { news: lastNews, fixtureBoard: buildFixtureBoard(fixtures, Math.floor(Date.now() / 1000)) });
    } catch (e) { console.log(`  price board: ${String(e.message).split('\n')[0]}`); }
  }

  async function step(id) {
    const m = await read('getMarket', [id]);
    const now = Number((await publicClient.getBlock()).timestamp);
    const label = `market ${id} [status ${m.status}] "${m.question.slice(0, 50)}"`;

    if (m.status === S.Open && now >= Number(m.closeTime)) {
      console.log(`${label}: closing`);
      return send('closeMarket', [id]);
    }
    if (m.status === S.Closed) {
      console.log(`${label}: public decrypt + finalize`);
      const [yesH, noH] = await read('poolHandles', [id]);
      const pub = await sdk.decryption.decryptPublicValues([yesH, noH]);
      const pick = (h) => BigInt(pub.clearValues[Object.keys(pub.clearValues).find((k) => k.toLowerCase() === h.toLowerCase())]);
      return send('finalizeMarket', [id, pick(yesH), pick(noH), pub.decryptionProof]);
    }
    if (m.status === S.Finalized && now >= Number(m.resolveAfter)) {
      if (!m.asset) return console.log(`${label}: text-only market, left for manual resolution`);
      if (account.address.toLowerCase() !== (await read('resolver')).toLowerCase()) {
        return console.log(`${label}: this key is not the resolver, skipping`);
      }
      const ts = Number(m.resolveAfter);
      const chk = await baselineCheck(m, account.address, (asset, t) => priceAt(asset, t, { maxAge: 35 * 60, maxGap: 0.03 }));
      if (chk.status !== 'ok') {
        const key = `${id}:${chk.status}`;
        if (!warned.has(key)) {
          warned.add(key);
          console.log(chk.status === 'skip' ? `skip #${id}: baseline off by ${chk.pct}% on ${chk.asset} (creator-supplied)` : `skip #${id}: cannot verify the baseline yet (${chk.asset} price lookup failed), will retry`);
        }
        return;
      }
      const a1 = await priceAt(m.asset, ts, { asset2: m.asset2 });
      let yes;
      let text;
      if (m.kind === 0) {
        const scaled = BigInt(Math.round(a1.price * 1e8));
        yes = m.yesIfBelow ? scaled < m.targetPrice : scaled >= m.targetPrice;
        text = `${m.asset}=${a1.price} ${m.yesIfBelow ? 'below' : 'at/above'} ${Number(m.targetPrice) / 1e8} -> ${yes ? 'YES' : 'NO'} | ${a1.evidence}`;
      } else if (m.kind === 1) {
        const a2 = await priceAt(m.asset2, ts);
        const r1 = a1.price / (Number(m.baselinePrice) / 1e8);
        const r2 = a2.price / (Number(m.baselinePrice2) / 1e8);
        yes = r1 > r2;
        text = `${m.asset} ${((r1 - 1) * 100).toFixed(2)}% vs ${m.asset2} ${((r2 - 1) * 100).toFixed(2)}% -> ${yes ? 'YES' : 'NO'} | ${a1.evidence} | ${a2.evidence}`;
      } else {
        const move = Math.abs(a1.price / (Number(m.baselinePrice) / 1e8) - 1) * 10000;
        yes = move >= Number(m.targetPrice);
        text = `${m.asset} moved ${(move / 100).toFixed(2)}% (need ${Number(m.targetPrice) / 100}%) -> ${yes ? 'YES' : 'NO'} | ${a1.evidence}`;
      }
      console.log(`${label}: proposing ${text}`);
      return send('proposeResult', [id, yes, text.slice(0, 690)]);
    }
    if (m.status === S.Proposed) {
      const window = Number(await read('disputeWindow'));
      if (now >= Number(m.proposedAt) + window) {
        console.log(`${label}: dispute window over, finalizing`);
        return send('finalizeResult', [id]);
      }
    }
  }

  let macro = null;
  let macroAt = 0;
  async function curate(markets) {
    if (process.env.CURATE === 'off') return;
    const bal = Number(await publicClient.getBalance({ address: account.address })) / 1e18;
    if (bal < MIN_KEEPER_BALANCE) return console.log(`curator: keeper balance ${bal} tBNB is below ${MIN_KEEPER_BALANCE}, skipping`);
    const nowSec = Number((await publicClient.getBlock()).timestamp);
    if (!macro || Date.now() - macroAt > 6 * 3600_000) { macroAt = Date.now(); const fresh = await loadMacro({ nowSec }).catch(() => null); if (fresh && Object.keys(fresh).length) macro = fresh; }
    if (SPORTS_ON && (!fixtures || Date.now() - fixturesAt > 20 * 60_000)) { fixturesAt = Date.now(); const fx = await loadFixtures({ nowSec }).catch(() => null); if (fx) fixtures = fx; }
    const plan = await planMarket({ nowSec, markets, keeper: account.address, headlines, spot, macro, fixtures: fixtures || [] });
    if (plan.skip) return console.log(`curator: ${plan.skip}`);
    const { question, resolutionRule, ...rest } = plan.market;
    console.log(`curator: publishing [${plan.cat}] "${question}" (${plan.outlet}: "${plan.title}")`);
    return send('createMarket', [{ question, resolutionRule, ...rest }], { value: await read('BOND') });
  }

  async function housekeeping(markets) {
    // give the curator's bonds back once markets are settled, then pull them in
    for (let id = 0; id < markets.length; id++) {
      const m = markets[id];
      if (m.creator.toLowerCase() === account.address.toLowerCase() && (m.status === S.Resolved || m.status === S.Voided) && !m.bondReleased) {
        try { await send('releaseBond', [BigInt(id)]); } catch (e) { console.log(`  releaseBond ${id}: ${e.shortMessage || e.message}`); }
      }
    }
    const owed = await read('pendingWithdrawals', [account.address]);
    if (owed > 0n) { try { await send('withdraw', []); } catch (e) { console.log(`  withdraw: ${e.shortMessage || e.message}`); } }
  }

  async function runOnce() {
    await maybePublishBoard();
    const count = Number(await read('marketCount'));
    console.log(`keeper ${account.address} on ${CONTRACT}: ${count} markets`);
    const bal = await publicClient.getBalance({ address: account.address });
    console.log(`keeper gas balance: ${Number(bal) / 1e18} tBNB`);
    for (let id = 0; id < count; id++) {
      try {
        await step(BigInt(id));
      } catch (e) {
        console.log(`market ${id}: ${String(e.shortMessage || e.message).split('\n')[0]} (will retry next pass)`);
        await sleep(500);
      }
    }
    try {
      const markets = await Promise.all(Array.from({ length: Number(await read('marketCount')) }, (_, i) => read('getMarket', [BigInt(i)])));
      await housekeeping(markets);
      await curate(markets);
    } catch (e) {
      console.log(`curator: ${String(e.shortMessage || e.message).split('\n')[0]}`);
    }
  }

  // LOOP_MINUTES keeps the keeper working for a whole window (one GitHub trigger covers many passes).
  const loopMinutes = Number(process.env.LOOP_MINUTES || 0);
  const stopAt = Date.now() + loopMinutes * 60 * 1000;
  do {
    await runOnce();
    if (loopMinutes && Date.now() < stopAt) await sleep(90_000);
  } while (loopMinutes && Date.now() < stopAt);
  console.log('keeper run done');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
