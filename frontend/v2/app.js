"use strict";
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const TRAINED_KM = 21, VIEW = 30, MAX_KM = 29, R = 6371.0088, rad = Math.PI / 180;
let data, city, rest = 0, pos = { x: 9.75, y: 10.01 }, override = {}, seq = 0;

/* ---------- geography: kilometres around the restaurant ---------- */
const here = () => city.restaurants[rest];
const kmPerLon = lat => 111.195 * Math.cos(lat * rad);
const toKm = (lat, lon) => ({ x: (lon - here()[1]) * kmPerLon(here()[0]), y: (lat - here()[0]) * 111.195 });
const customer = () => [here()[0] + pos.y / 111.195, here()[1] + pos.x / kmPerLon(here()[0])];
function distance() {
  const [a, b] = here(), [c, d] = customer();
  const h = Math.sin((c - a) * rad / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin((d - b) * rad / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function place(x, y) {
  const d = Math.hypot(x, y), k = d > MAX_KM ? MAX_KM / d : 1;
  pos = { x: x * k, y: y * k };
}

function drawMap() {
  const km = distance(), unknown = override.restaurant, far = !unknown && km > TRAINED_KM;
  $("km").textContent = unknown ? "Distance unknown" : `${km.toFixed(1)} km`;
  const others = city.restaurants.map((r, i) => ({ i, ...toKm(...r) })).filter(p => p.i !== rest && Math.max(Math.abs(p.x), Math.abs(p.y)) < VIEW - 1);
  const train = data.training_offsets_deg.map(o => `<line class="train" x1="${o * kmPerLon(here()[0]) - .45}" x2="${o * kmPerLon(here()[0]) + .45}" y1="${-o * 111.195 - .45}" y2="${-o * 111.195 + .45}"/>`).join("");
  $("map").innerHTML = `<rect class="beyond" x="-30" y="-30" width="60" height="60" rx="1"/>` + (unknown ? "" :
    `<circle class="trained" r="${TRAINED_KM}"/><circle class="ring" r="5"/><circle class="ring" r="10"/><circle class="ring" r="15"/>
     <text x=".5" y="4.5">5 km</text><text x=".5" y="9.5">10</text><text x=".5" y="14.5">15</text>
     <text y="23.4" text-anchor="middle">Beyond 21 km the model has no data</text>${train}`) +
    others.map(p => `<circle class="rest" data-i="${p.i}" cx="${p.x}" cy="${-p.y}" r=".7"><title>Restaurant ${p.i + 1}</title></circle>`).join("") +
    `<g class="${far ? "far" : ""}">${unknown ? "" : `<line class="route" x2="${pos.x}" y2="${-pos.y}"/><rect class="here" x="-1.1" y="-1.1" width="2.2" height="2.2" rx=".4"/>`}
     <circle class="cust" id="cust" tabindex="0" role="slider" aria-label="Customer" aria-valuemin="0" aria-valuemax="${MAX_KM}" aria-valuenow="${km.toFixed(1)}" aria-valuetext="${km.toFixed(1)} kilometres from the restaurant" cx="${pos.x}" cy="${-pos.y}" r="1.5"/></g>`;
}

/* ---------- request ---------- */
const val = id => $(id).value === "" ? null : $(id).value;
const num = id => $(id).value === "" ? null : Number($(id).value);
const clock = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function order() {
  const [dlat, dlon] = customer(), [y, m, d] = ($("date").value || "2022-03-25").split("-");
  return {
    restaurant_latitude: override.restaurant ? 0 : here()[0], restaurant_longitude: override.restaurant ? 0 : here()[1],
    delivery_latitude: +dlat.toFixed(6), delivery_longitude: +dlon.toFixed(6),
    order_date: `${d}-${m}-${y}`, time_ordered: override.time || clock(+$("time").value), city_code: city.code,
    delivery_person_age: num("age"), delivery_person_rating: num("rating"), vehicle_condition: num("vehicle"),
    multiple_deliveries: num("multi"), weather_conditions: val("weather"), road_traffic_density: val("traffic"),
    festival: $("festival").value,
  };
}
async function call(body, explain) {
  const t0 = performance.now();
  const r = await fetch(`/v2/predict?explain=${explain}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})), ms: performance.now() - t0 };
}

/* The ETA is asked for first and shown at once. The reasons cost about seven
   times more, so they are asked for only when the input has settled. */
let last = 0, timer, settle;
function update() {
  drawMap();
  $("timeOut").textContent = override.time || clock(+$("time").value);
  clearTimeout(timer); clearTimeout(settle);
  const wait = Math.max(0, 220 - (Date.now() - last));
  timer = setTimeout(async () => {
    last = Date.now();
    const id = ++seq, body = order();
    try {
      const quick = await call(body, false);
      if (id !== seq) return;
      show(quick, null, body);
      if (quick.status !== 200 || quick.json.source !== "model") return;
      settle = setTimeout(async () => {
        try { const full = await call(body, true); if (id === seq && full.status === 200) show(quick, full, body); } catch { /* the ETA is already shown */ }
      }, 250);
    } catch {
      if (id === seq) $("answer").innerHTML = `<h2>The API did not answer</h2><p>It may be waking up. Free hosting sleeps when idle and needs up to a minute.</p>`;
    }
  }, wait);
}

/* ---------- answer ---------- */
const at = m => Math.max(0, Math.min(100, m / 60 * 100));
function show(quick, full, body) {
  const d = quick.json;
  $("raw").textContent = `POST /v2/predict\n${JSON.stringify(body, null, 2)}\n\n${quick.status}\n${JSON.stringify((full || quick).json, null, 2)}`;
  if (quick.status === 429) { $("answer").innerHTML = `<h2>Too many requests</h2><p>This demo limits each visitor. Wait a minute and try again.</p>`; return; }
  if (quick.status !== 200) {
    const why = Array.isArray(d.detail) ? d.detail.map(e => e.msg.replace("Value error, ", "")).join("; ") : d.detail || "unknown error";
    $("answer").innerHTML = `<h2>The API refused this order</h2><p>${esc(why)}.</p><p class="sub">Impossible values are rejected before they reach the model (HTTP ${quick.status}). Missing values are accepted, with a warning.</p>`;
    return;
  }
  const r = d.eta_range_80, avg = d.baseline_minutes, model = d.source === "model";
  const reasons = full ? full.json.top_reasons : null, big = Math.max(5, ...(reasons || []).map(x => Math.abs(x.minutes)));
  $("answer").innerHTML = `
    <div class="eta"><b>${Math.round(d.eta_minutes)}</b><span>minutes</span></div>
    <p class="said">${r ? `About 8 in 10 similar orders take <strong>${Math.round(r[0])} to ${Math.round(r[1])} minutes</strong>.` : `<strong>No range given.</strong> The model never saw a delivery this long.`}</p>
    <div class="scale${r ? "" : " far"}" aria-hidden="true"><div class="track"></div>${r ? `<div class="band" style="left:${at(r[0])}%;width:${at(r[1]) - at(r[0])}%"></div>` : ""}
      <div class="avg" style="left:${at(avg)}%"></div><div class="tick" style="left:${at(d.eta_minutes)}%"></div>
      <small style="left:0">0</small><small style="left:${at(avg)}%">average ${Math.round(avg)}</small><small class="end" style="left:100%">60 min</small></div>
    <p class="sub">${model ? "What moves it away from the average order" : "The model is unavailable, so this is the usual time for this traffic level."}</p>
    ${model ? `<ul class="why">${reasons ? reasons.map(x => { const w = Math.abs(x.minutes) / big * 50; return `<li><span>${esc(x.factor)}</span><span class="bar"><i class="${x.minutes < 0 ? "less" : ""}" style="left:${x.minutes < 0 ? 50 - w : 50}%;width:${w}%"></i></span><span class="n">${x.minutes > 0 ? "+" : x.minutes < 0 ? "−" : ""}${Math.abs(x.minutes).toFixed(1)} min</span></li>`; }).join("") : "<li>…</li><li>&nbsp;</li><li>&nbsp;</li>"}</ul>` : ""}
    ${d.warnings.length ? `<ul class="notes">${d.warnings.map(w => `<li>${esc(w[0].toUpperCase() + w.slice(1))}.</li>`).join("")}</ul>` : ""}
    <p class="timing">Server time: ETA ${d.latency_ms.toFixed(1)} ms${full ? `, with reasons ${full.json.latency_ms.toFixed(1)} ms` : ""}. Answered by the ${model ? "model" : "fallback"}.</p>`;
}

/* ---------- controls ---------- */
const BASE = { city: "BANG", km: 14, time: 1185, traffic: "Jam", weather: "Cloudy", multi: "1", vehicle: "2", age: "27", rating: "4.7", date: "2022-03-25", festival: "No" };
const SCENARIOS = [
  ["Friday rush", {}], ["Quiet morning", { km: 3, time: 570, traffic: "Low", weather: "Sunny", multi: "0" }],
  ["Traffic unknown", { traffic: "" }], ["Too far", { km: 26 }],
  ["Restaurant location missing", { restaurant: true }], ["Impossible time", { clock: "99:99" }],
];
function apply(i) {
  const s = { ...BASE, ...SCENARIOS[i][1] };
  city = data.cities.find(c => c.code === s.city); $("city").value = s.city; rest = 0;
  place(s.km * .698, s.km * .716);
  for (const k of ["time", "traffic", "weather", "multi", "vehicle", "age", "rating", "date", "festival"]) $(k).value = s[k];
  override = { restaurant: s.restaurant, time: s.clock };
  [...$("scenarios").children].forEach((b, j) => b.setAttribute("aria-pressed", i === j));
  update();
}
function touched(keepRestaurant) {
  override = keepRestaurant ? { restaurant: override.restaurant } : {};
  [...$("scenarios").children].forEach(b => b.setAttribute("aria-pressed", false));
  update();
}
function controls() {
  $("city").innerHTML = data.cities.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => `<option value="${c.code}">${c.name}</option>`).join("");
  $("scenarios").innerHTML = SCENARIOS.map(([n]) => `<button type="button">${n}</button>`).join("");
  [...$("scenarios").children].forEach((b, i) => b.onclick = () => apply(i));
  $("city").onchange = e => { city = data.cities.find(c => c.code === e.target.value); rest = 0; touched(); };
  $("form").addEventListener("input", () => touched(true));
  $("form").addEventListener("submit", e => e.preventDefault());
  const map = $("map"); let drag = false;
  const point = e => { const b = map.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * 60 - 30, 30 - (e.clientY - b.top) / b.height * 60]; };
  map.addEventListener("pointerdown", e => {
    const i = e.target.dataset.i;
    if (i !== undefined) { rest = +i; touched(); return; }
    drag = true; map.setPointerCapture(e.pointerId); place(...point(e)); touched();
  });
  map.addEventListener("pointermove", e => { if (drag) { place(...point(e)); touched(); } });
  map.addEventListener("pointerup", () => { drag = false; });
  map.addEventListener("pointercancel", () => { drag = false; });
  map.addEventListener("keydown", e => {
    const s = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!s) return;
    e.preventDefault(); place(pos.x + s[0], pos.y + s[1]); touched(); $("cust").focus();
  });
}

/* ---------- engineering view ---------- */
const bars = (rows, max, unit, dp = 0) => `<div class="bars">${rows.map(([label, v, us]) => `<span>${label}</span><span class="b${us ? " us" : ""}"><i style="width:${v / max * 72}%"></i>${v.toFixed(dp)}${unit}</span>`).join("")}</div>`;
const table = (head, rows) => `<details><summary>Show the table</summary><div class="scroll"><table><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div></details>`;
const block = (title, text, figs) => `<section class="case"><div><h2>${title}</h2>${text}</div><div>${figs.map(([h, f]) => `<div class="fig"><h3>${h}</h3>${f}</div>`).join("")}</div></section>`;

function coverage() {
  const order = ["Low", "Medium", "High", "Jam", "Missing"], rows = order.map(o => data.coverage.find(c => c.value === o));
  const x = v => 100 + (v - 40) / 60 * 460;
  return `<div class="legend"><span><i></i>Same width for every order</span><span><i class="us"></i>Adaptive width (served)</span></div>
  <svg viewBox="0 0 580 232" role="img" aria-label="Share of orders inside the 80 percent range by traffic level">
  ${[40, 60, 80, 100].map(v => `<line x1="${x(v)}" x2="${x(v)}" y1="14" y2="206" stroke="var(--line)"/><text x="${x(v)}" y="226" text-anchor="middle">${v}%</text>`).join("")}
  <line x1="${x(80)}" x2="${x(80)}" y1="14" y2="206" stroke="var(--ink2)" stroke-width="1.5" stroke-dasharray="6 4"/><text x="${x(80)}" y="8" text-anchor="middle">target 80%</text>
  ${rows.map((r, i) => { const y = 32 + i * 39, n = r.value === "Missing" ? "Unknown" : r.value; return `<g class="hov" data-tip="${n} traffic, ${r.n.toLocaleString()} orders: ${r.split_cov_pct}% with a fixed width, ${r.cqr_cov_pct}% adaptive">
    <rect x="0" y="${y - 19}" width="580" height="38" fill="transparent"/><text class="v" x="0" y="${y + 5}">${n}</text>
    <line x1="${x(r.split_cov_pct)}" x2="${x(r.cqr_cov_pct)}" y1="${y}" y2="${y}" stroke="var(--line2)" stroke-width="2"/>
    <circle cx="${x(r.split_cov_pct)}" cy="${y}" r="6.5" fill="var(--other)" stroke="var(--ground)" stroke-width="2"/><circle cx="${x(r.cqr_cov_pct)}" cy="${y}" r="6.5" fill="var(--go)" stroke="var(--ground)" stroke-width="2"/>
    ${r.value === "Missing" ? `<text class="v" x="${x(r.split_cov_pct)}" y="${y - 12}" text-anchor="middle">47%</text>` : ""}</g>`; }).join("")}</svg>`
    + table(["Traffic", "Orders", "Fixed width", "Adaptive"], rows.map(r => [r.value === "Missing" ? "Unknown" : r.value, r.n.toLocaleString(), r.split_cov_pct + "%", r.cqr_cov_pct + "%"]));
}
function ageSteps() {
  const p = data.age_steps, x = a => 36 + (a - 20) / 19 * 520, y = v => 170 - (v - 20) / 12 * 150;
  const line = q => q.map(([a, v], i) => `${i ? "L" : "M"}${x(a)} ${y(v)}`).join("");
  return `<svg viewBox="0 0 580 204" role="img" aria-label="Average delivery time by rider age, flat near 23 minutes to age 29 and near 29.5 from age 30">
  ${[20, 24, 28, 32].map(v => `<line x1="36" x2="556" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="28" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("")}
  ${[20, 25, 30, 35, 39].map(a => `<text x="${x(a)}" y="194" text-anchor="middle">${a}</text>`).join("")}
  <path d="${line(p.filter(q => q[0] < 30))}" fill="none" stroke="var(--go)" stroke-width="2"/><path d="${line(p.filter(q => q[0] >= 30))}" fill="none" stroke="var(--go)" stroke-width="2"/>
  ${p.map(([a, v]) => `<g class="hov" data-tip="Age ${a}: ${v.toFixed(1)} minutes on average"><rect x="${x(a) - 13}" y="10" width="26" height="165" fill="transparent"/><circle cx="${x(a)}" cy="${y(v)}" r="4" fill="var(--go)" stroke="var(--ground)" stroke-width="2"/></g>`).join("")}
  <text class="v" x="${x(24.5)}" y="${y(23) + 26}" text-anchor="middle">about 23 min</text><text class="v" x="${x(34.5)}" y="${y(29.5) - 14}" text-anchor="middle">about 29.5 min</text></svg>`
    + table(["Rider age", "Average minutes"], p.map(([a, v]) => [a, v.toFixed(2)]));
}
function engineering() {
  const s = (p, c) => data.speed.find(r => r.path === p && r.clients === c), REF = "reference, with reasons", FR = "fast, with reasons", FQ = "fast, no reasons";
  const speedRows = [["Original, ETA and reasons", REF], ["Fast path, ETA and reasons", FR, 1], ["Fast path, ETA only", FQ, 1]];
  const pap = m => data.paper.find(r => r.Model.startsWith(m)), mod = m => data.models.find(r => r.Model === m), P = data.parity;
  const gain = (mod("XGBoost (tuned)").MAE - mod("Weighted blend").MAE);
  $("evidence").innerHTML = [
    block("The models were fast. The code around them was not.", `
      <p>Profiling one request showed the three XGBoost models need about 3 ms. The rest went into building one-row tables and calculating reasons.</p>
      <p>A second path prepares single orders with plain NumPy and calls the same models. The original stays as the reference, and a test fails if the two disagree.</p>
      <p>Checked on <strong>${P.orders.toLocaleString()} orders</strong>: every ETA identical, every range within ${"0.00001"} minutes, and the same top three reasons on all ${P.orders_checked_for_reasons.toLocaleString()} sampled.</p>`,
      [["Response time, one client (median)", bars(speedRows.map(([l, k, u]) => [l, s(k, 1).p50_ms, u]), s(REF, 1).p50_ms, " ms", 1)],
       ["Requests per second, eight clients", bars(speedRows.map(([l, k, u]) => [l, s(k, 8).requests_per_s, u]), s(FQ, 8).requests_per_s, "") + table(["Path", "Clients", "Requests/s", "p50 ms", "p95 ms", "p99 ms"], data.speed.map(r => [r.path, r.clients, r.requests_per_s, r.p50_ms, r.p95_ms, r.p99_ms])) + `<p class="sub">One server process on a 2-core machine. A small host will be slower.</p>`]]),
    block("The average looked fine. One group was badly served.", `
      <p>A fixed-width range held the right share of orders overall: 79.7% against a target of 80%. For orders with unknown traffic it held only 47%.</p>
      <p>The served method, conformalized quantile regression, widens the range when an order is harder to predict. Every traffic group is now within about 2 points of the target.</p>`,
      [["Orders that landed inside their 80% range", coverage()]]),
    block("Better than published work, because of the data", `
      <p>A <a href="https://arxiv.org/abs/2503.15177">2025 study</a> used this dataset. Under its protocol, which is easier than the one used here, squared error drops by a third.</p>
      <p>The model is not the reason. LightGBM, the study's best model, ties XGBoost on these features. Linear regression has no settings to tune, and it improved too: R² 0.44 to ${pap("Linear Regression").R2.toFixed(2)}.</p>
      <p class="sub">The study's exact split is not published, so this matches its protocol, not its rows.</p>`,
      [["Mean squared error (lower is better)", bars([["Study, LightGBM", 20.59], ["Same model, these features", pap("LightGBM (DeliverIQ").MSE, 1], ["XGBoost, these features", pap("XGBoost").MSE, 1]], 20.59, "", 1)]]),
    block("A better score that was turned down", `
      <p>Blending XGBoost with a random forest lowers the error by ${gain.toFixed(3)} minutes. That is real, but it is half a second on an ETA shown in whole minutes.</p>
      <p>It would also mean serving and explaining a second, slower model on every order. The single model is served.</p>`,
      [["Average error on nine later days it never trained on", bars(data.models.filter(m => !/v1|Stacked/.test(m.Model)).map(m => [m.Model.replace("XGBoost (tuned)", "XGBoost (served)").replace("Weighted blend", "XGBoost + forest blend"), m.MAE, /tuned/.test(m.Model)]), mod("Linear Regression").MAE, " min", 2)]]),
    block("What these results do not show", `
      <p>The public dataset is partly generated. Average delivery time jumps by 6 minutes between riders aged 29 and 30, and is flat on either side. No real process does that.</p>
      <p>So the score describes this benchmark, not food delivery. The methods carry over; the number does not.</p>`,
      [["Average delivery time by rider age, minutes", ageSteps()], ["Known limits", `<ul class="plain"><li>Traffic can be guessed from the clock 97.5% of the time, so it is not a live signal here.</li><li>Every training customer sits north-east of the restaurant, at one of 12 fixed distances.</li><li>Distances are straight lines, and the longest is 21 km. Beyond that the API warns and gives no range.</li><li>The data covers 44 days. February and March have different cities.</li><li>Streaming features, a feature store and later-stage ETAs are designed in the repository, not built.</li></ul>`]]),
  ].join("");
  const tip = $("tip");
  document.querySelectorAll(".hov").forEach(g => {
    g.addEventListener("pointermove", e => { tip.hidden = false; tip.textContent = g.dataset.tip; tip.style.left = Math.min(e.clientX + 14, innerWidth - 270) + "px"; tip.style.top = e.clientY + 16 + "px"; });
    g.addEventListener("pointerleave", () => { tip.hidden = true; });
  });
}

/* ---------- start ---------- */
function tab(name) {
  for (const t of ["try", "eng"]) { const on = t === name; $(t).hidden = !on; $("tab-" + t).setAttribute("aria-selected", on); $("tab-" + t).tabIndex = on ? 0 : -1; }
}
for (const t of ["try", "eng"]) $("tab-" + t).onclick = () => { history.replaceState(null, "", t === "eng" ? "#engineering" : "/"); tab(t); };
document.querySelector(".tabs").addEventListener("keydown", e => { if (/Arrow(Left|Right)/.test(e.key)) { const n = $("try").hidden ? "tab-try" : "tab-eng"; $(n).click(); $(n).focus(); } });
fetch("/static/evidence.json").then(r => r.json()).then(d => { data = d; controls(); engineering(); apply(0); if (location.hash === "#engineering") tab("eng"); });
fetch("/health").then(r => r.json()).then(h => { $("health").textContent = h.status === "ok" ? "Model running" : "Fallback only"; $("health").className = "health " + (h.status === "ok" ? "ok" : "bad"); }).catch(() => { $("health").textContent = "API offline"; $("health").className = "health bad"; });
