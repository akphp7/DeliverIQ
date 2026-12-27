"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const TRAINED_KM = 21, MAX_KM = 27, R = 6371.0088, rad = Math.PI / 180;
let data, S, seq = 0, shown = null, history_ = [], dragged = false;

/* ---------- the order ---------- */
const BASE = { city: "BANG", x: 9.77, y: 10.02, time: 1185, traffic: "Jam", weather: "Cloudy", multi: 1, vehicle: 2, age: 27, rating: 4.7, date: "2022-03-25", festival: "No", norider: false, noshop: false, clock: null };
const at_ = km => ({ x: km * .698, y: km * .716 });
const EXAMPLES = {
  normal: [["Friday rush", {}], ["Quiet morning", { ...at_(3), time: 570, traffic: "Low", weather: "Sunny", multi: 0 }], ["Festival night", { time: 1260, festival: "Yes", weather: "Fog", multi: 2 }]],
  hard: [["Traffic not known", { traffic: null }], ["Too far away", at_(26)], ["Restaurant location missing", { noshop: true }], ["Impossible time", { clock: "99:99" }]],
};
const SEG = {
  traffic: ["Traffic", [["Low"], ["Medium"], ["High"], ["Jam"], [null, "Not known"]]],
  weather: ["Weather", [["Sunny"], ["Cloudy"], ["Fog"], ["Windy"], ["Stormy"], ["Sandstorms", "Sandstorm"], [null, "Not known"]]],
  multi: ["Other orders on this trip", [[0, "None"], [1], [2], [3]]],
  vehicle: ["Vehicle condition (0 lowest, 3 highest)", [[0], [1], [2], [3]]],
  festival: ["Festival day", [["No"], ["Yes"]]],
};
const ICON = {
  Sunny: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
  Cloudy: '<path d="M7 18h10a4 4 0 0 0 .6-7.9A6 6 0 0 0 6.200 11 3.600 3.600 0 0 0 7 18z"/>',
  Fog: '<path d="M4 8h13M7 12h13M4 16h11"/>', Windy: '<path d="M3 9h11a2.500 2.500 0 1 0-2.500-2.500M3 13h15a2.500 2.500 0 1 1-2.500 2.500M3 17h7"/>',
  Stormy: '<path d="M7 14h10a3.700 3.700 0 0 0 .6-7.300A5.500 5.500 0 0 0 7 7.300 3.400 3.400 0 0 0 7 14zM13 12l-3 5h4l-2 4"/>',
  Sandstorms: '<path d="M3 7h18M6 11h12M9 15h7M11 19h3"/>',
};
const label = (k, v) => { const o = SEG[k][1].find(q => q[0] === v); return String(o[1] ?? o[0]); };
const clock = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const nice = m => { const h = Math.floor(m / 60); return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
const part = m => { const h = Math.floor(m / 60); return h >= 5 && h <= 11 ? "Morning" : h >= 12 && h <= 16 ? "Afternoon" : h >= 17 && h <= 21 ? "Evening" : "Night"; };

/* ---------- distance, in kilometres around the restaurant ---------- */
const shop = s => data.cities.find(c => c.code === s.city).restaurants[0];
const perLon = lat => 111.195 * Math.cos(lat * rad);
const customer = s => [shop(s)[0] + s.y / 111.195, shop(s)[1] + s.x / perLon(shop(s)[0])];
function distance(s) {
  const [a, b] = shop(s), [c, d] = customer(s);
  const h = Math.sin((c - a) * rad / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin((d - b) * rad / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function atKm(s, km) {
  const d = Math.hypot(s.x, s.y) || 1, u = Math.hypot(s.x, s.y) ? { x: s.x / d, y: s.y / d } : at_(1);
  const n = { ...s, x: u.x * km, y: u.y * km }, k = km / distance(n);
  return { ...n, x: n.x * k, y: n.y * k };
}
function bodyOf(s) {
  const [la, lo] = customer(s), [y, m, d] = s.date.split("-");
  return {
    restaurant_latitude: s.noshop ? 0 : shop(s)[0], restaurant_longitude: s.noshop ? 0 : shop(s)[1],
    delivery_latitude: +la.toFixed(6), delivery_longitude: +lo.toFixed(6),
    order_date: `${d}-${m}-${y}`, time_ordered: s.clock || clock(s.time), city_code: s.city,
    delivery_person_age: s.norider ? null : s.age, delivery_person_rating: s.norider ? null : s.rating,
    vehicle_condition: s.vehicle, multiple_deliveries: s.multi, weather_conditions: s.weather,
    road_traffic_density: s.traffic, festival: s.festival,
  };
}

/* ---------- controls ---------- */
const seg = k => `<fieldset class="seg"><legend>${SEG[k][0]}</legend><div>${SEG[k][1].map(([v, t], i) => `<label><input type="radio" name="${k}" value="${i}"><span>${ICON[v] ? `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[v]}</svg>` : ""}${t ?? v}</span></label>`).join("")}</div></fieldset>`;
function drawMap() {
  const km = distance(S), far = km > TRAINED_KM, cx = S.x, cy = -S.y;
  const cust = `<g class="cust${far ? " far" : ""}" id="cust" tabindex="0" role="slider" aria-label="Customer" aria-valuemin="0" aria-valuemax="${MAX_KM}" aria-valuenow="${km.toFixed(1)}" aria-valuetext="${km.toFixed(1)} kilometres from the restaurant" transform="translate(${cx} ${cy})"><circle r="2.700"/><path class="glyph" d="M-1.300 .1 0-1.100 1.300 .1M-.9-.2V1.200H.9V-.2"/></g>`;
  $("map").innerHTML = `<circle class="in21" r="${TRAINED_KM}"/><circle class="ring" r="5"/><circle class="ring" r="10"/><circle class="ring" r="15"/>
    <text x="0" y="9.200" text-anchor="middle">10 km</text><text x="0" y="24.500" text-anchor="middle">21 km: longest known trip</text>
    ${S.noshop ? `<text class="say" x="0" y="-1" text-anchor="middle">Restaurant location missing</text>` : `<line class="route" x2="${cx}" y2="${cy}"/>
    <rect class="shop" x="-2.500" y="-2.500" width="5" height="5" rx="1"/><path class="glyph" d="M-1.500-.7H1.500L1.100-1.500H-1.100zM-1.200-.7V1.400H1.200V-.7M-.3 1.400V.3H.5V1.400"/>
    <text x="0" y="5.200" text-anchor="middle">Restaurant</text>${dragged ? "" : `<text class="say" x="${cx}" y="${cy - 4}" text-anchor="middle">Drag me</text>`}`}${cust}`;
}
function drawControls() {
  const km = distance(S);
  drawMap();
  $("city").value = S.city; $("km").value = km; $("time").value = S.time; $("date").value = S.date; $("norider").checked = S.norider;
  $("kmOut").textContent = S.noshop ? "Not known" : `${km.toFixed(1)} km`;
  $("km").setAttribute("aria-valuetext", `${km.toFixed(1)} kilometres`); $("time").setAttribute("aria-valuetext", nice(S.time));
  $("kmHint").className = "hint" + (km > TRAINED_KM && !S.noshop ? " far" : "");
  $("kmHint").textContent = S.noshop ? "Without the restaurant's location, the distance can't be worked out." : km > TRAINED_KM ? "Further than any delivery the model learned from." : "Drag the customer on the map, or use the slider.";
  $("timeOut").textContent = S.clock || `${nice(S.time)}, ${part(S.time).toLowerCase()}`;
  for (const k of ["age", "rating"]) { $(k).value = S[k]; $(k).disabled = S.norider; }
  $("ratingOut").textContent = S.norider ? "Not known" : `${S.rating.toFixed(1)} of 5`; $("ageOut").textContent = S.norider ? "Not known" : S.age;
  for (const k in SEG) { const i = SEG[k][1].findIndex(o => o[0] === S[k]); document.querySelectorAll(`[name=${k}]`)[i].checked = true; }
  $("undo").disabled = !history_.length;
  document.querySelectorAll("[data-set] button").forEach(b => b.setAttribute("aria-pressed", b.dataset.key === JSON.stringify(S)));
}
/* One drag is one change, so "Undo" and the "5 min longer" line refer to the whole drag. */
let gesture, before = null;
function change(patch, whole) {
  if (!gesture || whole) { history_.push(S); if (history_.length > 50) history_.shift(); before = whole || !shown ? null : { s: S, eta: shown.eta }; }
  clearTimeout(gesture); gesture = whole ? null : setTimeout(() => { gesture = null; }, 900);
  S = { ...S, noshop: whole ? S.noshop : S.noshop && !("x" in patch), ...patch };
  if ("time" in patch && !whole) S.clock = null;
  update();
}

/* ---------- asking the API ---------- */
const RATE = "This demo limits how often each visitor can ask. Wait a minute and try again.";
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (r.status >= 500) throw new Error(`HTTP ${r.status}`);   // the server's fault, not the order's
  return { status: r.status, json: await r.json().catch(() => ({})) };
}
/* The time is asked for first and shown at once. The reasons cost about seven times
   more, so they are asked for only when the order has stopped changing. */
let last = 0, timer, settle;
function update() {
  drawControls();
  clearTimeout(timer); clearTimeout(settle);
  timer = setTimeout(async () => {
    last = Date.now();
    const id = ++seq, body = bodyOf(S);
    try {
      const quick = await post("/v2/predict?explain=false", body);
      if (id !== seq) return;
      show(quick, null, body);
      if (quick.status !== 200) { sweep(); return; }
      settle = setTimeout(async () => {
        try {
          if (quick.json.source === "model") { const full = await post("/v2/predict", body); if (id !== seq) return; if (full.status === 200) show(quick, full, body); }
          sweep();
        } catch { /* the time is already shown */ }
      }, 250);
    } catch {
      if (id !== seq) return;
      shown = null; $("dock").innerHTML = "";
      $("answer").innerHTML = `<div class="big warn"><h2>No answer from the server</h2></div><div class="body"><p>It may be waking up. Free hosting sleeps when nobody is using it and needs up to a minute. This page tries again every few seconds.</p></div>`;
      timer = setTimeout(update, 5000);
    }
  }, Math.max(0, 240 - (Date.now() - last)));
}

/* ---------- the answer ---------- */
const NAMES = { "Distance x traffic": "Distance and traffic together", "Multiple deliveries": "Other orders on the trip", "Missing data flags": "Missing details" };
const SAY = [
  [/^traffic unknown: range widened/, "Traffic is not known, so the likely range is wider."], [/^traffic unknown/, "Traffic is not known."],
  [/^weather unknown/, "Weather is not known."], [/^rider profile/, "The rider's details are missing."],
  [/^distance unknown/, "The distance is not known, so the model uses its default."], [/^restaurant location invalid$/, "The restaurant's location is missing."],
  [/beyond the/, "This is further than any delivery the model learned from. The real time is probably longer, so no range is given."],
  [/^low confidence/, "Low confidence: the likely range is wide."],
];
const say = w => (SAY.find(([r]) => r.test(w)) || [0, w[0].toUpperCase() + w.slice(1) + "."])[1];
const signed = v => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`;
function moved(eta) {
  if (!before) return "";
  const a = before.s, km = s => `${distance(s).toFixed(1)} km`, c = [];
  if (a.x !== S.x || a.y !== S.y) c.push(`distance ${km(a)} to ${km(S)}`);
  if (a.city !== S.city) c.push("different city");
  if (a.time !== S.time) c.push(`order time ${nice(a.time)} to ${nice(S.time)}`);
  if (a.age !== S.age) c.push(`rider age ${a.age} to ${S.age}`);
  if (a.rating !== S.rating) c.push(`rider rating ${a.rating.toFixed(1)} to ${S.rating.toFixed(1)}`);
  if (a.norider !== S.norider) c.push(S.norider ? "rider not assigned" : "rider assigned");
  if (a.date !== S.date) c.push("different date");
  for (const k in SEG) if (a[k] !== S[k]) c.push(`${SEG[k][0].replace(/ \(.*/, "").toLowerCase()} ${label(k, a[k]).toLowerCase()} to ${label(k, S[k]).toLowerCase()}`);
  if (c.length !== 1) return "";
  const d = eta - before.eta;
  return `${Math.abs(d) < .5 ? "Almost no change" : `${Math.abs(d).toFixed(1)} min ${d > 0 ? "longer" : "shorter"}`}: ${esc(c[0])}`;
}
function waterfall(d, reasons) {
  let sum = d.baseline_minutes;
  const rows = reasons.map(r => [NAMES[r.factor] || r.factor, r.minutes]);
  rows.push(["Everything else", d.eta_minutes - sum - reasons.reduce((t, r) => t + r.minutes, 0)]);
  const steps = rows.map(([n, v]) => { const a = sum; sum += v; return [n, v, a, sum]; });
  const all = steps.flatMap(s => [s[2], s[3]]), lo = Math.min(...all) - .5, span = Math.max(8, Math.max(...all) + .5 - lo);
  return `<li><span>Average order</span><span></span><span class="n">${d.baseline_minutes.toFixed(1)} min</span></li>` +
    steps.map(([n, v, a, b]) => `<li><span>${esc(n)}</span><span class="bar"><i class="${v < 0 ? "less" : ""}" style="left:${(Math.min(a, b) - lo) / span * 100}%;width:${Math.abs(v) / span * 100}%"></i></span><span class="n">${signed(v)}</span></li>`).join("") +
    `<li class="total"><span>This order</span><span></span><span class="n">${d.eta_minutes.toFixed(1)} min</span></li>`;
}
let whyHtml = "";
function show(quick, full, body) {
  const d = quick.json;
  $("raw").textContent = `POST /v2/predict\n${JSON.stringify(body, null, 2)}\n\n${quick.status}\n${JSON.stringify((full || quick).json, null, 2)}`;
  if (quick.status !== 200) {
    shown = null; $("dock").innerHTML = "";
    const why = quick.status === 429 ? RATE : Array.isArray(d.detail) ? d.detail.map(e => e.msg.replace("Value error, ", "")).join("; ") + "." : d.detail || "Unknown error.";
    $("answer").innerHTML = quick.status === 429 ? `<div class="big warn"><h2>Too many requests</h2></div><div class="body"><p>${RATE}</p></div>` :
      `<div class="big warn"><h2>Estimated delivery time</h2><div class="eta"><b style="font-size:44px">Order refused</b></div></div>
       <div class="body"><p>The API said: <strong>${esc(why[0].toUpperCase() + why.slice(1))}</strong></p><p>A value that can't be real is stopped before it reaches the model. A value that is only missing is accepted, with a warning.</p><p class="hint">Move the order time slider to fix it.</p></div>`;
    return;
  }
  shown = { eta: d.eta_minutes, d: (full || quick).json, s: S, reasons: full ? full.json.top_reasons : null };
  const weak = body.festival === "Yes", notes = d.warnings.map(say);
  if (weak && d.eta_range_80) notes.push(`Festival days are a weak spot. In testing, only ${Math.round(data.festival.cqr_cov_pct)} in 100 ranges were right, not 80. Treat this one as a rough guide.`);
  const r = d.eta_range_80, model = d.source === "model", at = m => Math.max(0, Math.min(100, m / 60 * 100));
  if (full) whyHtml = waterfall(d, full.json.top_reasons);
  $("dock").innerHTML = `<b>${Math.round(d.eta_minutes)} min</b><span>${r ? `likely ${Math.round(r[0])} to ${Math.round(r[1])}` : "no range: too far"}</span>`;
  $("answer").innerHTML = `<div class="big${r ? "" : " warn"}"><h2>Estimated delivery time</h2>
      <div class="eta" role="status"><b>${Math.round(d.eta_minutes)}</b><span>minutes</span></div>
      <p class="moved">${moved(d.eta_minutes)}</p>
      <div class="scale" aria-hidden="true"><div class="track"></div>${r ? `<div class="band" style="left:${at(r[0])}%;width:${at(r[1]) - at(r[0])}%"></div><small style="left:${at(r[0])}%">${Math.round(r[0])}</small><small style="left:${at(r[1])}%">${Math.round(r[1])}</small>` : ""}<div class="dot" style="left:${at(d.eta_minutes)}%"></div><small class="a">0</small><small class="z">60 min</small></div>
      <p>${r ? `Likely between <strong>${Math.round(r[0])} and ${Math.round(r[1])} minutes</strong>. ${weak ? "" : "About 8 in 10 similar orders are."}` : "<strong>No range given.</strong>"}</p></div>
    <div class="body">${notes.length ? `<ul class="notes">${notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
      ${model ? `<h3>Why ${Math.round(d.eta_minutes)} minutes?</h3><ul class="why${full ? "" : " wait"}">${whyHtml || "<li>Working out the reasons</li>"}</ul>
      <div class="legend"><span><i class="up"></i>Adds time</span><span><i class="us"></i>Saves time</span></div>` : "<p>The model is not available, so this is the usual time for this level of traffic.</p>"}</div>`;
  if (!$("how").hidden) steps.redraw();
}

/* ---------- what if: one detail, every value ---------- */
const range = (a, b, step = 1) => Array.from({ length: Math.round((b - a) / step) + 1 }, (_, i) => +(a + i * step).toFixed(2));
const RULES = "A real rider would not change this suddenly. This public dataset was partly generated from rules, and the model learned them.";
const FACTORS = {
  distance: { name: "Distance", xs: range(1, 27), set: v => atKm({ ...S, noshop: false }, v), now: s => distance(s), fmt: v => `${+v.toFixed(1)} km`, ticks: [1, 5, 10, 15, 21, 27], note: () => "Past 21 km the line goes flat. The model never saw a longer trip, so it can't know that one takes longer." },
  time: { name: "Order time", xs: range(0, 23).map(h => h * 60), set: v => ({ ...S, time: v, clock: null }), now: s => s.time, fmt: nice, ticks: [0, 360, 720, 1080, 1380], note: () => S.traffic ? `Traffic is held at ${S.traffic.toLowerCase()} here. On a real day it would change with the hour.` : "" },
  traffic: { name: "Traffic", seg: "traffic" }, weather: { name: "Weather", seg: "weather" },
  rating: { name: "Rider rating", xs: range(2.5, 5, .1), set: v => ({ ...S, rating: v, norider: false }), now: s => s.norider ? null : s.rating, fmt: v => v.toFixed(1), ticks: [2.5, 3, 3.5, 4, 4.5, 5], note: j => j >= 2 ? RULES : "" },
  age: { name: "Rider age", xs: range(20, 39), set: v => ({ ...S, age: v, norider: false }), now: s => s.norider ? null : s.age, fmt: v => String(v), ticks: [20, 25, 30, 35, 39], note: j => j >= 2 ? RULES : "" },
  multi: { name: "Other orders", seg: "multi" }, vehicle: { name: "Vehicle condition", seg: "vehicle" }, festival: { name: "Festival", seg: "festival" },
};
let factor = "distance", swept = {}, sweepSeq = 0;
async function sweep() {
  const f = FACTORS[factor], xs = f.seg ? SEG[f.seg][1].map(o => o[0]) : f.xs, make = f.seg ? v => ({ ...S, [f.seg]: v }) : f.set;
  const bodies = xs.map(v => bodyOf(make(v))), key = factor + JSON.stringify(bodies), id = ++sweepSeq;
  if (key !== swept.key) {
    $("sweep").classList.add("busy");
    let r; try { r = await post("/v2/predict/batch?explain=false", bodies); } catch { r = { status: 0 }; }
    if (id !== sweepSeq) return;
    $("sweep").classList.remove("busy");
    if (r.status !== 200) { swept = {}; $("sweep").innerHTML = `<p>${r.status === 429 ? RATE : r.status === 422 ? "This order is refused as it stands. Fix it above, or pick the detail that is wrong." : "The server did not answer."}</p>`; return; }
    swept = { key, factor, xs, make, rows: r.json };
  }
  (f.seg ? drawOptions : drawLine)(f);
}
function learned(lines) { return `<div class="learn">${lines.filter(Boolean).map(l => `<p>${l}</p>`).join("")}</div>`; }
function drawOptions(f) {
  const held = $("sweep").contains(document.activeElement) && document.activeElement.dataset.i;
  const { xs, make, rows } = swept, top = Math.max(...rows.map(r => r.eta_minutes)), t = v => label(f.seg, v),
    full = v => ({ multi: `${v || "No"} other order${v === 1 ? "" : "s"}`, vehicle: `Condition ${v}`, festival: v === "Yes" ? "A festival day" : "A normal day" })[f.seg] || t(v);
  const known = xs.map((v, i) => [full(v), rows[i]]).filter((_, i) => xs[i] !== null).sort((a, b) => a[1].eta_minutes - b[1].eta_minutes), lo = known[0], hi = known.at(-1), gap = hi[1].eta_minutes - lo[1].eta_minutes;
  const w = r => r.eta_range_80 ? r.eta_range_80[1] - r.eta_range_80[0] : 0, u = xs.indexOf(null), avg = known.reduce((s, k) => s + w(k[1]), 0) / known.length;
  $("sweep").innerHTML = `<div class="opts plot" role="group" aria-label="${f.name}: estimated minutes for each value">${xs.map((v, i) => `<button type="button" data-i="${i}" aria-pressed="${S[f.seg] === v}"><span>${t(v)}</span><span class="b"><i style="--v:${rows[i].eta_minutes / top}"></i>${rows[i].eta_minutes.toFixed(1)} min</span></button>`).join("")}</div>` +
    learned([gap < 1 ? "<strong>This detail makes almost no difference</strong> to this order." : `<strong>${lo[0]}</strong> is the fastest and <strong>${hi[0][0].toLowerCase() + hi[0].slice(1)}</strong> the slowest, ${gap.toFixed(1)} minutes apart.`,
      u >= 0 && w(rows[u]) > avg + 1 ? `When it is <strong>not known</strong>, the likely range grows from about ${avg.toFixed(0)} to ${w(rows[u]).toFixed(0)} minutes wide. The model is saying it is less sure.` : "",
      `Bars show the estimate in minutes. The selected value is green.`]);
  $("sweep").querySelectorAll("button").forEach(b => b.onclick = () => { const n = make(xs[+b.dataset.i]); change(n); });
  if (held) $("sweep").querySelector(`[data-i="${held}"]`)?.focus({ preventScroll: true });
}
function drawLine(f) {
  const { xs, make, rows } = swept, small = innerWidth < 620, W = small ? 400 : 760, H = 330, L = 34 + (small ? 0 : 12), B = 288, T = 16, a = xs[0], z = xs.at(-1);
  const lows = rows.map(r => (r.eta_range_80 || [r.eta_minutes])[0]), highs = rows.map(r => (r.eta_range_80 || [0, r.eta_minutes])[1]);
  const y0 = Math.floor(Math.min(...lows) / 10) * 10, y1 = Math.ceil(Math.max(...highs) / 10) * 10;
  const X = v => L + (v - a) / (z - a) * (W - L - 18), Y = v => B - (v - y0) / (y1 - y0) * (B - T);
  const inside = xs.map((v, i) => i).filter(i => rows[i].eta_range_80);
  const band = inside.length ? "M" + inside.map(i => `${X(xs[i])} ${Y(rows[i].eta_range_80[1])}`).join("L") + "L" + inside.slice().reverse().map(i => `${X(xs[i])} ${Y(rows[i].eta_range_80[0])}`).join("L") + "Z" : "";
  const etas = rows.map(r => r.eta_minutes), min = etas.indexOf(Math.min(...etas)), max = etas.indexOf(Math.max(...etas));
  let j = 1; for (let i = 1; i < etas.length; i++) if (Math.abs(etas[i] - etas[i - 1]) > Math.abs(etas[j] - etas[j - 1])) j = i;
  const jump = etas[j] - etas[j - 1], now = factor === "distance" && S.noshop ? null : f.now(S), ticks = []; for (let v = y0; v <= y1; v += 10) ticks.push(v);
  $("sweep").innerHTML = `<div class="plot"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${f.name}: estimate runs from ${etas[min].toFixed(0)} to ${etas[max].toFixed(0)} minutes">
    ${factor === "distance" ? `<rect x="${X(21)}" y="${T}" width="${X(27) - X(21)}" height="${B - T}" fill="var(--warm-wash)"/><text x="${X(24)}" y="${B - 12}" text-anchor="middle">No data here</text>` : ""}
    ${ticks.map(v => `<line x1="${L}" x2="${W - 18}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${L - 9}" y="${Y(v) + 5}" text-anchor="end">${v}</text>`).join("")}
    ${f.ticks.map((v, i) => small && i % 2 && i < f.ticks.length - 1 ? "" : `<text x="${X(v)}" y="${H - 18}" text-anchor="${i === f.ticks.length - 1 ? "end" : i ? "middle" : "start"}">${f.fmt(v)}</text>`).join("")}
    <path d="${band}" fill="#cfe8df"/><path d="M${xs.map((v, i) => `${X(v)} ${Y(etas[i])}`).join("L")}" fill="none" stroke="var(--go)" stroke-width="2.500" stroke-linejoin="round"/>
    <g id="cross" visibility="hidden"><line y1="${T}" y2="${B}" stroke="var(--ink2)" stroke-dasharray="3 3"/><circle r="5" fill="#fff" stroke="var(--go)" stroke-width="2.500"/></g>
    ${now === null || !shown ? "" : `<g pointer-events="none"><line x1="${X(now)}" x2="${X(now)}" y1="${T}" y2="${B}" stroke="var(--ink)" stroke-width="1.200"/><circle cx="${X(now)}" cy="${Y(shown.eta)}" r="7" fill="var(--ink)" stroke="#fff" stroke-width="2"/><text class="v" x="${X(now) + (X(now) > W - 110 ? -11 : 11)}" y="${T + 13}" text-anchor="${X(now) > W - 110 ? "end" : "start"}">Your order</text></g>`}</svg>
    <div class="legend"><span><i class="us"></i>Estimate, minutes</span><span><i class="rng"></i>Likely range (8 in 10 orders)</span></div>
    <details><summary>Show as a table</summary><div class="scroll"><table class="nums"><tr><th>${f.name}</th><th>Estimate</th><th>Likely range</th></tr>${xs.map((v, i) => `<tr><td>${f.fmt(v)}</td><td>${etas[i].toFixed(1)} min</td><td>${rows[i].eta_range_80 ? rows[i].eta_range_80.map(q => q.toFixed(1)).join(" to ") : "none"}</td></tr>`).join("")}</table></div></details></div>` +
    learned([`For this order the estimate goes from <strong>${etas[min].toFixed(0)}</strong> to <strong>${etas[max].toFixed(0)} minutes</strong>.`,
      Math.abs(jump) >= 1 ? `The biggest step is between <strong>${f.fmt(xs[j - 1])}</strong> and <strong>${f.fmt(xs[j])}</strong>: ${signed(jump)} min.` : "There is no sudden step anywhere.", f.note(Math.abs(jump))]);
  const svg = $("sweep").querySelector("svg"), cross = svg.querySelector("#cross"), tip = $("tip");
  const near = e => { const b = svg.getBoundingClientRect(), v = a + ((e.clientX - b.left) / b.width * W - L) / (W - L - 18) * (z - a); return xs.reduce((m, q, i) => Math.abs(q - v) < Math.abs(xs[m] - v) ? i : m, 0); };
  svg.onpointermove = e => {
    const i = near(e), r = rows[i];
    cross.setAttribute("visibility", "visible"); cross.children[0].setAttribute("x1", X(xs[i])); cross.children[0].setAttribute("x2", X(xs[i])); cross.children[1].setAttribute("cx", X(xs[i])); cross.children[1].setAttribute("cy", Y(etas[i]));
    tipAt(e, `<strong>${factor === "age" || factor === "rating" ? f.name + " " : ""}${f.fmt(xs[i])}: ${etas[i].toFixed(1)} min</strong><br>${r.eta_range_80 ? `Likely ${Math.round(r.eta_range_80[0])} to ${Math.round(r.eta_range_80[1])}` : "No range: beyond the data"}`);
  };
  svg.onpointerleave = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
  svg.onclick = e => { tip.hidden = true; change(make(xs[near(e)])); };
}
function tipAt(e, html) { const t = $("tip"); t.hidden = false; t.innerHTML = html; t.style.left = Math.max(8, Math.min(e.clientX + 16, innerWidth - t.offsetWidth - 10)) + "px"; t.style.top = (e.clientY + 18 + t.offsetHeight > innerHeight ? e.clientY - t.offsetHeight - 12 : e.clientY + 18) + "px"; }

/* ---------- a list to pick from, with a panel beside it ---------- */
function guide(id, items) {
  const root = $(id); let i = 0;
  root.innerHTML = `<div class="pick" role="tablist" aria-orientation="vertical">${items.map((t, n) => `<button type="button" role="tab" id="${id}-${n}" aria-controls="${id}-p">${t.q}</button>`).join("")}</div><div class="panel" id="${id}-p" role="tabpanel"></div>`;
  const tabs = [...root.querySelectorAll("[role=tab]")], panel = root.lastElementChild;
  function redraw() {
    tabs.forEach((b, n) => { b.setAttribute("aria-selected", n === i); b.tabIndex = n === i ? 0 : -1; });
    panel.setAttribute("aria-labelledby", `${id}-${i}`);
    panel.innerHTML = items[i].html() + (i < items.length - 1 ? `<div class="nextrow"><button type="button" class="act" data-next>Next: ${items[i + 1].q}</button></div>` : "");
    items[i].wire?.(panel);
    panel.querySelectorAll("[data-go]").forEach(b => b.onclick = () => go(b.dataset.go));
    panel.querySelector("[data-next]")?.addEventListener("click", () => { i++; redraw(); tabs[i].focus({ preventScroll: true }); if (innerWidth < 861) panel.scrollIntoView(); });
    panel.querySelectorAll("[data-tip]").forEach(g => { g.onpointermove = e => tipAt(e, esc(g.dataset.tip)); g.onpointerleave = () => { $("tip").hidden = true; }; });
  }
  tabs.forEach((b, n) => b.onclick = () => { i = n; redraw(); });
  root.firstElementChild.onkeydown = e => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); i = (i + d + items.length) % items.length; redraw(); tabs[i].focus(); } };
  redraw(); return { redraw };
}
/* "traffic" loads an example on the Estimate page; "#age" opens a what-if chart. */
function go(to) {
  tab("try");
  if (to[0] === "#") { pickFactor(to.slice(1)); document.querySelector(".whatif").scrollIntoView(); } else { change({ ...BASE, ...EXAMPLES.hard[+to][1] }, true); scrollTo(0, 0); }
}
const facts = rows => `<table class="facts">${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join("")}</table>`;

/* ---------- how it works ---------- */
const FALLBACK = { Low: 20, Medium: 26, High: 27, Jam: 31 };
const ok = t => `<span class="fine">OK</span>, ${t}`, miss = t => `<span class="miss">Missing</span>, ${t}`;
const STEPS = [
  { q: "1. Check the order", html: () => { const km = distance(S); return `<h2>Check the order</h2><p>Bad data gives bad answers, so every order is checked first. Something <strong>impossible</strong> is refused. Something <strong>missing</strong> is allowed, and the answer carries a warning.</p>
    ${facts([["Order time", S.clock ? `<span class="miss">Refused</span>, ${S.clock} is not a real time` : ok(nice(S.time))], ["Distance", S.noshop ? miss("the restaurant's location was not sent") : km > TRAINED_KM ? `<span class="miss">Unusual</span>, ${km.toFixed(1)} km is past the 21 km the model knows` : ok(`${km.toFixed(1)} km`)],
      ["Traffic", S.traffic ? ok(S.traffic.toLowerCase()) : miss("the likely range will be wider")], ["Weather", S.weather ? ok(label("weather", S.weather).toLowerCase()) : miss("a warning is added")], ["Rider", S.norider ? miss("no rider assigned yet") : ok(`age ${S.age}, rated ${S.rating.toFixed(1)}`)]])}
    <div class="nextrow"><button type="button" class="act" data-go="3">Try an impossible time</button><button type="button" class="act" data-go="0">Try unknown traffic</button></div>`; } },
  { q: "2. Turn it into numbers", html: () => { const km = distance(S), h = Math.floor(S.time / 60), lv = { Low: 0, Medium: 1, High: 2, Jam: 3 }[S.traffic]; return `<h2>Turn it into numbers</h2><p>A model can only read numbers, so the order is turned into 71 of them. Weather, for example, becomes one yes-or-no column for each kind of weather. Here are a few from your order:</p>
    ${facts([["Distance", S.noshop ? "not known" : `<b>${km.toFixed(2)}</b> km, in a straight line between the two locations`], ["Hour", `<b>${h}</b>, part of the day: ${part(S.time).toLowerCase()}`], ["Meal rush?", `<b>${[12, 13, 14, 19, 20, 21, 22].includes(h) ? "1" : "0"}</b> (1 means yes: 12 to 3 pm or 7 to 11 pm)`], ["Traffic level", lv === undefined ? "not known, and a flag column says so" : `<b>${lv}</b> on a scale from 0 (low) to 3 (jam)`], ["Distance × traffic", S.noshop || lv === undefined ? "not known" : `<b>${(km * lv).toFixed(1)}</b>, because a long trip in a jam is worse than either alone`]])}
    <p><strong>Left out on purpose:</strong> the time the rider picked up the food. It is in the dataset, but nobody knows it at checkout. Using it would be cheating.</p>`; } },
  { q: "3. Predict the time", html: () => { const d = shown?.d, r = d?.eta_range_80; return `<h2>Predict the time</h2><p>Three models read those 71 numbers. All three are XGBoost, which adds up the answers of many small decision trees. One gives the estimate. The other two give the low and high ends of the likely range.</p>
    ${facts([["Estimate", d ? `<b>${d.eta_minutes.toFixed(1)}</b> minutes` : "no answer: the order was refused"], ["Low end", r ? `<b>${r[0].toFixed(1)}</b> minutes` : "not given"], ["High end", r ? `<b>${r[1].toFixed(1)}</b> minutes` : "not given"]])}
    <p>Both ends are then moved outward by about half a minute. That correction was measured on orders kept aside, so that 8 in 10 real times land inside the range.</p>
    <div class="nextrow"><button type="button" class="act" data-go="1">See what happens past 21 km</button></div>`; } },
  { q: "4. Explain it", html: () => `<h2>Explain it</h2><p>A method called SHAP splits the estimate into parts: how many minutes each detail added or saved, compared with an average order. The parts add up to the estimate.</p>
    ${shown?.reasons ? `<ul class="why" style="max-width:480px">${waterfall(shown.d, shown.reasons)}</ul>` : "<p>There are no reasons for this order yet.</p>"}
    <p>Working out reasons is the slow part: about 37 ms, against 5 ms for the time alone. So the page shows the time first and adds the reasons a moment later.</p>` },
  { q: "5. If the model fails", html: () => `<h2>If the model fails</h2><p>A checkout page can't be left waiting. If the model breaks, the service still answers with the usual time for that level of traffic, and marks the answer so the failure can be counted.</p>
    ${facts(Object.entries(FALLBACK).map(([t, m]) => [`${t} traffic`, `<b>${m}</b> minutes, give or take 11${S.traffic === t ? ", <span class=\"fine\">your order</span>" : ""}`]))}
    <p>One of the tests damages the model file on purpose and checks that an answer still comes back.</p>` },
];

/* ---------- results ---------- */
const bars = (rows, max, unit, dp = 0) => `<div class="bars">${rows.map(([l, v, us]) => `<span>${l}</span><span class="b${us ? " us" : ""}"><i style="--v:${v / max}"></i>${v.toFixed(dp)}${unit}</span>`).join("")}</div>`;
const nums = (head, rows) => `<details><summary>Show as a table</summary><div class="scroll"><table class="nums"><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div></details>`;
const toggle = (n, opts, on) => `<div class="toggle" role="group" aria-label="${n}">${opts.map((o, i) => `<button type="button" data-t="${i}" aria-pressed="${i === on}">${o}</button>`).join("")}</div>`;
const wireToggle = (p, fn) => { const b = [...p.querySelectorAll("[data-t]")]; b.forEach((x, i) => x.onclick = () => { b.forEach(q => q.setAttribute("aria-pressed", q === x)); fn(i); }); };
const REF = "reference, with reasons", FR = "fast, with reasons", FQ = "fast, no reasons";
const speed = (p, c) => data.speed.find(r => r.path === p && r.clients === c);
const pap = m => data.paper.find(r => r.Model.startsWith(m)), mod = m => data.models.find(r => r.Model === m);
const MODELS = [["Linear Regression", "Linear regression"], ["Random Forest", "Random forest"], ["XGBoost (tuned)", "XGBoost (used here)", 1], ["Weighted blend", "XGBoost and forest mixed"]];
const RACE = [["Original code, with reasons", REF], ["Fast path, with reasons", FR, 1], ["Fast path, time only", FQ, 1]];
const accuracy = k => k ? bars(MODELS.map(([m, n, u]) => [n, mod(m).within_5min_pct, u]), 100, "%", 0) : bars(MODELS.map(([m, n, u]) => [n, mod(m).MAE, u]), mod("Linear Regression").MAE, " min", 2);
const LEVELS = ["Low", "Medium", "High", "Jam", "Missing"];
const cx = v => 110 + (v - 40) / 60 * 520, cover = (r, k) => k ? r.cqr_cov_pct : r.split_cov_pct;
function coverage() {
  return `<svg viewBox="0 0 680 262" role="img" aria-label="Share of orders whose real time fell inside the range, by traffic">
    ${[40, 60, 80, 100].map(v => `<line x1="${cx(v)}" x2="${cx(v)}" y1="26" y2="232" stroke="var(--line)"/><text x="${cx(v)}" y="254" text-anchor="middle">${v}%</text>`).join("")}
    <line x1="${cx(80)}" x2="${cx(80)}" y1="26" y2="232" stroke="var(--ink)" stroke-width="1.500" stroke-dasharray="6 4"/><text class="v" x="${cx(80)}" y="16" text-anchor="middle">Goal: 80%</text>
    ${LEVELS.map((l, i) => { const y = 48 + i * 41; return `<g><text class="v" x="0" y="${y + 5}">${l === "Missing" ? "Not known" : l}</text><line x1="110" x2="630" y1="${y}" y2="${y}" stroke="var(--line)"/><circle data-l="${l}" cy="${y}" r="9" stroke="#fff" stroke-width="2"/><text class="v" data-v="${l}" y="${y + 5}"></text></g>`; }).join("")}</svg>`;
}
function drawCoverage(p, k) {
  for (const l of LEVELS) {
    const r = data.coverage.find(c => c.value === l), v = cover(r, k), c = p.querySelector(`[data-l=${l}]`), t = p.querySelector(`[data-v=${l}]`);
    c.style.cx = `${cx(v)}px`; c.setAttribute("cx", cx(v)); c.style.fill = Math.abs(v - 80) > 5 ? "var(--warm)" : "var(--go)";
    const right = v >= 80 || v < 60; t.setAttribute("x", cx(v) + (right ? 17 : -17)); t.setAttribute("text-anchor", right ? "start" : "end"); t.textContent = `${v}%`;
  }
  p.querySelector("#covSay").innerHTML = k ? "Now each order gets its own width: narrow when it is easy, wide when it is hard. <strong>Every traffic group is close to the goal.</strong>" : "Every order gets the same width. The average is 79.7%, which looks perfect, but when traffic is not known <strong>more than half the orders miss the range</strong>.";
}
function ageSteps() {
  const p = data.age_steps, x = a => 40 + (a - 20) / 19 * 610, y = v => 196 - (v - 20) / 12 * 172, line = q => q.map(([a, v], i) => `${i ? "L" : "M"}${x(a)} ${y(v)}`).join("");
  return `<svg viewBox="0 0 680 232" role="img" aria-label="Average delivery time by rider age: flat near 23 minutes to age 29, then near 29.5 from age 30">
    ${[20, 24, 28, 32].map(v => `<line x1="40" x2="650" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="30" y="${y(v) + 5}" text-anchor="end">${v}</text>`).join("")}${[20, 25, 30, 35, 39].map(a => `<text x="${x(a)}" y="224" text-anchor="middle">${a}</text>`).join("")}
    <path d="${line(p.filter(q => q[0] < 30))}" fill="none" stroke="var(--go)" stroke-width="2.500"/><path d="${line(p.filter(q => q[0] >= 30))}" fill="none" stroke="var(--go)" stroke-width="2.500"/>
    ${p.map(([a, v]) => `<g data-tip="Age ${a}: ${v.toFixed(1)} minutes on average"><rect x="${x(a) - 15}" y="14" width="30" height="186" fill="transparent"/><circle cx="${x(a)}" cy="${y(v)}" r="4.500" fill="var(--go)" stroke="#fff" stroke-width="2"/></g>`).join("")}
    <text class="v" x="${x(24.5)}" y="${y(23) - 16}" text-anchor="middle">about 23 min</text><text class="v" x="${x(34.5)}" y="${y(29.5) + 30}" text-anchor="middle">about 29.5 min</text></svg>`;
}
const RESULTS = [
  { q: "How accurate is it?", html: () => `<h2>Off by about 3 minutes on average</h2><p>The model learned from earlier orders and was tested on 9,446 later ones it had never seen. ${Math.round(mod("XGBoost (tuned)").within_5min_pct)} in 100 estimates were within 5 minutes of the real time.</p>
      <div class="fig">${toggle("Measure", ["Average error", "Within 5 minutes"], 0)}<div id="acc">${accuracy(0)}</div><p class="small" id="accSay">Shorter is better.</p></div>
      <p>Mixing two models scores slightly better, by ${(mod("XGBoost (tuned)").MAE - mod("Weighted blend").MAE).toFixed(3)} minutes. That is half a second on an estimate shown in whole minutes, and it would mean running and explaining a second, slower model on every order. So it was turned down.</p>`,
    wire: p => wireToggle(p, k => { p.querySelector("#acc").innerHTML = accuracy(k); p.querySelector("#accSay").textContent = k ? "Longer is better." : "Shorter is better."; }) },
  { q: "Is it fast?", html: () => `<h2>An estimate in about 5 milliseconds</h2><p>The models were always quick, at about 3 ms. The code around them was slow, so a faster path was written for single orders. It uses the same models.</p>
      <div class="fig"><h3>Time to answer one request</h3><button type="button" class="act go" id="race">Race them, slowed down 40 times</button><div id="track">${bars(RACE.map(([n, k, u]) => [n, speed(k, 1).p50_ms, u]), speed(REF, 1).p50_ms, " ms", 1)}</div></div>
      <p><strong>Faster, but still the same answer?</strong> Yes. On ${data.parity.orders.toLocaleString("en")} orders every estimate was identical. A test fails if the two ever disagree.</p>
      ${nums(["Path", "Users at once", "Requests a second", "Typical ms", "Slowest 1% ms"], data.speed.map(r => [r.path, r.clients, r.requests_per_s, r.p50_ms, r.p99_ms]))}<p class="small">Measured on one 2-core machine. A small host will be slower.</p>`,
    wire: p => { let raf; const b = p.querySelector("#race"), rows = RACE.map(([, k]) => speed(k, 1).p50_ms), els = [...p.querySelectorAll("#track .b")]; b.onclick = () => {
      cancelAnimationFrame(raf); const t0 = performance.now();
      const frame = t => { if (!b.isConnected) return; const ms = Math.max(0, t - t0) / 40; let live = false; els.forEach((e, i) => { const v = Math.min(ms, rows[i]); live ||= v < rows[i]; e.firstChild.style.transition = "none"; e.firstChild.style.setProperty("--v", v / rows[0]); e.lastChild.textContent = `${v.toFixed(1)} ms`; }); if (live) raf = requestAnimationFrame(frame); };
      raf = requestAnimationFrame(frame); }; } },
  { q: "Can I trust the range?", html: () => `<h2>The range holds in every kind of traffic</h2><p>The goal is that 8 in 10 real times fall inside the range. Switch between the two methods to see why the average alone was misleading.</p>
      <div class="fig">${toggle("Method", ["Same width for all", "Width fits the order (used here)"], 0)}<h3>Orders that landed inside their range, by traffic</h3>${coverage()}<p id="covSay"></p>${nums(["Traffic", "Orders", "Same width", "Fits the order"], LEVELS.map(l => data.coverage.find(c => c.value === l)).map(r => [r.value === "Missing" ? "Not known" : r.value, r.n.toLocaleString("en"), r.split_cov_pct + "%", r.cqr_cov_pct + "%"]))}</div>
      <p><strong>Still weak: festival days.</strong> Only ${data.festival.cqr_cov_pct}% of ${data.festival.n} festival orders landed inside their range. The same width for all did better here (${data.festival.split_cov_pct}%). There were few festival orders to learn from, so the page warns you when you pick a festival day.</p>
      <p class="small">The method is called conformalized quantile regression (CQR).</p>`,
    wire: p => { drawCoverage(p, 0); wireToggle(p, k => drawCoverage(p, k)); } },
  { q: "Is it better than published work?", html: () => `<h2>A third less error than a published study</h2><p>A <a href="https://arxiv.org/abs/2503.15177">2025 study</a> used the same dataset. This chart follows the study's own way of testing, which is easier than the one used everywhere else on this page.</p>
      <div class="fig"><h3>Mean squared error (shorter is better)</h3>${bars([["The study's best model", pap("LightGBM (paper").MSE], ["Same model, this project's data work", pap("LightGBM (DeliverIQ").MSE, 1], ["XGBoost, this project's data work", pap("XGBoost").MSE, 1]], pap("LightGBM (paper").MSE, "", 1)}</div>
      <p><strong>The gain came from the data, not the model.</strong> The study's own model improves just as much when it is given the cleaned data and features from this project.</p><p class="small">The study did not publish its exact split, so the method matches but the rows may differ slightly.</p>` },
  { q: "What can't it do?", html: () => `<h2>The dataset is partly made up</h2><p>In this public dataset, deliveries suddenly take 6 minutes longer when the rider turns 30. Nothing in real life works like that. So the score describes this dataset, not real food delivery.</p>
      <div class="fig"><h3>Average delivery minutes by rider age</h3>${ageSteps()}<button type="button" class="act" data-go="#age">See the model repeat this step</button></div>
      <h3>Other limits</h3><ul class="plain"><li>It doesn't know about trips over 21 km. It warns you and gives no range.</li><li>Distance is a straight line, not the road.</li><li>Traffic can be guessed from the clock 97.5% of the time, so here it adds little that is new.</li><li>The data covers only 44 days, and February and March have different cities.</li><li>Live data feeds and updates after checkout are designed in the code's documents, but not built.</li></ul>` },
];

/* ---------- start ---------- */
const TABS = { try: "", how: "#how", eng: "#results" };
let steps;
function tab(name) {
  for (const t in TABS) { const on = t === name; $(t).hidden = !on; $("tab-" + t).setAttribute("aria-selected", on); $("tab-" + t).tabIndex = on ? 0 : -1; }
  $("dock").hidden = name !== "try"; $("tip").hidden = true;
  if (location.hash !== TABS[name]) history.pushState(null, "", location.pathname + TABS[name]);
  if (name === "how") steps.redraw();
}
function pickFactor(f) { factor = f; [...$("factors").children].forEach(b => b.setAttribute("aria-pressed", b.dataset.f === f)); sweep(); }
function wire() {
  $("city").innerHTML = data.cities.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => `<option value="${c.code}">${c.name}</option>`).join("");
  document.querySelectorAll("[data-seg]").forEach(d => { d.innerHTML = seg(d.dataset.seg); });
  for (const k in SEG) document.querySelectorAll(`[name=${k}]`).forEach(i => i.onchange = () => change({ [k]: SEG[k][1][+i.value][0] }));
  document.querySelectorAll("[data-set]").forEach(d => EXAMPLES[d.dataset.set].forEach(([n, p]) => { const b = document.createElement("button"); b.type = "button"; b.textContent = n; b.dataset.key = JSON.stringify({ ...BASE, ...p }); b.onclick = () => change({ ...BASE, ...p }, true); d.append(b); }));
  $("city").onchange = e => change({ city: e.target.value });
  $("km").oninput = e => { dragged = true; const n = atKm(S, +e.target.value); change({ x: n.x, y: n.y }); };
  $("time").oninput = e => change({ time: +e.target.value });
  $("age").oninput = e => change({ age: +e.target.value }); $("rating").oninput = e => change({ rating: +e.target.value });
  $("norider").onchange = e => change({ norider: e.target.checked });
  $("date").onchange = e => { if (e.target.value) change({ date: e.target.value }); };
  $("form").onsubmit = e => e.preventDefault();
  $("undo").onclick = () => { S = history_.pop(); before = null; gesture = null; update(); };
  $("reset").onclick = () => { change({ ...BASE }, true); history_ = []; $("undo").disabled = true; };
  $("factors").innerHTML = Object.entries(FACTORS).map(([k, f]) => `<button type="button" data-f="${k}" aria-pressed="${k === factor}">${f.name}</button>`).join("");
  [...$("factors").children].forEach(b => b.onclick = () => pickFactor(b.dataset.f));
  $("copy").onclick = async e => { try { await navigator.clipboard.writeText(`curl -X POST ${location.origin}/v2/predict -H "Content-Type: application/json" -d '${JSON.stringify(bodyOf(S))}'`); e.target.textContent = "Copied"; } catch { e.target.textContent = "Could not copy"; } setTimeout(() => { e.target.textContent = "Copy as cURL"; }, 1500); };

  const map = $("map"); let drag = false;
  const place = (x, y) => { const d = Math.hypot(x, y), k = d > MAX_KM ? MAX_KM / d : 1; dragged = true; change({ x: x * k, y: y * k }); };
  const point = e => { const b = map.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * 58 - 29, 29 - (e.clientY - b.top) / b.height * 58]; };
  map.onpointerdown = e => { drag = true; map.setPointerCapture(e.pointerId); place(...point(e)); };
  map.onpointermove = e => { if (drag) place(...point(e)); };
  map.onpointerup = map.onpointercancel = () => { drag = false; };
  map.onkeydown = e => { const s = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key]; if (s) { e.preventDefault(); place(S.x + s[0], S.y + s[1]); $("cust").focus(); } };

  for (const t in TABS) $("tab-" + t).onclick = () => tab(t);
  document.querySelector(".tabs").onkeydown = e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { const k = Object.keys(TABS), n = k[(k.findIndex(t => !$(t).hidden) + d + k.length) % k.length]; tab(n); $("tab-" + n).focus(); } };
}
fetch("/static/evidence.json").then(r => r.json()).then(d => {
  data = d; S = { ...BASE }; wire(); steps = guide("steps", STEPS); guide("evidence", RESULTS); update();
  const open = () => tab(Object.keys(TABS).find(t => TABS[t] === location.hash) || "try");
  addEventListener("popstate", open); open();
}).catch(() => { $("answer").innerHTML = `<div class="big warn"><h2>The page did not load fully</h2></div><div class="body"><p>Refresh the page to try again.</p></div>`; });
(function checkHealth() {
  const set = (text, kind) => { $("health").textContent = text; $("health").className = `health ${kind}`; };
  fetch("/health").then(r => r.json()).then(({ status }) => {
    if (status === "starting") { set("Model loading", ""); setTimeout(checkHealth, 3000); }
    else if (status === "ok") set("Model running", "ok");
    else set("Backup answers only", "bad");
  }).catch(() => set("Offline", "bad"));
})();
