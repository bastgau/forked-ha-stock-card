import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./load.mjs";
import { source } from "./source.mjs";

const { StockCard, ICONS, StockMiniCard, quoteOf, quoteConfigs, totals, sortQuotes, marketOf, fmtMoney, fmtPct, spark, downsample, isYahoo, sameSig, trend, rateOf, dayOf, sessionOf } = load(
  "stock-card.js",
  ["StockCard", "ICONS", "StockMiniCard", "quoteOf", "quoteConfigs", "totals", "sortQuotes", "marketOf", "fmtMoney", "fmtPct", "spark", "downsample", "isYahoo", "sameSig", "trend", "rateOf", "dayOf", "sessionOf"],
);

const plain = (v) => JSON.parse(JSON.stringify(v));
const yahoo = (id, price, change, extra = {}) => ({
  entity_id: id,
  state: String(price),
  attributes: { symbol: id.split("_").pop().toUpperCase(), regularMarketPrice: price, regularMarketChange: change, regularMarketChangePercent: (100 * change) / (price - change), unit_of_measurement: "USD", ...extra },
});
const hassOf = (states, entities = {}) => ({ states, entities, language: "en" });
const base = () => ({
  "sensor.yahoofinance_aapl": yahoo("sensor.yahoofinance_aapl", 200, 2, { shortName: "Apple", marketState: "PRE" }),
  "sensor.yahoofinance_msft": yahoo("sensor.yahoofinance_msft", 400, -4, { marketState: "REGULAR" }),
  "sensor.btc": { entity_id: "sensor.btc", state: "50000", attributes: { unit_of_measurement: "EUR", friendly_name: "Bitcoin" } },
  "sensor.temperature": { entity_id: "sensor.temperature", state: "21", attributes: { unit_of_measurement: "°C" } },
});

test("Yahoo Finance sensors are recognised by registry platform or quote attributes", () => {
  const states = base();
  const hass = hassOf(states, { "sensor.other": { platform: "yahoofinance" } });
  states["sensor.other"] = { entity_id: "sensor.other", state: "1", attributes: {} };
  assert.equal(isYahoo(hass, "sensor.yahoofinance_aapl"), true);
  assert.equal(isYahoo(hass, "sensor.other"), true, "registry platform");
  assert.equal(isYahoo(hass, "sensor.btc"), false);
  assert.equal(isYahoo(hass, "sensor.temperature"), false);
});

test("without entities, every Yahoo Finance sensor is listed; with entities, only those, once", () => {
  const hass = hassOf(base());
  assert.deepEqual(plain(quoteConfigs(hass, {}).map((c) => c.entity)), ["sensor.yahoofinance_aapl", "sensor.yahoofinance_msft"]);
  assert.deepEqual(
    plain(quoteConfigs(hass, { entities: ["sensor.btc", { entity: "sensor.yahoofinance_aapl", quantity: 2 }, "sensor.btc", null] }).map((c) => c.entity)),
    ["sensor.btc", "sensor.yahoofinance_aapl"],
  );
});

test("a Yahoo Finance quote: price, day change, symbol, name and market state", () => {
  const q = quoteOf(hassOf(base()), { entity: "sensor.yahoofinance_aapl", quantity: 3, purchase_price: 150 });
  assert.equal(q.price, 200);
  assert.equal(q.change, 2);
  assert.ok(Math.abs(q.pct - 1.0101) < 1e-3);
  assert.equal(q.symbol, "AAPL");
  assert.equal(q.name, "Apple");
  assert.equal(q.market, "pre");
  assert.equal(q.value, 600);
  assert.equal(q.periodic, false);
});

test("a generic sensor takes its change from the first point of its history", () => {
  const q = quoteOf(hassOf(base()), { entity: "sensor.btc" }, [{ t: 0, v: 40000 }, { t: 1, v: 45000 }]);
  assert.equal(q.change, 10000);
  assert.equal(q.pct, 25);
  assert.equal(q.periodic, true);
  assert.equal(q.name, "Bitcoin");
  const none = quoteOf(hassOf(base()), { entity: "sensor.btc" });
  assert.equal(none.change, null, "no history, no change");
});

test("missing and unavailable sensors", () => {
  const states = base();
  states["sensor.btc"].state = "unavailable";
  const hass = hassOf(states);
  assert.equal(quoteOf(hass, { entity: "sensor.nope" }).missing, true);
  const q = quoteOf(hass, { entity: "sensor.btc", quantity: 1 });
  assert.equal(q.available, false);
  assert.equal(q.value, null);
});

test("portfolio totals, per currency, with day change and gain", () => {
  const hass = hassOf(base());
  const quotes = [
    quoteOf(hass, { entity: "sensor.yahoofinance_aapl", quantity: 10, purchase_price: 150 }),
    quoteOf(hass, { entity: "sensor.yahoofinance_msft", quantity: 1 }),
    quoteOf(hass, { entity: "sensor.btc", quantity: 0.5, purchase_price: 40000 }, [{ t: 0, v: 49000 }]),
  ];
  const [usd, eur] = totals(quotes);
  assert.equal(usd.unit, "USD");
  assert.equal(usd.value, 2400);
  assert.equal(usd.change, 16);
  assert.equal(usd.gain, 500, "gain only over the positions with a purchase price");
  assert.equal(eur.value, 25000);
  assert.equal(eur.change, null, "a change over the period is not the day's change");
  assert.equal(eur.gain, 5000);
  assert.equal(eur.gainPct, 25);
});

test("sorting: name, change, value; unavailable quotes last", () => {
  const qs = [
    { symbol: "B", pct: 1, value: 10, available: true },
    { symbol: "A", pct: -2, value: null, available: true },
    { symbol: "Z", pct: 5, value: 50, available: false },
    { symbol: "C", pct: 3, value: 30, available: true },
  ];
  assert.deepEqual(plain(sortQuotes(qs, "name").map((q) => q.symbol)), ["A", "B", "C", "Z"]);
  assert.deepEqual(plain(sortQuotes(qs, "change").map((q) => q.symbol)), ["C", "B", "A", "Z"]);
  assert.deepEqual(plain(sortQuotes(qs, "value").map((q) => q.symbol)), ["C", "B", "A", "Z"]);
  assert.deepEqual(plain(sortQuotes(qs, "none").map((q) => q.symbol)), ["B", "A", "C", "Z"]);
});

test("market status: the most active one", () => {
  assert.deepEqual(plain(marketOf([{ market: "closed", id: "a" }, { market: "pre", id: "b" }, { market: "open", id: "c" }])), { state: "open", id: "c" });
  assert.equal(marketOf([{ market: null }]), null);
});

test("money and percent formats follow the locale; non-ISO units are written as given", () => {
  assert.equal(fmtMoney(1234.5, "USD", "en"), "$1,234.50");
  assert.equal(fmtMoney(1234.5, "EUR", "fr").replace(/\s/g, " "), "1 234,50 €");
  assert.equal(fmtMoney(0.1234, "USD", "en"), "$0.1234", "4 decimals under 1");
  assert.equal(fmtMoney(512.3, "GBp", "en"), "512.30 GBp");
  assert.equal(fmtMoney(2, "USD", "en", { sign: true }), "+$2.00");
  assert.equal(fmtMoney(10, "USD", "en", { decimals: 0 }), "$10");
  assert.equal(fmtMoney(null, "USD", "en"), "—");
  assert.equal(fmtPct(1.234, "en"), "+1.23%");
  assert.equal(fmtPct(-0.5, "fr").replace(/\s/g, " "), "-0,50 %");
});

test("sparkline: coloured by its own trend, broken over gaps, nothing under two points", () => {
  assert.equal(spark([{ t: 0, v: 1 }], 10, 10, 1), "");
  const up = spark([{ t: 0, v: 1 }, { t: 5, v: 2 }], 10, 10, 1);
  assert.match(up, /class="spark up"/);
  const down = spark([{ t: 0, v: 2 }, { t: 1, v: 1 }, { t: 9, v: 0.5 }], 10, 10, 1);
  assert.match(down, /class="spark down"/);
  assert.equal((down.match(/M/g) || []).length, 4, "two segments, in the line and the area");
  assert.equal(downsample(Array.from({ length: 1000 }, (_, i) => ({ t: i, v: i }))).length, 241);
  assert.equal(trend(0), "flat");
});

const make = (Cls, states, config = {}) => {
  const el = new Cls();
  el._config = config;
  el._hass = hassOf(states);
  return el;
};

test("the full card lists the quotes with the portfolio total and the market chip", () => {
  const el = make(StockCard, base(), { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 2 }, "sensor.yahoofinance_msft"] });
  const html = el._render();
  assert.match(html, /class="total"/);
  assert.match(html, /\$400\.00/, "position value 2 × 200");
  assert.match(html, /Market open/);
  assert.match(html, /data-entity="sensor\.yahoofinance_msft"/);
  assert.match(html, /\+\$2\.00 \(\+1\.01%\)/);
});

test("change_display, show_total and show_market_state", () => {
  const el = make(StockCard, base(), { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 2 }], change_display: "percent", show_total: false, show_market_state: false });
  const html = el._render();
  assert.doesNotMatch(html, /class="total"/);
  assert.doesNotMatch(html, /Market/);
  assert.match(html, />\+1\.01%</);
});

test("no quote: an explanation instead of an empty card", () => {
  const el = make(StockCard, { "sensor.temperature": base()["sensor.temperature"] });
  assert.match(el._render(), /No quote found/);
});

test("attributes are escaped", () => {
  const states = base();
  states["sensor.yahoofinance_aapl"].attributes.shortName = `<img src=x onerror="alert(1)">`;
  const html = make(StockCard, states)._render();
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img src=x"));
});

test("only http(s) URLs open from the icon", () => {
  assert.match(make(StockCard, base(), { url: "javascript:alert(1)" })._render(), /href="https:\/\/finance\.yahoo\.com"/);
  assert.match(make(StockCard, base(), { url: "https://example.org" })._render(), /href="https:\/\/example\.org"/);
});

test("a moved price gets a new tick class each time", () => {
  const states = base();
  const el = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"] });
  assert.doesNotMatch(el._render(), /price tick-/);
  el._hass = hassOf({ ...states, "sensor.yahoofinance_aapl": yahoo("sensor.yahoofinance_aapl", 201, 3) });
  assert.match(el._render(), /price tick-up-0/);
  el._hass = hassOf({ ...states, "sensor.yahoofinance_aapl": yahoo("sensor.yahoofinance_aapl", 202, 4) });
  assert.match(el._render(), /price tick-up-1/);
  el._hass = hassOf({ ...states, "sensor.yahoofinance_aapl": yahoo("sensor.yahoofinance_aapl", 199, 1) });
  assert.match(el._render(), /price tick-down-0/);
});

test("the mini card keeps max_items rows, says how many are left and has a detail button", () => {
  const el = make(StockMiniCard, base(), { entities: ["sensor.yahoofinance_aapl", "sensor.yahoofinance_msft", "sensor.btc"], max_items: 2 });
  const html = el._render();
  assert.equal((html.match(/class="metric/g) || []).length, 2);
  assert.match(html, /\+1 more/);
  assert.match(html, /class="zoom"/);
  el._zoomed = true;
  assert.match(el._render(), /class="list/, "zoomed in: the full card");
  assert.doesNotMatch(make(StockMiniCard, base(), { zoom: false })._render(), /class="zoom"/);
});

test("the signature follows the quotes' states only", () => {
  const states = base();
  const el = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"] });
  const a = el._signature();
  el._hass = hassOf({ ...states, "sensor.temperature": { ...states["sensor.temperature"], state: "22" } });
  el._hass.entities = a[0];
  assert.ok(sameSig(a, el._signature()));
});

test("history: statistics first, state history for the sensors without statistics", async () => {
  const states = base();
  const calls = [];
  const el = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl", "sensor.btc"] });
  el._update = () => {};
  el._hass.callWS = async (msg) => {
    calls.push(msg);
    if (msg.type === "recorder/statistics_during_period") return { "sensor.yahoofinance_aapl": [{ start: 1000, mean: 190 }, { start: 2000, mean: 195 }] };
    return { "sensor.btc": [{ s: "48000", lu: 1 }, { s: "49000", lu: 2 }, { s: "unavailable", lu: 3 }] };
  };
  el._history(["sensor.yahoofinance_aapl", "sensor.btc"]);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls[0].period, "5minute");
  assert.deepEqual(plain(calls[1].entity_ids), ["sensor.btc"]);
  const h = el._history(["sensor.yahoofinance_aapl", "sensor.btc"]);
  assert.equal(h["sensor.btc"].length, 3, "two valid states and the live price");
  assert.equal(h["sensor.btc"][0].t, 1000, "seconds are read as seconds");
  assert.equal(h["sensor.yahoofinance_aapl"].at(-1).v, 200, "ends on the live price");
});

test("the mini card folds back on a tap elsewhere, not on a press in the card, and when it leaves the page", () => {
  const el = make(StockMiniCard, base(), { entities: ["sensor.yahoofinance_aapl"] });
  el._update = () => {}; // no rendering here, only the state
  el._zoomed = true;
  el._unzoom.tap({ composedPath: () => [el] });
  assert.equal(el._zoomed, true, "a slider pressed in the card and released outside does not fold it");
  el._unzoom.tap({ composedPath: () => [{ localName: "ha-more-info-dialog" }] });
  assert.equal(el._zoomed, true, "a tap in a dialog opened from the card keeps it");
  el._unzoom.tap({ composedPath: () => [] });
  assert.equal(el._zoomed, false);
  el._zoomed = true;
  el.disconnectedCallback();
  assert.equal(el._zoomed, false, "back compact once off the page");
});

// Yahoo Finance currency pair: EURUSD=X is the price of 1 EUR in USD.
const fx = (symbol, price) => ({
  entity_id: `sensor.yahoofinance_${symbol.toLowerCase().replace("=", "_")}`,
  state: String(price),
  attributes: { symbol, regularMarketPrice: price, unit_of_measurement: symbol.slice(3, 6) },
});
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ""} ${a} != ${b}`);

test("exchange rates: option (currency or pair, number or sensor), then the Yahoo Finance pairs, both directions", () => {
  const states = { ...base(), "sensor.yahoofinance_eurusd_x": fx("EURUSD=X", 1.25), "sensor.usd_eur": { state: "0.8", attributes: {} } };
  const hass = hassOf(states);
  near(rateOf(hass, { currency: "EUR" }, "USD", "EUR").factor, 0.8, "found from EURUSD=X, inverted");
  assert.equal(rateOf(hass, { currency: "EUR" }, "USD", "EUR").entity, "sensor.yahoofinance_eurusd_x");
  near(rateOf(hass, { currency: "USD" }, "EUR", "USD").factor, 1.25, "EURUSD=X, as it is");
  near(rateOf(hass, { exchange_rates: { USD: 0.9 } }, "USD", "EUR").factor, 0.9, "a currency key: 1 USD = 0.9 EUR");
  near(rateOf(hass, { exchange_rates: { EURUSD: 1.1 } }, "USD", "EUR").factor, 1 / 1.1, "a pair key: 1 EUR = 1.1 USD");
  near(rateOf(hass, { exchange_rates: { USD: "sensor.usd_eur" } }, "USD", "EUR").factor, 0.8, "a sensor without a pair");
  near(rateOf(hass, { exchange_rates: { USD: "sensor.yahoofinance_eurusd_x" } }, "USD", "EUR").factor, 0.8, "a Yahoo pair sensor decides the direction");
  assert.equal(rateOf(hass, {}, "JPY", "EUR"), null, "no rate");
  assert.equal(rateOf(hassOf({ ...base(), "sensor.bad": { state: "unavailable", attributes: {} } }), { exchange_rates: { JPY: "sensor.bad", CHF: 0 } }, "JPY", "EUR"), null);
  assert.equal(rateOf(hass, { exchange_rates: { CHF: 0 } }, "CHF", "EUR"), null, "a rate must be positive");
});

test("currency: one total in that currency, day change and gain converted; a currency with no rate keeps its own", () => {
  const states = { ...base(), "sensor.yahoofinance_eurusd_x": fx("EURUSD=X", 1.25), "sensor.jp": { state: "1000", attributes: { unit_of_measurement: "JPY" } } };
  const hass = hassOf(states);
  const quotes = [
    quoteOf(hass, { entity: "sensor.yahoofinance_aapl", quantity: 10, purchase_price: 150 }),
    quoteOf(hass, { entity: "sensor.btc", quantity: 0.5, purchase_price: 40000 }, [{ t: 0, v: 49000 }]),
    quoteOf(hass, { entity: "sensor.jp", quantity: 2 }),
  ];
  const [eur, jpy] = totals(quotes, { hass, config: { currency: "eur" } });
  assert.equal(eur.unit, "EUR");
  near(eur.value, 2000 * 0.8 + 25000);
  near(eur.change, 20 * 0.8, "only the Yahoo quote knows its day change");
  near(eur.gain, 500 * 0.8 + 5000);
  near(eur.pct, (100 * 16) / (1600 + 25000 - 16));
  assert.equal(eur.noRate, false);
  assert.deepEqual(plain(eur.rates), [{ from: "USD", factor: 0.8, entity: "sensor.yahoofinance_eurusd_x" }]);
  assert.equal(jpy.unit, "JPY");
  assert.equal(jpy.value, 2000);
  assert.equal(jpy.noRate, true);
  assert.equal(totals(quotes).length, 3, "no currency: one total per currency, as before");
});

test("currency: London pence are converted through pounds", () => {
  const states = { "sensor.lse": { state: "500", attributes: { unit_of_measurement: "GBp" } } };
  const hass = hassOf(states);
  const [eur] = totals([quoteOf(hass, { entity: "sensor.lse", quantity: 100 })], { hass, config: { currency: "EUR", exchange_rates: { GBP: 1.2 } } });
  assert.equal(eur.unit, "EUR");
  near(eur.value, 600, "100 × 500 GBp = 500 GBP = 600 EUR");
});

test("the cards show the converted total with its rate, or say a currency has no rate", () => {
  const states = { ...base(), "sensor.yahoofinance_eurusd_x": fx("EURUSD=X", 1.25) };
  const entities = [{ entity: "sensor.yahoofinance_aapl", quantity: 10 }, { entity: "sensor.btc", quantity: 1 }];
  const html = make(StockCard, states, { entities, currency: "EUR" })._render();
  assert.equal((html.match(/class="total/g) || []).length, 1, "one total");
  assert.match(html, /€51,600\.00/);
  assert.match(html, /1 USD = €0\.8000/);
  assert.match(html, /data-entity="sensor\.yahoofinance_eurusd_x"/, "the rate opens its sensor");
  const none = make(StockCard, base(), { entities, currency: "EUR" })._render();
  assert.match(none, /class="total norate"/);
  assert.match(none, /no rate to EUR/);
  assert.match(none, /\$2,000\.00/, "the dollars stay in dollars");
  const mini = make(StockMiniCard, base(), { entities, currency: "EUR" })._render();
  assert.match(mini, /Portfolio · no rate to EUR/);
  assert.match(make(StockMiniCard, states, { entities, currency: "EUR" })._render(), /€51,600\.00/);
});

test("the signature follows the exchange rates of a converted total", () => {
  const states = { ...base(), "sensor.yahoofinance_eurusd_x": fx("EURUSD=X", 1.25), "sensor.rate": { state: "0.9", attributes: {} } };
  const el = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"], currency: "EUR", exchange_rates: { CHF: "sensor.rate" } });
  const sig = el._signature();
  assert.ok(sig.includes(states["sensor.rate"]));
  assert.ok(sig.includes(states["sensor.yahoofinance_eurusd_x"]));
  assert.ok(!make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"] })._signature().includes(states["sensor.yahoofinance_eurusd_x"]));
});

test("exchange_rates must be a mapping", () => {
  const el = new StockCard();
  assert.throws(() => el.setConfig({ exchange_rates: [1] }), /exchange_rates/);
});

test("illustrated header: status colours the icon and the strip, night follows the dark theme alone, illustration: false is classic", () => {
  const states = base();
  const up = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"] })._render();
  assert.match(up, /class="banner st-up st-dir-up"/);
  assert.match(up, /class="logo up"/);
  assert.match(up, /st-ground g-tickup/);
  assert.match(up, /class="st-tape"/);
  const down = make(StockCard, states, { entities: ["sensor.yahoofinance_msft"] })._render();
  assert.match(down, /class="logo down"/);
  assert.match(down, /g-tickdown/);
  const closedStates = { ...states, "sensor.yahoofinance_aapl": yahoo("sensor.yahoofinance_aapl", 200, 2, { marketState: "CLOSED" }) };
  const closed = make(StockCard, closedStates, { entities: ["sensor.yahoofinance_aapl"] })._render();
  assert.match(closed, /class="logo closed"/);
  assert.match(closed, /g-tick"/, "a grey strip");
  assert.match(closed, /class="banner st-closed /, "the picture stands still, in greys");
  for (const c of ["line.st-cu", "rect.st-cu", "line.st-cd", "rect.st-cd", ".st-trend"]) assert.ok(closed.lastIndexOf(`.st-closed ${c} {`) > closed.indexOf(".st-dir-down .st-trend {"), c);
  assert.match(closed, /class="chip closed /);
  assert.doesNotMatch(closed, /MARKET CLOSED/, "no market status in the picture");
  assert.match(closed, /<span class="chip-label">Market closed</);
  const night = make(StockCard, { ...states, "sun.sun": { state: "below_horizon", attributes: {} } }, { entities: ["sensor.yahoofinance_aapl"] });
  // A light theme keeps the day picture after sunset; the dark theme shows the night one.
  assert.doesNotMatch(night._render(), / night"/);
  night._hass = { ...night._hass, themes: { darkMode: true } };
  assert.match(night._render(), /st-dir-up night"/);
  night._config = { ...night._config, illustration_theme: "day" };
  assert.doesNotMatch(night._render(), / night"/);
  const classic = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"], illustration: false })._render();
  assert.doesNotMatch(classic, /class="banner/);
  assert.match(classic, /class="header"/);
});

test("illustrated header: the dark theme shows the night picture even while the sun is up; forced day/night win", () => {
  const states = { ...base(), "sun.sun": { state: "above_horizon", attributes: {} } };
  for (const Cls of [StockCard, StockMiniCard]) {
    const card = (darkMode, extra = {}) => {
      const el = make(Cls, states, { entities: ["sensor.yahoofinance_aapl"], ...extra });
      el._hass = { ...el._hass, themes: { darkMode } };
      return el._render();
    };
    assert.match(card(true), / night"/);
    assert.doesNotMatch(card(false), / night"/);
    assert.doesNotMatch(card(true, { illustration_theme: "day" }), / night"/);
    assert.match(card(false, { illustration_theme: "night" }), / night"/);
  }
});

test("illustrated header: each card instance has its own SVG ids", () => {
  const a = make(StockCard, base(), {})._render();
  const b = make(StockMiniCard, base(), {})._render();
  const id = (h) => h.match(/id="(st-tape-\d+)"/)[1];
  assert.notEqual(id(a), id(b));
});

test("illustrated header: the status pill right after the title, in the icon's colour; the zoom button in the corner", async () => {
  const html = make(StockCard, base(), { entities: ["sensor.yahoofinance_aapl"] })._render();
  assert.match(html, /<div class="trow"><div class="name">Stocks<\/div><span class="chip up clickable"[^>]*title="Pre-market"/);
  assert.match(html, /<a class="logo up"/);
  // No market sensor shown: the pill gives the day's move.
  assert.match(make(StockCard, base(), { entities: ["sensor.yahoofinance_aapl"], show_market_state: false })._render(), /<span class="chip up" title="\+1\.01%"/);
  const src = source;
  // Its place (title row or under the subtitle) is measured (_fitPill), never by a fixed width; its dot at 200 px.
  assert.match(src, /\.titles\.pill-below \.trow \{ display: contents; \}/);
  assert.doesNotMatch(src, /st-titles/);
  assert.match(src, /@container st-card \(max-width: 200px\) \{\s*\.titles \.chip \{ padding: 4px; \}\s*\.titles \.chip \.chip-label \{[^}]*clip-path: inset\(50%\)/);
  const zoom = src.match(/\n {2}\.banner \.zoom \{([^}]*)\}/)[1];
  for (const d of [/position: absolute/, /top: 5px/, /right: 5px/, /width: 24px/, /height: 24px/]) assert.match(zoom, d);
});

test("header icon: the Yahoo Finance logo as a badge when a quote comes from Yahoo Finance, none otherwise", () => {
  for (const illustration of [true, false]) {
    const html = make(StockCard, base(), { entities: ["sensor.yahoofinance_aapl"], illustration })._render();
    assert.match(html, /<a class="logo up"[^>]*><svg[^>]*>.*?<\/svg><img class="brand" src="[^"]+" alt="Yahoo Finance"><\/a>/);
  }
  const other = { ...base(), "sensor.btc": { state: "50000", attributes: { unit_of_measurement: "USD" } } };
  assert.doesNotMatch(make(StockCard, other, { entities: ["sensor.btc"] })._render(), /class="brand"/);
});

const mqttStock = (key, label = "Stock Lyxor MSCI World") => {
  const attrs = { symbol: "EWLD.PA", regular_market_change: -0.1, regular_market_change_percent: -0.23, unit_of_measurement: "EUR" };
  const states = {};
  const entities = {};
  for (const [suffix, state, title] of [["price", "41.45", "Price"], ["break_even_price", "24.59", "Break Even Price"], ["balance", "5803.7", "Balance"]]) {
    const id = `sensor.stock_${key}_${suffix}`;
    states[id] = { entity_id: id, state, attributes: { ...attrs, friendly_name: `${label} ${title}` } };
    entities[id] = { platform: "mqtt", device_id: key, labels: ["finance"] };
  }
  return { states, entities };
};

test("label: the labelled sensors are listed, one price sensor per device", () => {
  const a = mqttStock("a");
  const b = mqttStock("b");
  const hass = { states: { ...a.states, ...b.states, ...base() }, entities: { ...a.entities, ...b.entities }, language: "en" };
  assert.deepEqual(plain(quoteConfigs(hass, { label: "finance" }).map((c) => c.entity)), ["sensor.stock_a_price", "sensor.stock_b_price"]);
  assert.deepEqual(plain(quoteConfigs(hass, { label: "Finance" }).map((c) => c.entity)), ["sensor.stock_a_price", "sensor.stock_b_price"]);
  assert.deepEqual(plain(quoteConfigs(hass, { label: "nope" })), []);
  hass.labels = { finance: { name: "Bourse" } };
  assert.equal(quoteConfigs(hass, { label: "bourse" }).length, 2);
  assert.equal(quoteConfigs(hass, { label: "finance", entities: ["sensor.btc"] }).length, 1, "entities win");
});

test("name_replace strips words from the automatic name only", () => {
  const { states, entities } = mqttStock("a");
  const hass = { states, entities, language: "en" };
  const cfg = { label: "finance", name_replace: ["Stock ", " Price"] };
  const [c] = quoteConfigs(hass, cfg);
  const q = quoteOf(hass, c);
  assert.equal(q.name, "Lyxor MSCI World");
  assert.equal(q.price, 41.45);
  assert.equal(q.pct, -0.23);
  assert.equal(quoteOf(hass, { ...c, name: "Mon nom" }).name, "Mon nom");
  assert.equal(quoteOf(hass, { ...c, name_replace: [{ from: "Stock", to: "ETF" }] }).name, "ETF Lyxor MSCI World Price");
});

test("label: change from the previous close, position from quantity and initial investment", () => {
  const { states, entities } = mqttStock("a");
  Object.values(states).forEach((s) => Object.assign(s.attributes, { previous_close: 41.55, regular_market_change: -13.38, quantity: 140, initial_investment: 3442.18 }));
  const hass = { states, entities, language: "en" };
  const [c] = quoteConfigs(hass, { label: "finance" });
  const q = quoteOf(hass, c);
  assert.ok(Math.abs(q.change - -0.1) < 1e-9);
  assert.ok(Math.abs(q.pct - (-100 * 0.1) / 41.55) < 1e-9);
  assert.equal(q.qty, 140);
  assert.ok(Math.abs(q.cost - 3442.18 / 140) < 1e-9);
  assert.ok(Math.abs(q.value - 140 * 41.45) < 1e-9);
  const own = quoteOf(hass, { ...c, quantity: 10, purchase_price: 30 });
  assert.equal(own.qty, 10);
  assert.equal(own.cost, 30);
  // an explicit entity is left alone: no automatic position
  assert.equal(quoteOf(hass, { entity: c.entity }).qty, null);
});

test("market_states: the state of the quote's exchange, from its own sensor", () => {
  const { states, entities } = mqttStock("a");
  const price = states["sensor.stock_a_price"];
  const sensors = {
    "sensor.ex_paris": { entity_id: "sensor.ex_paris", state: "REGULAR", attributes: {} },
    "sensor.ex_ny": { entity_id: "sensor.ex_ny", state: "CLOSED", attributes: {} },
  };
  const hass = { states: { ...states, ...sensors }, entities, language: "en" };
  const map = { paris: "sensor.ex_paris", new_york: "sensor.ex_ny" };
  price.attributes.exchange = "Euronext Paris";
  const q = quoteOf(hass, { entity: "sensor.stock_a_price", market_states: map });
  assert.equal(q.market, "open");
  assert.equal(q.marketEntity, "sensor.ex_paris");
  price.attributes.exchange = "Nasdaq";
  assert.equal(quoteOf(hass, { entity: "sensor.stock_a_price", market_states: map }).market, "closed");
  price.attributes.exchange = "Deutsche Börse Xetra";
  assert.equal(quoteOf(hass, { entity: "sensor.stock_a_price", market_states: map }).market, null, "no sensor for this exchange");
  assert.equal(quoteOf(hass, { entity: "sensor.stock_a_price" }).market, null, "no option, no state");
  assert.deepEqual(plain(marketOf([{ market: "closed", id: "x" }, { market: "open", id: "y", marketEntity: "sensor.ex_paris" }])), { state: "open", id: "sensor.ex_paris" });
});

test("show_symbol: false names each quote by its company, not its symbol", () => {
  const states = base();
  const sym = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"] })._render();
  assert.match(sym, /<div class="sym">AAPL<\/div><div class="nm">Apple<\/div>/);
  const name = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl"], show_symbol: false })._render();
  assert.match(name, /<div class="sym">Apple<\/div>/);
  assert.doesNotMatch(name, /<div class="nm">Apple/);
});

test("the name sort follows the displayed label; the card order is no longer a sort", () => {
  const qs = [
    { symbol: "A", name: "Zeta", available: true },
    { symbol: "B", name: "Alpha", available: true },
  ];
  assert.deepEqual(plain(sortQuotes(qs, "name").map((q) => q.symbol)), ["A", "B"]);
  assert.deepEqual(plain(sortQuotes(qs, "name", "en", (q) => q.name).map((q) => q.symbol)), ["B", "A"]);
  const states = base();
  const order = (cfg) => [...make(StockCard, states, { entities: ["sensor.yahoofinance_msft", "sensor.yahoofinance_aapl"], ...cfg })._render().matchAll(/<div class="sym">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(order({}), ["AAPL", "MSFT"], "sorted by name by default");
  assert.deepEqual(order({ show_symbol: false }), ["Apple", "MSFT"]);
  const menu = make(StockCard, states, { entities: ["sensor.yahoofinance_aapl", "sensor.yahoofinance_msft"] })._render();
  assert.match(menu, /<option value="name" selected/);
  assert.doesNotMatch(menu, /<option value="none"/);
});

test("a position shows its gain against the purchase price, in value and percent", () => {
  const q = quoteOf(hassOf(base()), { entity: "sensor.yahoofinance_aapl", quantity: 3, purchase_price: 150 });
  assert.equal(q.gain, 150);
  assert.ok(Math.abs(q.gainPct - 100 * (50 / 150)) < 1e-9);
  assert.equal(quoteOf(hassOf(base()), { entity: "sensor.yahoofinance_aapl", quantity: 3 }).gain, null);
  const html = make(StockCard, base(), { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 3, purchase_price: 250 }] })._render();
  assert.match(html, /<span class="gain down">/);
  assert.match(make(StockCard, base(), { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 3, purchase_price: 150 }] })._render(), /<span class="gain up">/);
});

test("sorting by gain and by change, in both directions; quotes without the figure last", () => {
  const qs = [
    { symbol: "A", pct: 1, gain: -50, gainPct: -5, available: true },
    { symbol: "N", pct: null, gain: null, available: true },
    { symbol: "M", pct: null, gain: null, available: true },
    { symbol: "B", pct: -2, gain: 200, gainPct: 4, available: true },
    { symbol: "C", pct: 3, gain: 10, gainPct: 30, available: true },
  ];
  const by = (k) => plain(sortQuotes(qs, k).map((q) => q.symbol)).join("");
  assert.equal(by("gain"), "BCANM");
  assert.equal(by("gain_asc"), "ACBNM");
  assert.equal(by("gain_pct"), "CBANM");
  assert.equal(by("gain_pct_asc"), "ABCNM");
  assert.equal(by("change"), "CABNM");
  assert.equal(by("change_asc"), "BACNM");
  const menu = (item, cfg) => [...make(StockCard, base(), { entities: [item, "sensor.yahoofinance_msft"], ...cfg })._render().matchAll(/<option value="([^"]+)"[^>]*>([^<]+)</g)].map((m) => `${m[1]}:${m[2]}`);
  const held = { entity: "sensor.yahoofinance_aapl", quantity: 3, purchase_price: 150 };
  assert.deepEqual(menu(held, {}), ["name:Name", "gain:Gain $ +", "gain_asc:Gain $ −", "gain_pct:Gain % +", "gain_pct_asc:Gain % −", "change:Change +", "change_asc:Change −", "value:Position value"]);
  assert.deepEqual(menu("sensor.yahoofinance_aapl", {}), ["name:Name", "change:Change +", "change_asc:Change −"], "no position: no gain sort");
});

const held = (name, price, prev, time) => ({ state: String(price), attributes: { friendly_name: name, previous_close: prev, regular_market_change: -999, regular_market_time: time, quantity: 10, initial_investment: 500, unit_of_measurement: "EUR" } });
const labelled = (states, config = {}) => {
  const el = make(StockCard, states, { label: "stocks", show_market_state: false, ...config });
  el._hass.entities = Object.fromEntries(Object.keys(states).map((id) => [id, { labels: ["stocks"] }]));
  return el;
};

test("the day's figures are of the latest session: an earlier one is grey and left out", () => {
  const now = Date.now();
  const day = (offset) => `${dayOf({}, new Date(now + offset * 864e5))} 09:30:00`;
  const states = { "sensor.a_price": held("Paris", 101, 100, day(0)), "sensor.b_price": held("York", 80, 100, day(-1)), "sensor.c_price": held("Tokyo", 98, 100, day(0)) };
  const el = labelled(states, { sort_by: "change_asc" });
  const quotes = el._quotes();
  assert.deepEqual(plain(quotes.map((q) => [q.name, q.stale])), [["Tokyo", false], ["Paris", false], ["York", true]], "stale last in the change sort");
  const [tot] = el._totals(quotes);
  assert.ok(Math.abs(tot.change + 10) < 1e-9, "+10 and -20, without the -200 of the day before");
  assert.equal(tot.value, 2790);
  assert.match(el._row(quotes[2]), /<div class="chg idle">-€20\.00 \(-20\.00%\)</);
  assert.match(el._row(quotes[1]), /<div class="chg up">/);
  assert.match(el._row(quotes[2]), /class="row clickable stale"/, "name and price in grey too");
  assert.match(el._row(quotes[1]), /class="row clickable"/);
  assert.match(StockMiniCard.prototype._metric.call(el, quotes[2]), /class="metric clickable idle stale"/);
  assert.match(el._total([tot]), /<span class="muted">today</);
  // the position's own regular_market_change is not taken for a change per share
  assert.equal(quoteOf(el._hass, { entity: "sensor.a_price" }).change, 1);
});

test("weekend: the whole last session counts, under its date", () => {
  const el = labelled({ "sensor.a_price": held("Paris", 101, 100, "2020-12-18 17:35:20"), "sensor.b_price": held("York", 80, 100, "2020-12-18 22:00:03") });
  const tots = el._totals(el._quotes());
  assert.equal(tots[0].change, -190);
  assert.match(el._total(tots), /<span class="muted">Fri, Dec 18</);
  el._config.language = "fr";
  assert.match(el._total(tots), /<span class="muted">ven\. 18 déc\.</);
});

test("a holiday in Paris only: New York alone counts, that day and the weekend after", () => {
  const el = labelled({ "sensor.a_price": held("Paris", 101, 100, "2020-12-17 17:35:20"), "sensor.b_price": held("York", 80, 100, "2020-12-18 22:00:03") });
  const quotes = el._quotes();
  assert.deepEqual(plain(quotes.map((q) => [q.name, q.stale])), [["Paris", true], ["York", false]]);
  assert.equal(el._totals(quotes)[0].change, -200);
  assert.match(el._render(), /Fri, Dec 18/);
});

test("quotes without a session date keep counting as today's", () => {
  const el = make(StockCard, base(), { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 2 }] });
  const quotes = el._quotes();
  assert.equal(quotes[0].stale, false);
  assert.match(el._total(el._totals(quotes)), /<span class="muted">today</);
});

test("the session of a quote follows Home Assistant's time zone", () => {
  const tokyo = { config: { time_zone: "Asia/Tokyo" } };
  assert.equal(dayOf(tokyo, new Date("2026-12-22T16:00:00Z")), "2026-12-23");
  assert.equal(sessionOf(tokyo, "2026-12-22 17:35:06"), "2026-12-22");
  assert.equal(sessionOf(tokyo, "2026-12-22T16:00:00Z"), "2026-12-23");
  assert.equal(sessionOf(tokyo, undefined), null);
  assert.equal(sessionOf(tokyo, "unknown"), null);
});

test("a configured entity that does not exist says so", () => {
  assert.match(make(StockCard, base(), { entities: ["sensor.gone"] })._render(), /<div class="nm">Entity not found|<div class="nm">Unknown entity/);
});

test("a position shows its value and gain in percent, the total its gain without decimals; prices and values keep theirs", () => {
  const el = make(StockCard, base(), { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 3, purchase_price: 150.15 }], decimals: 2 });
  const quotes = el._quotes();
  const row = el._row(quotes[0]);
  assert.match(row, /<span class="gain up">\+33\.20%</);
  assert.doesNotMatch(row, /×|\+\$150/, "neither the quantity nor the amount of the gain");
  assert.match(row, /<div class="nm">[^×]*\$600\.00 · <span class="gain/);
  assert.match(row, /\$200\.00/);
  const total = el._total(el._totals(quotes));
  assert.match(total, />\+\$6 \(\+1\.01%\)/);
  assert.match(total, /<\/span> \+\$150 \(\+33\.20%\)/);
  assert.match(total, /<div class="v">\$600\.00</);
});

test("initial_investment: the gain of the total from what the whole portfolio cost", () => {
  const states = { ...base(), "sensor.invested": { entity_id: "sensor.invested", state: "400", attributes: {} } };
  const cfg = (initial_investment) => ({ entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 3 }], initial_investment });
  const el = make(StockCard, states, cfg("sensor.invested"));
  const quotes = el._quotes();
  const [tot] = el._totals(quotes);
  assert.equal(tot.gain, 200);
  assert.equal(tot.gainPct, 50);
  assert.match(el._total([tot]), /<\/span> \+\$200 \(\+50\.00%\)/);
  assert.doesNotMatch(el._row(quotes[0]), /class="gain/, "nothing on the position itself");
  assert.ok(el._signature().includes(states["sensor.invested"]));
  assert.equal(make(StockCard, states, cfg(500))._totals(quotes)[0].gain, 100, "an amount");
  assert.equal(make(StockCard, states, cfg("sensor.gone"))._totals(quotes)[0].gain, null, "a sensor that does not exist");
  // two currencies: no single total to compare it with
  const two = make(StockCard, states, { ...cfg("sensor.invested"), entities: [...cfg().entities, { entity: "sensor.btc", quantity: 1 }] });
  assert.deepEqual(plain(two._totals(two._quotes()).map((x) => x.gain)), [null, null]);
  assert.throws(() => new StockCard().setConfig({ initial_investment: [1] }), /initial_investment/);
});

test("crypto template sensors: change since the last close, position and total without any purchase price", () => {
  const coin = (name, symbol, price, prev, quantity) => ({ state: String(price), attributes: { friendly_name: `Crypto ${name} Price`, symbol, quantity, previous_close: prev, close_date: "2026-12-24", unit_of_measurement: "EUR" } });
  const states = { "sensor.crypto_bitcoin_price": coin("Bitcoin", "BTC", 45000, 44000, 0.5), "sensor.crypto_cardano_price": coin("Cardano", "ADA", 0.1223, null, 1000) };
  const el = labelled(states, { name_replace: ["Crypto ", " Price"], show_symbol: false, initial_investment: 20000 });
  const quotes = el._quotes();
  assert.deepEqual(plain(quotes.map((q) => [q.name, q.change, q.stale])), [["Bitcoin", 1000, false], ["Cardano", null, false]]);
  const [tot] = el._totals(quotes);
  assert.equal(tot.change, 500);
  assert.ok(Math.abs(tot.gain - 2622.3) < 1e-6);
  assert.match(el._row(quotes[1]), /€0\.1223/);
  assert.match(el._total([tot]), />today</);
});

test("the exchanges of the quotes are listed under the header, without the pill", () => {
  const on = (name, exchange) => ({ state: "10", attributes: { friendly_name: name, exchange, previous_close: 9, quantity: 1, unit_of_measurement: "EUR" } });
  const ex = (state) => ({ state, attributes: {} });
  const states = {
    "sensor.a_price": on("A", "Euronext Paris"), "sensor.b_price": on("B", "Nasdaq"), "sensor.c_price": on("C", "New York Stock Exchange"), "sensor.d_price": on("D", "Deutsche Börse Xetra"),
    "sensor.ex_paris": ex("OPEN"), "sensor.ex_ny": ex("CLOSED"), "sensor.ex_de": ex("PRE"), "sensor.ex_uk": ex("OPEN"),
  };
  const market_states = { paris: "sensor.ex_paris", Francfort: "sensor.ex_de", london: "sensor.ex_uk", new_york: "sensor.ex_ny" };
  for (const Cls of [StockCard, StockMiniCard]) {
    const el = make(Cls, states, { entities: ["sensor.a_price", "sensor.b_price", "sensor.c_price", "sensor.d_price"], market_states });
    const html = el._render();
    const found = [...html.matchAll(/<span class="exchange (\w+) clickable"[^>]*data-entity="([^"]+)" title="([^"]+)"/g)].map((m) => m.slice(1));
    assert.deepEqual(found, [["up", "sensor.ex_paris", "Paris: Market open"], ["mid", "sensor.ex_de", "Francfort: Pre-market"], ["closed", "sensor.ex_ny", "New York: Market closed"]], "London has no quote");
    assert.doesNotMatch(html, /<span class="chip /);
    assert.ok(html.indexOf('class="exchanges"') > html.indexOf('class="banner'), "after the header");
    el._config = { ...el._config, show_market_state: false };
    assert.doesNotMatch(el._render(), /class="exchanges"/);
    delete states["sensor.ex_ny"];
    el._config = { ...el._config, show_market_state: true };
    assert.match(el._render(), /class="exchange closed clickable"[^>]*title="New York: /);
    states["sensor.ex_ny"] = ex("CLOSED");
  }
  // no market_states (a card of crypto-currencies): no line, and the pill only when no total shows the day's move
  const own = { entities: [{ entity: "sensor.a_price", quantity: 1 }] };
  const plainCard = make(StockCard, states, own)._render();
  assert.doesNotMatch(plainCard, /class="exchanges"/);
  assert.match(plainCard, /class="total"/);
  assert.doesNotMatch(plainCard, /<span class="chip /);
  assert.match(make(StockCard, states, { ...own, show_total: false })._render(), /<span class="chip up"/);
  // the number of quotes is in the header only
  assert.doesNotMatch(plainCard, /class="count"/);
  assert.match(plainCard, /<div class="sub"[^>]*>1 quote</);
});

test("the drawing is longer on a wide full card, with more candles, at the same height", () => {
  const html = (Cls) => make(Cls, base(), { entities: ["sensor.yahoofinance_aapl"] })._render();
  const full = html(StockCard);
  const mini = html(StockMiniCard);
  const candles = (h) => [...h.matchAll(/<rect class="st-c[ud]" x="(-?\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(candles(full).length, candles(mini).length + 13);
  assert.ok(candles(full).every((x, i, all) => !i || x === all[i - 1] + 10), "evenly spaced");
  assert.match(full, /viewBox="-40 0 240 80"/);
  assert.match(mini, /viewBox="0 0 200 80"/);
  const steps = [...full.matchAll(/min-width: (\d+)px\) \{ \.st-scene \{ width: calc\((\d+)px - var\(--st-cut, 0px\)\); \} \.htext \{ right: calc\((\d+)px - var\(--st-cut, 0px\)\)/g)].map((m) => m.slice(1).map(Number));
  assert.deepEqual(plain(steps.map(([, w]) => w)), [80, 100, 120, 130, 140, 160, 200, 240]);
  for (const [card, w, right] of steps) {
    assert.equal(right, w + 6);
    if (card >= 360) assert.ok(card - w >= 240, "room for the title and the pill of the last update on one row");
  }
  assert.ok(full.indexOf(".st-scene { width: calc(80px") > full.indexOf(".banner { position: relative"), "after the base size");
  assert.doesNotMatch(full, /\.banner \{ height/);
  assert.doesNotMatch(mini, /\.st-scene \{ width/);
});

test("a neutral pill gives the last update, where no other pill is shown", () => {
  const states = base();
  states["sensor.yahoofinance_aapl"].last_updated = "2026-12-24T12:45:53.1+00:00";
  states["sensor.yahoofinance_msft"].last_updated = "2026-12-24T07:15:45+00:00";
  states["sensor.last"] = { state: "2026-12-23 22:00:03", attributes: {} };
  const own = { entities: [{ entity: "sensor.yahoofinance_aapl", quantity: 1 }, "sensor.yahoofinance_msft"], show_market_state: false };
  const pill = (Cls, config, all = states) => {
    const el = make(Cls, all, config);
    el._hass.config = { time_zone: "Europe/Paris" };
    return (/<span class="chip [^>]*>/.exec(el._render()) || [""])[0].replace(/\u202f/g, " ");
  };
  for (const Cls of [StockCard, StockMiniCard]) {
    assert.match(pill(Cls, own), /class="chip idle updated" title="Dec 24, 1:45 PM"/, "the latest one, in Home Assistant's time zone");
    assert.match(pill(Cls, { ...own, last_update: "sensor.last" }), /updated clickable"[^>]*data-entity="sensor\.last" title="Dec 23, 10:00 PM"/, "a local time is kept as is");
  }
  assert.equal(pill(StockCard, { ...own, last_update: "sensor.none" }), "", "unknown: no pill");
  states["sensor.balance"] = { state: "58383.26", last_updated: "2026-12-24T14:02:15+00:00", attributes: {} };
  assert.match(pill(StockCard, { ...own, last_update: "sensor.balance" }), /title="Dec 24, 3:02 PM"/, "a sensor that holds no time: when it was updated");
  states["sensor.balance"].state = "unavailable";
  assert.equal(pill(StockCard, { ...own, last_update: "sensor.balance" }), "");
  assert.doesNotMatch(pill(StockCard, { ...own, show_market_state: true }), /updated/, "the state of the market keeps its pill");
  assert.throws(() => new StockCard().setConfig({ last_update: 3 }), /last_update/);
});

test("no change pill beside a total, even while the day's change is not known: the last update instead", () => {
  const el = labelled({ "sensor.crypto_a_price": { state: "110", last_updated: "2026-12-24T14:02:15+00:00", attributes: { friendly_name: "A", symbol: "A", quantity: 2, previous_close: null, unit_of_measurement: "EUR" } } });
  const quotes = el._quotes().map((q) => ({ ...q, change: 10, pct: 10, periodic: true }));
  const html = el._header(quotes, el._totals(quotes));
  assert.equal([...html.matchAll(/<span class="chip /g)].length, 1);
  assert.match(html, /<span class="chip idle updated"/);
  assert.match(el._header(quotes, []), /<span class="chip up"/, "no position: the pill of the change stays");
});

test("every exchange closed: a grey icon, whose arrow keeps the trend of the last session, and a grey strip", () => {
  const time = `${dayOf({}, new Date(Date.now() - 864e5))} 17:35:00`;
  const icon = (price, state = "CLOSED") => {
    const quote = held("Paris", price, 100, time);
    quote.attributes.exchange = "Euronext Paris";
    const el = labelled({ "sensor.a_price": quote, "sensor.ex_paris": { state, attributes: {} } }, { market_states: { paris: "sensor.ex_paris" }, show_market_state: true });
    const html = el._render();
    const path = /class="logo [^>]*>\s*<svg[^>]*><path d="([^"]+)"/.exec(html)[1];
    return [/class="logo (\w+)"/.exec(html)[1], Object.keys(ICONS).find((k) => ICONS[k] === path), /class="st-ground ([\w-]+)"/.exec(html)[1]];
  };
  assert.deepEqual(plain(icon(103)), ["closed", "up", "g-tick"]);
  assert.deepEqual(plain(icon(97)), ["closed", "down", "g-tick"]);
  assert.deepEqual(plain(icon(100)), ["closed", "flat", "g-tick"]);
  assert.deepEqual(plain(icon(97, "OPEN")), ["down", "down", "g-tickdown"]);
});

test("change_period: 24h: every change is against the price of 24 hours ago", async () => {
  const crypto = (name, price) => ({ state: String(price), attributes: { friendly_name: name, symbol: name, quantity: 2, previous_close: 1, unit_of_measurement: "EUR" } });
  const states = { "sensor.a_price": crypto("A", 110), "sensor.b_price": crypto("B", 45), "sensor.c_price": crypto("C", 10) };
  const el = labelled(states, { change_period: "24h", show_history: false, sort_by: "change" });
  const calls = [];
  el._hass.callWS = async (msg) => {
    calls.push(msg);
    return { "sensor.a_price": [{ s: "100", lu: 1 }, { s: "105", lu: 2 }], "sensor.b_price": [{ s: "unavailable", lu: 1 }, { s: "50", lu: 2 }] };
  };
  let updates = 0;
  el._update = () => updates++;
  assert.match(el._row(el._quotes()[0]), /<div class="chg idle">—</, "not known yet: neither the close of the day before");
  await new Promise((r) => setTimeout(r));
  assert.equal(updates, 1);
  const quotes = el._quotes();
  assert.equal(calls.length, 1, "fetched once");
  assert.equal(new Date(calls[0].end_time) - new Date(calls[0].start_time), 30 * 60000);
  assert.ok(Math.abs(Date.now() - 864e5 - new Date(calls[0].start_time)) < 5000);
  assert.deepEqual(plain(quotes.map((q) => [q.name, q.change, q.pct])), [["A", 10, 10], ["B", -5, -10], ["C", null, null]]);
  const total = el._total(el._totals(quotes));
  assert.match(total, /\+€10 \(\+3\.13%\) <span class="muted">24 h</, "2 × 10 - 2 × 5, against 320");
  assert.throws(() => new StockCard().setConfig({ change_period: "7d" }), /change_period/);
});

// Amounts of cashback sites, whose history starts at the second figure.
const cashback = (Cls, amounts, config = {}) => {
  const states = Object.fromEntries(Object.entries(amounts).map(([k, [now]]) => [`sensor.${k}`, { state: String(now), last_updated: "2026-12-26T10:00:00+00:00", attributes: { friendly_name: `Cashback ${k}`, unit_of_measurement: "€" } }]));
  const el = make(Cls, states, { mode: "balances", items_name: "sites", title: "Pending", decimals: 2, history_period: "1m", sort_by: "value", entities: Object.keys(amounts).map((k) => ({ entity: `sensor.${k}`, name: k })), ...config });
  el._histEnd = Date.now();
  el._history = () => Object.fromEntries(Object.entries(amounts).map(([k, [now, before]]) => [`sensor.${k}`, before === undefined ? [] : [{ t: Date.now() - 1e6, v: before }, { t: Date.now(), v: Number.isFinite(now) ? now : before }]]));
  return el;
};

test("mode: balances: amounts and their total, with the change over the period only where there is one", () => {
  const amounts = { alpha: [0, 0], beta: [40.87, 30.67], gamma: [12.33, 12.331], delta: [5, 7.5], epsilon: ["unavailable", 3] };
  const el = cashback(StockCard, amounts);
  const quotes = el._quotes();
  assert.deepEqual(plain(quotes.map((q) => [q.name, q.value, q.change])), [["beta", 40.87, 10.2], ["gamma", 12.33, 0], ["delta", 5, -2.5], ["alpha", 0, 0], ["epsilon", null, null]]);
  const [tot] = el._totals(quotes);
  assert.equal(tot.change, 7.7);
  const total = el._total([tot]);
  assert.match(total, /<\/svg>Total</);
  assert.match(total, /<div class="v">58\.20 €</);
  assert.match(total, /<span class="chg up">\+7\.70 € · 1 month</);
  const [beta, gamma, delta, alpha, epsilon] = quotes.map((q) => el._row(q));
  assert.match(beta, /<div class="chg up">\+10\.20 € · 1 month</);
  assert.equal(beta.match(/>40\.87 €</g).length, 1, "the amount once");
  assert.match(delta, /<div class="chg down">-2\.50 € · 1 month</);
  assert.doesNotMatch(gamma + alpha + epsilon, /class="chg/);
  assert.match(alpha, />0\.00 €</, "listed at 0 too");
  assert.match(epsilon, /Unavailable/);
  const html = el._render().replace(/<style>[\s\S]*?<\/style>/g, "");
  assert.match(html, />5 sites</);
  assert.match(html, /class="section-title">Sites</);
  assert.match(html, /<option value="value" selected>Amount</);
  assert.match(html, /<span class="logo up"/, "nothing to open without a url");
  assert.match(html, /class="chip idle updated"/);
  assert.match(html, />beta <tspan class="st-tu">40\.87€</);
  assert.doesNotMatch(html, /AAPL|Yahoo Finance"|%\)|NaN|undefined/);
  assert.match(cashback(StockCard, amounts, { url: "https://example.com" })._render(), /<a class="logo up" href="https:\/\/example\.com"/);
  assert.deepEqual(plain(cashback(StockCard, amounts, { sort_by: "change" })._quotes().map((q) => q.name)), ["beta", "alpha", "gamma", "delta", "epsilon"], "by amount");
});

test("mode: balances: a total that has not moved shows no change; the mini card", () => {
  const still = cashback(StockCard, { a: [3, 2.9], b: [2, 2.1] });
  assert.doesNotMatch(still._total(still._totals(still._quotes())), /class="chg/);
  const html = cashback(StockMiniCard, { a: [3, 1], b: [0, 0] })._render();
  assert.match(html, />Total<\/span><span><b>3\.00 €<\/b> <span class="chg up">\+2\.00 € · 1 month</);
  assert.match(html, /<span class="chg">\+2\.00 €</);
  assert.match(html, /<span class="chg"><\/span>/);
  assert.doesNotMatch(html, /%</);
});

test("change_period: 48h: balances against their amount of 48 hours ago", async () => {
  const el = cashback(StockCard, { a: [3, 1], b: [2, 9] }, { change_period: "48h" });
  const calls = [];
  el._hass.callWS = async (msg) => {
    calls.push(msg);
    return { "sensor.a": [{ s: "2.5", lu: 1 }], "sensor.b": [{ s: "2", lu: 1 }] };
  };
  el._update = () => {};
  el._quotes();
  await new Promise((r) => setTimeout(r));
  assert.ok(Math.abs(Date.now() - 2 * 864e5 - new Date(calls[0].start_time)) < 5000);
  const quotes = el._quotes();
  assert.match(el._row(quotes[0]), /<div class="chg up">\+0\.50 € · 48 h</);
  assert.doesNotMatch(el._row(quotes[1]), /class="chg/, "the same as 48 hours ago");
  assert.match(el._total(el._totals(quotes)), /<span class="chg up">\+0\.50 € · 48 h</);
  assert.doesNotThrow(() => new StockCard().setConfig({ change_period: "48h" }));
});

test("mode and items_name are checked", () => {
  for (const [config, err] of [[{ mode: "other" }, /mode/], [{ items_name: 3 }, /items_name/]]) assert.throws(() => new StockCard().setConfig(config), err);
});

test("status: one green line when every site could be retrieved, else only the failed and late ones", () => {
  const ago = (h) => new Date(Date.now() - h * 36e5).toISOString();
  const card = (Cls, a, b, c) => {
    const el = cashback(Cls, { a: [1, 1], b: [2, 2], c: [3, 3] });
    el._config.entities = ["a", "b", "c"].map((k) => ({ entity: `sensor.${k}`, name: `Site ${k}`, status: `binary_sensor.${k}` }));
    for (const [k, v] of Object.entries({ a, b, c })) if (v) el._hass.states[`binary_sensor.${k}`] = { state: v[0], attributes: { last_successful_request_date: ago(v[1]) } };
    return el;
  };
  for (const Cls of [StockCard, StockMiniCard]) {
    const html = card(Cls, ["off", 1], ["off", 2], ["off", 23])._render();
    assert.match(html, /<div class="exchanges"><span class="exchange up"><span class="dot"><\/span>3 sites up to date<\/span><\/div>/);
  }
  const shown = (...v) => [...card(StockCard, ...v)._statuses().matchAll(/class="exchange (\w+)[^>]*data-entity="([^"]+)"[^>]*><span class="dot"><\/span>([^<]+)</g)].map((m) => m.slice(1));
  assert.deepEqual(plain(shown(["off", 25], ["off", 1], ["on", 3])), [["down", "binary_sensor.c", "Site c"], ["mid", "binary_sensor.a", "Site a"]]);
  assert.deepEqual(plain(shown(["unavailable", 1], null, ["off", 1])), [["mid", "binary_sensor.a", "Site a"], ["mid", "binary_sensor.b", "Site b"]]);
  assert.equal(cashback(StockCard, { a: [1, 1] })._statuses(), "", "nothing without a status sensor");
  // Late with time alone, with no new state.
  const el = card(StockCard, ["off", 1], ["off", 1], ["off", 1]);
  const before = el._signature();
  assert.ok(sameSig(before, el._signature()));
  el._hass.states["binary_sensor.a"].attributes.last_successful_request_date = ago(30);
  assert.ok(!sameSig(before, el._signature()));
  assert.throws(() => new StockCard().setConfig({ entities: [{ entity: "sensor.a", status: 3 }] }), /status/);
});
