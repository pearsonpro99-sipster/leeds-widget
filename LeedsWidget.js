// Leeds United men's first team: Home Screen widget for the Scriptable app.
// Extra large needs iOS 27. If space is tight, the shop is cut first, then headlines.
// The shop section only appears when there is a confirmed offer.
// Scores, fixtures and table come live from ESPN (no key).
// Tickets, injuries, news and shop come from data.json, updated each morning.

const REPO = "pearsonpro99-sipster/leeds-widget"; // public GitHub repo holding data.json
const DATA_URL = `https://raw.githubusercontent.com/${REPO}/main/data.json`;

const TEAM = "357";
const ESPN = "https://site.api.espn.com/apis";
const SCHEDULE = `${ESPN}/site/v2/sports/soccer/all/teams/${TEAM}/schedule`;
const TICKET_LIST = "https://www.leedsunited.com/en/news/listing/ticketing";
const SHOP = "https://shop.leedsunited.com/en/";
const TZ = "Europe/London";

const BLUE = new Color("#1D428A");
const YELLOW = new Color("#FFCD00");
const WHITE = new Color("#FFFFFF");
const SOFT = new Color("#4A68A1"); // quieter blue for sources and times

// ---------- UK dates ----------
function uk(date, opts) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...opts }).format(date);
}
const ukDay = d => uk(d, { year: "numeric", month: "2-digit", day: "2-digit" });
const ukTime = d => uk(d, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ukDate = d => uk(d, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
const shortDate = d => uk(d, { day: "numeric", month: "short" });

function stamp(iso) {
  if (!iso) return "Not updated yet";
  const d = new Date(iso);
  const today = ukDay(d) === ukDay(new Date());
  return "Updated " + (today ? "" : shortDate(d) + " ") + ukTime(d);
}

// ---------- Loading, with the last good copy kept for when you're offline ----------
const fm = FileManager.local();
const cachePath = name => fm.joinPath(fm.cacheDirectory(), `leeds-${name}.json`);

async function load(name, fetcher) {
  try {
    const value = await fetcher();
    fm.writeString(cachePath(name), JSON.stringify(value));
    return value;
  } catch (e) {
    console.warn(`${name}: ${e}`);
    try { return JSON.parse(fm.readString(cachePath(name))); } catch (_) { return null; }
  }
}

async function getJSON(url) {
  const r = new Request(url);
  r.timeoutInterval = 12;
  const body = await r.loadJSON();
  if (r.response.statusCode !== 200) throw new Error(`HTTP ${r.response.statusCode} ${url}`);
  return body;
}

// The badge comes from ESPN's feed and is kept on the phone after the first load.
async function loadBadge(url) {
  const path = fm.joinPath(fm.cacheDirectory(), "leeds-badge.png");
  try {
    if (fm.fileExists(path)) return fm.readImage(path);
    if (!url) return null;
    const image = await new Request(url).loadImage();
    fm.writeImage(path, image);
    return image;
  } catch (e) { console.warn("badge: " + e); return null; }
}

function simplify(e) {
  const c = e.competitions[0];
  const us = c.competitors.find(t => t.team.id === TEAM);
  const them = c.competitors.find(t => t.team.id !== TEAM);
  if (!us || !them) return null;
  const score = t => t.score == null ? null
    : typeof t.score === "object" ? t.score.displayValue : String(t.score);
  const league = e.league || {};
  return {
    id: e.id,
    date: e.date,
    timeKnown: e.timeValid !== false && c.timeValid !== false,
    slug: league.slug || "eng.1",
    competition: (league.abbreviation || league.name || "").replace(/^English /, ""),
    home: us.homeAway === "home",
    opponent: them.team.displayName,
    us: score(us),
    them: score(them),
    state: c.status.type.state,
    completed: c.status.type.completed === true,
    status: c.status.type.name,
    detail: c.status.type.shortDetail || "",
    url: (((e.links || [])[0]) || {}).href || null
  };
}

async function fetchMatches() {
  const [fixtures, results, table] = await Promise.all([
    getJSON(SCHEDULE + "?fixture=true"),
    getJSON(SCHEDULE),
    getJSON(`${ESPN}/v2/sports/soccer/eng.1/standings`)
  ]);
  const byId = {};
  for (const e of [...fixtures.events, ...results.events]) {
    const m = simplify(e);
    if (m) byId[m.id] = m;
  }
  const all = Object.values(byId).sort((a, b) => new Date(a.date) - new Date(b.date));

  // Matchday: the scoreboard carries the live score and clock.
  const today = all.find(m => ukDay(new Date(m.date)) === ukDay(new Date()));
  if (today) {
    try {
      const day = uk(new Date(today.date), { year: "numeric", month: "2-digit", day: "2-digit" })
        .split("/").reverse().join("");
      const board = await getJSON(`${ESPN}/site/v2/sports/soccer/${today.slug}/scoreboard?dates=${day}`);
      const live = board.events.find(e => e.id === today.id);
      if (live) {
        const s = simplify(live);
        Object.assign(today, {
          us: s.us, them: s.them, state: s.state,
          completed: s.completed, status: s.status, detail: s.detail
        });
      }
    } catch (e) { console.warn("scoreboard: " + e); }
  }

  const groups = table.children || [table];
  const row = groups[0].standings.entries.find(e => e.team.id === TEAM);
  const stat = n => ((row ? row.stats : []).find(s => s.name === n) || {}).displayValue;
  const logo = (((row || {}).team || {}).logos || [])[0];
  return {
    updated: new Date().toISOString(), all,
    position: stat("rank"), points: stat("points"), badge: logo ? logo.href : null
  };
}

// ---------- Choosing what to show ----------
const OFF = /POSTPONED|CANCELED|CANCELLED|ABANDONED/;

function pickMatches(data) {
  const now = new Date();
  const isToday = m => ukDay(new Date(m.date)) === ukDay(now);
  const played = data.all.filter(m => m.completed && !OFF.test(m.status));
  const next = data.all.find(m => isToday(m) && !OFF.test(m.status))
    || data.all.find(m => !m.completed && !OFF.test(m.status)
        && new Date(m.date) > new Date(now - 4 * 3600e3));
  const last = played.filter(m => !next || m.id !== next.id).pop();
  return { next, last };
}

// First away match whose Season Ticket Holder ballot has not closed.
function pickBallot(tickets) {
  const now = new Date();
  return (((tickets || {}).matches) || []).find(m =>
    new Date(m.kickoff) > now && (!m.ballot || new Date(m.ballot.closes) > now));
}

function ordinal(n) {
  const v = Number(n), t = v % 100;
  if (!v) return "–";
  return v + (t > 10 && t < 14 ? "th" : ["th", "st", "nd", "rd"][v % 10] || "th");
}

// ---------- Widget size, from the screen ----------
function widgetHeight(family) {
  const h = Math.max(Device.screenSize().height, Device.screenSize().width);
  const [small, large] = h >= 926 ? [170, 382] : h >= 844 ? [158, 354]
    : h >= 812 ? [155, 345] : h >= 736 ? [157, 351] : [148, 321];
  return family === "large" ? large : small + large + (large - 2 * small);
}

// ---------- Drawing ----------
let k = 1; // text scale
const pt = n => Math.round(n * k * 2) / 2;

function text(parent, value, size, opts = {}) {
  const t = parent.addText(String(value));
  const s = pt(size);
  t.font = opts.bold ? Font.boldSystemFont(s) : opts.medium ? Font.mediumSystemFont(s) : Font.systemFont(s);
  t.textColor = opts.color || BLUE;
  t.lineLimit = opts.lines || 1;
  t.minimumScaleFactor = opts.shrink || 0.8;
  return t;
}

function row(parent, url) {
  const r = parent.addStack();
  r.layoutHorizontally();
  r.centerAlignContent();
  if (url) r.url = url;
  return r;
}

function pill(parent, label, size) {
  const p = parent.addStack();
  p.backgroundColor = YELLOW;
  p.cornerRadius = 4;
  p.setPadding(1, 5, 1, 5);
  text(p, label, size, { bold: true });
}

function section(w, title, updated, url) {
  const box = w.addStack();
  box.layoutVertically();
  if (url) box.url = url;
  const head = row(box);
  const bar = head.addStack();
  bar.size = new Size(4, pt(11));
  bar.backgroundColor = YELLOW;
  bar.cornerRadius = 1;
  head.addSpacer(5);
  text(head, title.toUpperCase(), 11, { bold: true });
  head.addSpacer();
  text(head, stamp(updated), 9, { color: SOFT });
  box.addSpacer(3);
  return box;
}

function drawBanner(w, badge, height) {
  const b = w.addStack();
  b.layoutHorizontally();
  b.centerAlignContent();
  b.backgroundColor = BLUE;
  b.cornerRadius = 10;
  b.setPadding(0, 8, 0, 10);
  b.size = new Size(0, height);
  if (badge) {
    const holder = b.addStack();
    holder.backgroundColor = WHITE;
    holder.cornerRadius = 7;
    holder.setPadding(2, 2, 2, 2);
    const img = holder.addImage(badge);
    img.imageSize = new Size(height - 14, height - 14);
    b.addSpacer(9);
  }
  const title = b.addText("LEEDS UNITED");
  title.font = Font.heavySystemFont(height > 40 ? 20 : 17);
  title.textColor = WHITE;
  title.lineLimit = 1;
  title.minimumScaleFactor = 0.7;
  b.addSpacer();
  const motto = b.addText("MOT");
  motto.font = Font.heavySystemFont(height > 40 ? 15 : 13);
  motto.textColor = YELLOW;
}

function daysAway(d) {
  const day = x => Date.parse(ukDay(x).split("/").reverse().join("-"));
  const n = Math.round((day(d) - day(new Date())) / 864e5);
  return n === 0 ? "Today" : n === 1 ? "Tomorrow" : `${n} days to go`;
}

function drawMatch(w, data) {
  if (!data) {
    text(section(w, "Next match", null), "Couldn't load scores. Will try again.", 11);
    return;
  }
  const { next, last } = pickMatches(data);
  const box = section(w, "Next match", data.updated, next && next.url);
  if (next) {
    const d = new Date(next.date);
    const top = row(box);
    text(top, next.opponent, 23, { bold: true, shrink: 0.6 });
    top.addSpacer(6);
    pill(top, next.home ? "HOME" : "AWAY", 10);
    top.addSpacer();
    if (next.state !== "pre" && next.us != null) {
      pill(top, next.home ? `${next.us}-${next.them}` : `${next.them}-${next.us}`, 19);
    } else if (next.state === "pre") {
      text(top, daysAway(d), 12, { bold: true });
    }
    const when = next.state === "in" ? `Live ${next.detail}`
      : next.completed ? "Full time"
      : `${ukDate(d)}, ${next.timeKnown ? ukTime(d) : "time TBC"}`;
    text(box, `${when} · ${next.competition}`, 13, { medium: true });
  } else {
    text(box, "No fixture listed", 13);
  }
  box.addSpacer(3);
  const foot = row(box);
  if (last) {
    const l = last.home ? `Leeds ${last.us}-${last.them} ${last.opponent}`
      : `${last.opponent} ${last.them}-${last.us} Leeds`;
    text(foot, `Last: ${l}`, 12);
  }
  foot.addSpacer();
  pill(foot, `${ordinal(data.position)} · ${data.points || "–"} pts`, 11.5);
}

function drawTickets(w, tickets) {
  const m = pickBallot(tickets);
  const box = section(w, "Away ticket ballot", tickets && tickets.updated,
    (m && m.url) || TICKET_LIST);
  if (!m) {
    text(box, tickets ? "Not announced" : "Waiting for first update", 12, { bold: true });
    return;
  }
  const line = row(box);
  text(line, `${m.opponent} (A)`, 13, { bold: true });
  line.addSpacer(6);
  text(line, shortDate(new Date(m.kickoff)), 12, { color: SOFT });
  line.addSpacer();
  if (!m.ballot) {
    text(line, "Not announced", 12, { medium: true });
    return;
  }
  const o = new Date(m.ballot.opens), c = new Date(m.ballot.closes);
  const sameDay = ukDay(o) === ukDay(c);
  const line2 = row(box);
  if (o <= new Date()) { pill(line2, "OPEN NOW", 10); line2.addSpacer(5); }
  text(line2, `${ukDate(o)}, ${ukTime(o)} to ${sameDay ? "" : ukDate(c) + " "}${ukTime(c)}`, 13, { bold: true });
}

const problemOf = p => [...new Set(p.reports.map(r => r.problem))].join(" / ");
// Rows used by one player: name line, plus one line per source.
const playerHeight = p => (16 + 12 * p.reports.length + 4) * k;

function drawInjuries(w, injuries, max) {
  const box = section(w, "Injuries and suspensions", injuries && injuries.updated);
  if (!injuries) { text(box, "Waiting for first update", 11); return; }
  if (!injuries.players.length) { text(box, "None reported", 11); return; }
  injuries.players.slice(0, max).forEach(p => {
    const item = box.addStack();
    item.layoutVertically();
    if (p.reports[0].url) item.url = p.reports[0].url;
    const top = row(item);
    text(top, p.name, 13, { bold: true });
    top.addSpacer(6);
    text(top, problemOf(p), 12);
    for (const r of p.reports) {
      const line = row(item);
      text(line, r.return || "No date given", 10.5, { bold: true });
      line.addSpacer();
      text(line, `${r.source}, ${r.date ? shortDate(new Date(r.date)) : "undated"}`, 9.5, { color: SOFT });
    }
    box.addSpacer(4);
  });
  const more = injuries.players.length - max;
  if (more > 0) text(box, `+${more} more`, 9.5);
}

function drawNews(w, news, count, twoLine) {
  const box = section(w, "News", news.updated);
  news.items.slice(0, count).forEach((n, i) => {
    const item = box.addStack();
    item.layoutVertically();
    item.url = n.url;
    text(item, n.title, 12.5, { medium: true, lines: i < twoLine ? 2 : 1 });
    text(item, `${n.source}, ${shortDate(new Date(n.date))}`, 9.5, { color: SOFT });
    box.addSpacer(3);
  });
}

function drawShop(w, shop) {
  const o = shop.offer;
  const box = section(w, "Club shop", shop.updated, (o && o.url) || SHOP);
  text(box, [o.price, o.text].filter(Boolean).join(" "), 12, { medium: true });
  text(box, `Code ${o.code || "not needed"} · ${o.ends ? "Ends " + shortDate(new Date(o.ends)) : "No end date shown"}`, 10);
}

// ---------- Fitting it all in: shop goes first, then headlines ----------
function plan(space, data) {
  const GAP = 8;
  const players = ((data || {}).injuries || {}).players || [];
  const headlines = (((data || {}).news || {}).items || []).slice(0, 3).length;
  const head = 17;
  const ballot = pickBallot((data || {}).tickets);
  const fixed = (82 + (ballot && ballot.ballot ? 52 : 35)) * k + 2 * GAP; // match, tickets
  const injuriesHeight = n => GAP + head * k
    + (n ? players.slice(0, n).reduce((s, p) => s + playerHeight(p), 0) : 14 * k)
    + (n < players.length ? 12 * k : 0);
  let shown = players.length;
  while (shown > 1 && fixed + injuriesHeight(shown) > space) shown--;
  let left = space - fixed - injuriesHeight(shown);
  const newsHeight = n => GAP + (head + 31 * n) * k;
  const shopHeight = GAP + (head + 28) * k;
  let news = headlines;
  const hasOffer = !!(((data || {}).shop || {}).offer);
  const shop = hasOffer && left >= newsHeight(news) + shopHeight;
  while (news > 0 && newsHeight(news) > left) news--;
  if (shop) left -= shopHeight;
  left -= news ? newsHeight(news) : 0;
  return { players: shown, news, shop, left, full: shown === players.length && news === headlines && shop === hasOffer };
}

async function build(family) {
  const [match, data] = await Promise.all([
    load("matches", fetchMatches),
    load("daily", () => getJSON(DATA_URL))
  ]);
  const badge = await loadBadge(match && match.badge);
  const w = new ListWidget();
  w.backgroundColor = WHITE;
  w.setPadding(10, 12, 10, 12);

  // Use the biggest text that still fits everything.
  const banner = family === "large" ? 32 : 44;
  const space = widgetHeight(family) - 20 - banner;
  let p;
  for (const scale of [1.15, 1.1, 1.05, 1, 0.95, 0.9]) {
    k = scale;
    p = plan(space, data);
    if (p.full) break;
  }

  drawBanner(w, badge, banner);
  w.addSpacer();
  drawMatch(w, match);
  w.addSpacer();
  drawTickets(w, data && data.tickets);
  w.addSpacer();
  drawInjuries(w, data && data.injuries, p.players);
  if (p.news) { w.addSpacer(); drawNews(w, data.news, p.news, Math.floor(p.left / (15 * k))); }
  if (p.shop) { w.addSpacer(); drawShop(w, data.shop); }

  // iOS treats this as a request, not a promise.
  const next = match && pickMatches(match).next;
  const mins = next ? (new Date(next.date) - new Date()) / 60e3 : 999;
  const liveSoon = next && !next.completed && mins < 15 && mins > -180;
  w.refreshAfterDate = new Date(Date.now() + (liveSoon ? 5 : 30) * 60e3);
  return w;
}

const family = config.runsInWidget ? config.widgetFamily : "large";
if (family === "small" || family === "medium") {
  const w = new ListWidget();
  w.backgroundColor = WHITE;
  text(w, "Please use the large or extra large size.", 13, { bold: true, lines: 4 });
  Script.setWidget(w);
} else {
  const w = await build(family);
  if (config.runsInWidget) Script.setWidget(w);
  else await w.presentLarge();
}
Script.complete();
