// ---------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------
import { num } from "./core.js";

// A Yahoo Finance sensor: its registry platform, else its quote attributes (YAML sensors may have no registry entry).
export const isYahoo = (hass, id) => {
  if (!id.startsWith("sensor.")) return false;
  if (hass.entities?.[id]?.platform === "yahoofinance") return true;
  const a = hass.states[id]?.attributes;
  return !!a && typeof a.symbol === "string" && ("regularMarketPrice" in a || "regularMarketChange" in a);
};

// The Yahoo Finance sensors of Home Assistant, by entity id.
export const yahooEntities = (hass) =>
  Object.keys(hass.states || {})
    .filter((id) => isYahoo(hass, id))
    .sort();

// The price sensors carrying a Home Assistant label (its id or its name, case ignored), e.g. MQTT sensors published
// by a script: one per device (else per symbol), the "price" one when a device exposes several sensors that share
// the same quote attributes (price, balance, quantity...).
export const labelledEntities = (hass, label) => {
  const wanted = String(label ?? "").trim().toLowerCase();
  if (!wanted) return [];
  const ids = new Set([wanted]);
  for (const [id, l] of Object.entries(hass.labels || {})) {
    if (id.toLowerCase() === wanted || String(l?.name ?? "").toLowerCase() === wanted) ids.add(id.toLowerCase());
  }
  const hasLabel = (labels) => Array.isArray(labels) && labels.some((l) => ids.has(String(l).toLowerCase()));
  const groups = new Map();
  for (const id of Object.keys(hass.states || {}).sort()) {
    if (!id.startsWith("sensor.")) continue;
    const reg = hass.entities?.[id];
    if (!reg || reg.hidden) continue;
    if (!hasLabel(reg.labels) && !hasLabel(hass.devices?.[reg.device_id]?.labels)) continue;
    const key = reg.device_id || hass.states[id].attributes?.symbol || id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(id);
  }
  const isPrice = (id) => /_price$/.test(id) && !/_(break_even|purchase|target)_price$/.test(id);
  return [...groups.values()].map((g) => g.find(isPrice) || g[0]).sort();
};

// Removes the words of `replace` from an automatic name. An item is a string (removed) or { from, to }.
// Case is respected, the result is trimmed and its spaces collapsed.
export const cleanName = (name, replace) => {
  let out = String(name ?? "");
  for (const r of Array.isArray(replace) ? replace : replace ? [replace] : []) {
    const from = typeof r === "string" ? r : r?.from;
    if (!from) continue;
    out = out.split(from).join(typeof r === "string" ? "" : String(r.to ?? ""));
  }
  return out.replace(/\s+/g, " ").trim() || String(name ?? "");
};

// `mode: balances`: each sensor is an amount of money (a cashback, an account), not the price of something held. It
// counts once in the total, and its change is an amount, over the period of the sparklines.
export const isBalances = (config) => config?.mode === "balances";

// The configured quotes: `entities` (entity ids, or objects with entity, name, quantity, purchase_price),
// else the sensors of `label`, else every Yahoo Finance sensor. Duplicates are kept once.
// `name_replace` is handed to each quote for its automatic name.
export const quoteConfigs = (hass, config) => {
  const own = Array.isArray(config.entities) && config.entities.length;
  const fromLabel = !own && !!config.label;
  const list = own ? config.entities : fromLabel ? labelledEntities(hass, config.label) : yahooEntities(hass);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const c = typeof item === "string" ? { entity: item } : item && typeof item === "object" ? { ...item } : null;
    if (!c?.entity || seen.has(c.entity)) continue;
    seen.add(c.entity);
    if (config.name_replace) c.name_replace = config.name_replace;
    if (fromLabel) c.from_label = true;
    if (config.market_states) c.market_states = config.market_states;
    if (isBalances(config)) c.balance = true;
    out.push(c);
  }
  return out;
};

export const MARKET_STATES = { REGULAR: "open", OPEN: "open", PRE: "pre", PREPRE: "pre", POST: "post", POSTPOST: "post", CLOSED: "closed" };

// Words of a quote's `exchange` attribute that point to an exchange of `market_states`, besides the key itself.
const EXCHANGE_WORDS = {
  paris: ["euronext"],
  frankfurt: ["xetra", "deutsche"],
  francfort: ["frankfurt", "xetra", "deutsche"],
  london: ["lse"],
  londres: ["london", "lse"],
  new_york: ["nyse", "nasdaq"],
};

// The `market_states` sensor of a quote: the one whose key (paris, new_york...) or alias is in its `exchange`.
export const marketSensorOf = (map, a) => {
  const exchange = String(a?.exchange ?? "").toLowerCase();
  if (!map || typeof map !== "object" || !exchange) return null;
  for (const [key, id] of Object.entries(map)) {
    const k = String(key).toLowerCase().trim().replace(/[\s-]+/g, "_");
    const words = [k.replace(/_/g, " "), ...(EXCHANGE_WORDS[k] || [])];
    if (typeof id === "string" && words.some((w) => exchange.includes(w))) return id;
  }
  return null;
};

// The sensors of `market_states`, to follow their states.
export const marketEntities = (config) =>
  config.market_states && typeof config.market_states === "object" ? Object.values(config.market_states).filter((id) => typeof id === "string") : [];

// The day (YYYY-MM-DD) of a date in Home Assistant's time zone.
export const dayOf = (hass, date = new Date()) => {
  const opts = { year: "numeric", month: "2-digit", day: "2-digit" };
  const zone = hass?.config?.time_zone;
  return new Intl.DateTimeFormat("en-CA", zone ? { ...opts, timeZone: zone } : opts).format(date);
};

// The day (YYYY-MM-DD) of the session a `regular_market_time` belongs to, null without one. A time without an offset
// ("2026-12-22 17:35:06") is in Home Assistant's time zone.
export const sessionOf = (hass, time) => {
  const text = String(time ?? "").trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ][\d:.]+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) return null;
  if (!m[2]) return m[1];
  const date = new Date(text.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : dayOf(hass, date);
};

// When the quotes were last updated ("Dec 24, 1:45 PM"): the sensor of `last_update` (the time it holds, else the time
// it was itself updated), else the latest update of their own sensors. A time without an offset is in Home Assistant's
// time zone. Empty when unknown.
export const lastUpdate = (hass, config, quotes, locale) => {
  const own = quotes.map((q) => hass.states[q.id]?.last_updated).filter(Boolean).map((v) => new Date(v).getTime()).filter((v) => !Number.isNaN(v));
  const ref = config.last_update ? hass.states[config.last_update] : null;
  const held = String(ref?.state ?? "").trim();
  const isTime = /^\d{4}-\d{2}-\d{2}[T ]\d/.test(held);
  const known = held && held !== "unknown" && held !== "unavailable";
  const text = config.last_update ? (isTime ? held.replace(" ", "T") : known ? String(ref.last_updated ?? "") : "") : own.length ? new Date(Math.max(...own)).toISOString() : "";
  const local = /^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(text);
  if (!local && !/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/.test(text)) return "";
  const date = new Date(local ? `${text}Z` : text);
  if (Number.isNaN(date.getTime())) return "";
  const zone = local ? "UTC" : hass.config?.time_zone;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", ...(zone ? { timeZone: zone } : {}) }).format(date);
};

// The day's figures are those of the latest session among the quotes: the quotes last traded on an earlier day (their
// market has not opened since: not yet, or a holiday) are marked `stale`, shown in grey and left out. Returns that
// session, or null when a quote gives a change without a date (it is then today's).
export const markSessions = (quotes) => {
  const latest = quotes.reduce((d, q) => (q.session && (!d || q.session > d) ? q.session : d), null);
  for (const q of quotes) q.stale = !!q.session && q.session < latest;
  return quotes.some((q) => !q.session && !q.periodic && (q.change ?? null) !== null) ? null : latest;
};

// The exchanges of `market_states` the quotes are listed on, in the order given: { name, id, state }. The name is the
// key as written, a plain key ("new_york") being put in capitals ("New York").
export const exchangesOf = (hass, config, quotes) => {
  if (!marketEntities(config).length) return [];
  const used = new Set(quotes.map((q) => q.marketEntity).filter(Boolean));
  return Object.entries(config.market_states)
    .filter(([, id]) => used.has(id))
    .map(([key, id]) => ({
      name: /^[a-z_]+$/.test(key) ? key.split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") : key,
      id,
      state: MARKET_STATES[String(hass.states[id]?.state ?? "").toUpperCase()] || null,
    }));
};

// The `status` sensors of the `entities` (binary sensors of class "problem", on when the last retrieval failed):
// { id, name, state, last }. The state is "failed", "late" (sensor missing or unavailable, or no success since a day,
// after its `last_successful_request_date`) or "ok"; `last` is the date of that success, null when not known.
export const statusesOf = (hass, config) =>
  quoteConfigs(hass, config)
    .filter((c) => c.status)
    .map((c) => {
      const s = hass.states[c.status];
      const time = Date.parse(s?.attributes?.last_successful_request_date ?? "");
      const last = Number.isNaN(time) ? null : new Date(time);
      const state = s?.state === "on" ? "failed" : s?.state !== "off" || (last && Date.now() - last > 864e5) ? "late" : "ok";
      return { id: c.status, name: c.name || quoteOf(hass, c).name, state, last };
    });

// Everything a row shows, from a sensor and its configuration. `hist` (optional): its points over the period,
// used for the change of a sensor that gives none (anything but Yahoo Finance).
// `ago` (with `change_period`): its price 24 or 48 hours ago, null when not known, which every change is then against.
export const quoteOf = (hass, c, hist, ago) => {
  const s = hass.states[c.entity];
  if (!s) return { id: c.entity, missing: true, name: c.name || c.entity };
  const a = s.attributes || {};
  const yahoo = isYahoo(hass, c.entity);
  const price = num(s.state) ?? num(a.regularMarketPrice);
  const unit = a.unit_of_measurement || a.currency || a.currencySymbol || "";
  let change = c.balance ? null : num(a.regularMarketChange ?? a.change);
  let pct = c.balance ? null : num(a.regularMarketChangePercent ?? a.change_percent ?? a.changePercent ?? a.regular_market_change_percent);
  const prev = c.balance ? null : num(a.regularMarketPreviousClose ?? a.previous_close);
  // Previous close known: the change follows the live price (the state may be newer than the change attributes).
  if (prev && price !== null && change === null) change = price - prev;
  if (change !== null && pct === null && price !== null && price - change) pct = (100 * change) / (price - change);
  // A labelled sensor (a script's own attributes): the change follows the live price and the previous close, and the
  // position comes from its quantity and initial investment, unless the configuration gives them.
  if (c.from_label && prev && price !== null) {
    change = price - prev;
    pct = (100 * change) / prev;
  }
  // No change of the day: the change over the sparkline's period, from its first point.
  let periodic = false;
  if (ago !== undefined) {
    change = ago !== null && price !== null ? price - ago : null;
    pct = change !== null && ago ? (100 * change) / ago : null;
  } else if (change === null && price !== null && hist?.length) {
    const first = hist[0].v;
    change = price - first;
    pct = first ? (100 * change) / first : null;
    periodic = true;
  }
  // A balance moves by whole cents: less is the rounding of the recorder's means.
  if (c.balance && change !== null) {
    change = Math.round(change * 100) / 100 || 0;
    if (!change) pct = 0;
  }
  // Not Yahoo Finance: the state of the exchange the quote is listed on, from a sensor of `market_states`.
  const marketEntity = yahoo ? null : marketSensorOf(c.market_states, a);
  const marketState = yahoo ? a.marketState : hass.states[marketEntity]?.state;
  const symbol = a.symbol || (yahoo ? c.entity.replace(/^sensor\.yahoofinance_/, "").toUpperCase() : "");
  const name = c.name || cleanName(a.shortName || a.longName || a.friendly_name, c.name_replace) || symbol || c.entity;
  const heldQty = c.from_label ? num(a.quantity) : null;
  const qty = c.balance ? 1 : (num(c.quantity) ?? heldQty);
  const invested = c.from_label && heldQty ? num(a.initial_investment) : null;
  const cost = c.balance ? null : (num(c.purchase_price) ?? (invested !== null ? invested / heldQty : null));
  return {
    id: c.entity,
    yahoo,
    symbol,
    name,
    price,
    unit,
    change,
    pct,
    periodic,
    balance: !!c.balance,
    // The day of the session the change is of, when the sensor gives it (see markSessions).
    session: yahoo || periodic || ago !== undefined ? null : sessionOf(hass, a.regular_market_time),
    market: MARKET_STATES[String(marketState || "").toUpperCase()] || null,
    marketEntity,
    available: price !== null,
    qty,
    cost,
    value: qty !== null && price !== null ? qty * price : null,
    // The gain of the position against its purchase price, in value and in percent.
    gain: qty !== null && cost !== null && price !== null ? qty * (price - cost) : null,
    gainPct: qty !== null && cost && price !== null ? (100 * (price - cost)) / cost : null,
  };
};
