/*
 * "Mesas e lugares": the seating editor, from the rsvpeventapp (apps/rsvp/public/seating.js).
 * Served as /seating.js; the page is src/pages/dashboard/mesas.astro and the plan is saved by src/pages/api/admin/mesas.ts.
 *
 * The room is an SVG in metres. The organizer shapes it by dragging corners (dragging a "+" on a wall adds a corner;
 * a double click, or two taps, on a corner removes it: corners open no card, the plan's legend says how),
 * adds tables and fixed pieces, and drags guests from the list onto seats: one person, or a whole household at once.
 * Seated guests can be dragged to another seat (swapping with whoever is there) or back to the list. Without a mouse,
 * tap a guest, then tap a seat. Every change is saved on its own (PUT /api/admin/mesas).
 *
 * The plan's shape and keys are described in src/lib/mesas.ts; tableSize below must match it.
 */
(() => {
  const DATA = JSON.parse(document.getElementById("seat-data").textContent);
  const $ = (id) => document.getElementById(id);
  const svg = $("st-svg"), canvas = $("st-canvas"), NS = "http://www.w3.org/2000/svg";
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const r2 = (n) => Math.round(n * 100) / 100;
  const snap = (n, s = 0.25) => r2(Math.round(n / s) * s);
  const m = (n) => r2(n).toLocaleString("pt-PT") + " m";
  const SEAT_R = 0.24, SEAT_OFF = 0.32;
  const TABLES = DATA.tableKinds, FIXTURES = DATA.fixtureKinds, MAX_SEATS = DATA.limits.seats, MAX_ITEMS = DATA.limits.items;
  const isTable = (k) => k in TABLES;

  /* ---------- State ---------- */
  let plan = DATA.plan, base = DATA.updatedAt;
  let sel = null;        // { kind: "item", id } | { kind: "corner", i }
  let card = null;       // the id of the item whose details card is open (a double click opens it; selecting doesn't)
  let seatsOpen = false; // "Quem se senta aqui", in the card, unfolded
  let pick = null;       // tap-to-seat: { kind: "person" | "household", key }
  let names = false;
  try { names = localStorage.getItem("sv-seat-names") === "1"; } catch (e) {}
  let filter = "todo", query = "";
  const undo = [], redo = [];

  const people = new Map(), households = new Map();
  for (const h of DATA.households) { households.set(h.key, h); for (const p of h.people) people.set(p.key, { ...p, hh: h }); }

  /* ---------- Geometry (tableSize: same formula as src/lib/mesas.ts) ---------- */
  function tableSize(kind, seats, ends) {
    if (kind === "round") { const d = r2(Math.max(0.8, 0.6 + seats * 0.11)); return { w: d, h: d }; }
    if (kind === "head") return { w: r2(Math.max(0.8, seats * 0.6)), h: 0.8 };
    const side = Math.ceil(Math.max(0, seats - (ends ? 2 : 0)) / 2);
    return { w: r2(Math.max(0.8, side * 0.6)), h: 0.8 };
  }
  /** Seat centres around a table, in the table's own coordinates, clockwise from the top left. */
  function seatPos(it) {
    const n = it.seats, out = [];
    if (it.kind === "round") {
      const R = it.w / 2 + SEAT_OFF;
      for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + (i * 2 * Math.PI) / n; out.push([R * Math.cos(a), R * Math.sin(a)]); }
      return out;
    }
    const top = it.kind === "head" ? n : Math.ceil((n - (it.ends ? 2 : 0)) / 2), bot = it.kind === "head" ? 0 : n - (it.ends ? 2 : 0) - top;
    for (let i = 0; i < top; i++) out.push([-it.w / 2 + ((i + 0.5) * it.w) / top, -it.h / 2 - SEAT_OFF]);
    if (it.ends) out.push([it.w / 2 + SEAT_OFF, 0]);
    for (let i = 0; i < bot; i++) out.push([it.w / 2 - ((i + 0.5) * it.w) / bot, it.h / 2 + SEAT_OFF]);
    if (it.ends) out.push([-it.w / 2 - SEAT_OFF, 0]);
    return out;
  }
  /** Half-size of what an item covers, seats included (for the selection frame and fitting the view). */
  function reach(it) {
    if (!isTable(it.kind)) return { hw: it.w / 2, hh: it.h / 2 };
    const s = SEAT_OFF + SEAT_R;
    if (it.kind === "round") return { hw: it.w / 2 + s, hh: it.w / 2 + s };
    if (it.kind === "head") return { hw: it.w / 2, hh: it.h / 2 + s };
    return { hw: it.w / 2 + (it.ends ? s : 0), hh: it.h / 2 + s };
  }
  const rot = (x, y, deg) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
  const tables = () => plan.items.filter((i) => isTable(i.kind));
  const tableName = (it) => it.label || "Mesa " + (tables().indexOf(it) + 1);
  const itemName = (it) => (isTable(it.kind) ? tableName(it) : it.label || FIXTURES[it.kind]);
  const byId = (id) => plan.items.find((i) => i.id === id);
  const newId = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");

  /* ---------- Seats ---------- */
  const seatOf = (guest) => { for (const [s, g] of Object.entries(plan.seats)) if (g === guest) return s; return null; };
  const seatLabel = (seat) => { const [t, n] = seat.split(":"); const it = byId(t); return it ? tableName(it) + " · lugar " + (Number(n) + 1) : ""; };
  const initials = (name) => { const w = String(name).replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean); return ((w[0]?.[0] ?? "?") + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase(); };
  const firstName = (name) => String(name).replace(/\(.*?\)/g, "").trim().split(/\s+/)[0] || "";

  /** Sits a guest at a seat. Whoever was there moves to the guest's old seat (a swap), or back to the list. */
  function seatGuest(guest, seat) {
    const from = seatOf(guest), there = plan.seats[seat];
    if (there === guest) return;
    if (from) delete plan.seats[from];
    plan.seats[seat] = guest;
    if (there) { if (from) plan.seats[from] = there; }
  }
  /** Seats a household together around one table, from `start` on, skipping seats taken by others. */
  function seatHousehold(hhKey, tableId, start = 0) {
    const h = households.get(hhKey), it = byId(tableId);
    if (!h || !it) return;
    const keys = h.people.map((p) => p.key);
    for (const k of keys) { const s = seatOf(k); if (s) delete plan.seats[s]; }
    let placed = 0;
    for (let j = 0; j < it.seats && placed < keys.length; j++) {
      const seat = it.id + ":" + ((start + j) % it.seats);
      if (!plan.seats[seat]) plan.seats[seat] = keys[placed++];
    }
    if (placed < keys.length) toast(`Não cabem todos em ${tableName(it)}: ${keys.length - placed === 1 ? "ficou 1 pessoa" : `ficaram ${keys.length - placed} pessoas`} sem lugar.`);
  }
  /** Dropped on a table but not on a seat: the free seat nearest to where it was dropped. */
  function nearestFree(it, pt) {
    const [lx, ly] = rot(pt[0] - it.x, pt[1] - it.y, -it.r);
    let best = null, bd = Infinity;
    seatPos(it).forEach(([x, y], i) => { const d = (x - lx) ** 2 + (y - ly) ** 2; if (!plan.seats[it.id + ":" + i] && d < bd) { bd = d; best = i; } });
    return best;
  }
  const unseat = (guest) => { const s = seatOf(guest); if (s) delete plan.seats[s]; };
  /** Seats past a table's new size, or of a deleted table, are freed. */
  function trimSeats(it) {
    let n = 0;
    for (const s of Object.keys(plan.seats)) { const [t, i] = s.split(":"); if (t === it.id && (!byId(t) || Number(i) >= it.seats)) { delete plan.seats[s]; n++; } }
    return n;
  }

  /* ---------- Undo and saving ---------- */
  const snapshot = () => JSON.stringify(plan);
  let pendingCheckpoint = null;
  function checkpoint() { undo.push(snapshot()); if (undo.length > 100) undo.shift(); redo.length = 0; syncUndo(); }
  function changed() { render(); scheduleSave(); }
  function restore(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    plan = JSON.parse(from.pop());
    if (sel?.kind === "item" && !byId(sel.id)) sel = null;
    if (sel?.kind === "corner" && sel.i >= plan.room.length) sel = null;
    syncUndo(); changed();
  }
  function syncUndo() { $("st-undo").disabled = !undo.length; $("st-redo").disabled = !redo.length; }

  let saveTimer = null, saving = false, dirty = false, conflict = false;
  const status = (t, cls = "") => { const s = $("st-save"); s.textContent = t; s.className = "st-save " + cls; };
  function scheduleSave() { if (conflict) return; dirty = true; status("Por guardar…"); clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); }
  async function save(keepalive = false) {
    if (saving || !dirty || conflict) return;
    saving = true; dirty = false; status("A guardar…");
    try {
      const r = await fetch(DATA.saveUrl, { method: "PUT", keepalive, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan, base }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409 && j.conflict) {
        conflict = true;
        status("O plano foi alterado noutro sítio (outro separador?). ", "err");
        const b = document.createElement("button"); b.type = "button"; b.className = "st-link"; b.textContent = "Recarregar"; b.onclick = () => location.reload();
        $("st-save").append(b);
        return;
      }
      if (!r.ok) throw new Error(j.error || "");
      base = j.updatedAt;
      status(dirty ? "Por guardar…" : "Guardado", dirty ? "" : "ok");
    } catch (e) {
      dirty = true; status((e && e.message) || "Não foi possível guardar. A tentar outra vez…", "err");
      clearTimeout(saveTimer); saveTimer = setTimeout(save, 4000);
    } finally { saving = false; if (dirty && !conflict) { clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); } }
  }
  addEventListener("pagehide", () => { if (dirty) save(true); });
  addEventListener("beforeunload", (e) => { if (dirty || saving) e.preventDefault(); });

  /* ---------- View (pan and zoom: the SVG viewBox, in metres) ---------- */
  let view = null;
  function bounds() {
    const xs = plan.room.map((p) => p[0]), ys = plan.room.map((p) => p[1]);
    for (const it of plan.items) { const { hw, hh } = reach(it), R = Math.hypot(hw, hh); xs.push(it.x - R, it.x + R); ys.push(it.y - R, it.y + R); }
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
  function fit() {
    const b = bounds(), pad = 1.5, box = canvas.getBoundingClientRect();
    let w = b.x1 - b.x0 + pad * 2, h = b.y1 - b.y0 + pad * 2;
    const ar = box.width / Math.max(1, box.height);
    if (w / h < ar) w = h * ar; else h = w / ar;
    view = { x: (b.x0 + b.x1) / 2 - w / 2, y: (b.y0 + b.y1) / 2 - h / 2, w, h };
    render();
  }
  function zoom(f, cx, cy) {
    const nw = Math.min(400, Math.max(3, view.w * f)), k = nw / view.w;
    if (cx === undefined) { cx = view.x + view.w / 2; cy = view.y + view.h / 2; }
    view = { x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k, w: nw, h: view.h * k };
    render();
  }
  /** Screen point → room point (metres). */
  function toRoom(cx, cy) { const p = svg.createSVGPoint(); p.x = cx; p.y = cy; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, q.y]; }
  const px = () => { const c = svg.getScreenCTM(); return c ? 1 / c.a : 0.02; }; // metres per screen pixel

  /* ---------- Drawing ---------- */
  function render() {
    if (!view) return;
    svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
    const k = px(), hr = 7 * k;
    let out = `<defs><pattern id="st-grid" width="1" height="1" patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" class="grid" stroke-width="${0.6 * k}"/></pattern></defs>`;
    out += `<rect x="${view.x}" y="${view.y}" width="${view.w}" height="${view.h}" fill="url(#st-grid)" class="bg" data-bg="1"/>`;
    const pts = plan.room;
    out += `<polygon class="room" data-bg="1" points="${pts.map((p) => p.join(",")).join(" ")}" stroke-width="${Math.max(0.06, 2.5 * k)}"/>`;
    // Wall lengths
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (len < 0.5) return;
      const mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
      let a = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI; if (a > 90 || a < -90) a += 180;
      const [nx, ny] = [-(q[1] - p[1]) / len, (q[0] - p[0]) / len];
      out += `<text class="wall" font-size="${11 * k}" text-anchor="middle" transform="translate(${mx - nx * 14 * k} ${my - ny * 14 * k}) rotate(${a})" dy="${4 * k}">${m(len)}</text>`;
    });
    for (const it of plan.items) {
      const selected = sel?.kind === "item" && sel.id === it.id;
      let g = `<g class="it k-${it.kind}${selected ? " sel" : ""}" data-id="${it.id}" transform="translate(${it.x} ${it.y}) rotate(${it.r})">`;
      if (isTable(it.kind)) {
        g += it.kind === "round" ? `<circle class="tb" r="${it.w / 2}"/>` : `<rect class="tb" x="${-it.w / 2}" y="${-it.h / 2}" width="${it.w}" height="${it.h}" rx="0.06"/>`;
        let taken = 0;
        seatPos(it).forEach(([x, y], i) => {
          const key = it.id + ":" + i, who = plan.seats[key], p = who ? people.get(who) : null;
          if (who) taken++;
          const cls = !who ? "free" : !p ? "stale" : p.hh.status === "pending" ? "taken pending" : "taken";
          const picked = who && pick?.kind === "person" && pick.key === who ? " picked" : who && pick?.kind === "household" && p?.hh.key === pick.key ? " picked" : "";
          const label = !who ? `${tableName(it)}, lugar ${i + 1}, livre` : !p ? `${tableName(it)}, lugar ${i + 1}: esta pessoa já não vem` : `${tableName(it)}, lugar ${i + 1}: ${p.name}`;
          g += `<g class="seat ${cls}${picked}" data-seat="${key}" transform="translate(${r2(x)} ${r2(y)})" tabindex="0" role="button" aria-label="${esc(label)}"><title>${esc(label)}</title>`
            + `<circle r="${SEAT_R}"/>`
            + `<g transform="rotate(${-it.r})">`
            + (who ? `<text class="ini" text-anchor="middle" dy="0.07" font-size="0.19">${p ? esc(initials(p.name)) : "!"}</text>` : `<text class="num" text-anchor="middle" dy="0.06" font-size="0.16">${i + 1}</text>`)
            + (p && (p.diets.length || p.allergy) ? `<circle class="diet" cx="0.19" cy="-0.19" r="0.07"/>` : "")
            + (names && p ? `<text class="nm" text-anchor="middle" y="${SEAT_R + 0.2}" font-size="0.17">${esc(firstName(p.name))}</text>` : "")
            + `</g></g>`;
        });
        g += `<g transform="rotate(${-it.r})"><text class="tl" text-anchor="middle" font-size="${it.kind === "round" ? Math.min(0.28, it.w / 5) : 0.26}" dy="-0.02">${esc(tableName(it))}</text>`
          + `<text class="tc" text-anchor="middle" font-size="0.18" dy="0.22">${taken}/${it.seats}</text></g>`;
      } else {
        g += it.kind === "pillar" ? `<circle class="fx" r="${it.w / 2}"/>` : `<rect class="fx" x="${-it.w / 2}" y="${-it.h / 2}" width="${it.w}" height="${it.h}" rx="0.05"/>`;
        if (it.kind !== "pillar") g += `<text class="fl" text-anchor="middle" font-size="${Math.max(0.2, Math.min(0.4, Math.min(it.w, it.h) / 3))}" dy="0.1" transform="rotate(${-it.r})">${esc(itemName(it))}</text>`;
      }
      if (selected) {
        const { hw, hh } = reach(it), pad = 0.12;
        g += `<rect class="frame" x="${-hw - pad}" y="${-hh - pad}" width="${2 * (hw + pad)}" height="${2 * (hh + pad)}" stroke-width="${1.5 * k}" stroke-dasharray="${5 * k} ${4 * k}"/>`;
        g += `<line class="frame" x1="0" y1="${-hh - pad}" x2="0" y2="${-hh - pad - 22 * k}" stroke-width="${1.5 * k}"/>`;
        g += `<circle class="h rot" data-h="rotate" cy="${-hh - pad - 22 * k}" r="${hr}"><title>Rodar</title></circle>`;
        if (!isTable(it.kind)) g += `<rect class="h size" data-h="resize" x="${it.w / 2 - hr}" y="${(it.kind === "pillar" ? 0 : it.h / 2) - hr}" width="${2 * hr}" height="${2 * hr}"><title>Mudar o tamanho</title></rect>`;
      }
      out += g + `</g>`;
    }
    // Corners and "+" on each wall (adds a corner)
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      out += `<circle class="h mid" data-h="mid" data-i="${i}" cx="${(p[0] + q[0]) / 2}" cy="${(p[1] + q[1]) / 2}" r="${5.5 * k}"><title>Arraste para criar um canto</title></circle>`
        + `<path class="plus" d="M${(p[0] + q[0]) / 2 - 3 * k} ${(p[1] + q[1]) / 2}h${6 * k}M${(p[0] + q[0]) / 2} ${(p[1] + q[1]) / 2 - 3 * k}v${6 * k}" stroke-width="${1.4 * k}"/>`;
    });
    pts.forEach((p, i) => {
      out += `<rect class="h corner${sel?.kind === "corner" && sel.i === i ? " on" : ""}" data-h="corner" data-i="${i}" x="${p[0] - hr}" y="${p[1] - hr}" width="${2 * hr}" height="${2 * hr}" rx="${2 * k}"><title>Canto da sala: arraste para mover, duplo clique para remover</title></rect>`;
    });
    svg.innerHTML = out;
    svg.classList.toggle("picking", !!pick);
    if (!skipSide) renderSide();
    renderGuests();
    renderTables();
    renderHint();
  }

  /* ---------- The card on the plan: what's selected ---------- */
  const stepper = (label, minus, plus, value, minusOff = false, plusOff = false) =>
    `<div class="st-c"><span class="st-l">${label}</span><div class="st-step"><button type="button" data-act="${minus[0]}" aria-label="${minus[1]}" ${minusOff ? "disabled" : ""}>${minus[2]}</button><output>${value}</output><button type="button" data-act="${plus[0]}" aria-label="${plus[1]}" ${plusOff ? "disabled" : ""}>${plus[2]}</button></div></div>`;
  let lastSide = "";
  function renderSide() {
    const box = $("st-sel");
    let html = "";
    // The card belongs to one item: selecting another one, or nothing, closes it.
    if (!(sel?.kind === "item" && sel.id === card && byId(sel.id))) card = null;
    if (card) {
      const it = byId(sel.id), table = isTable(it.kind);
      const kind = table ? TABLES[it.kind] : it.label ? FIXTURES[it.kind] : "";
      html = `<div class="st-sel-head"><div><h2>${esc(itemName(it))}</h2>${kind ? `<span class="st-l">${esc(kind)}</span>` : ""}</div><button class="st-x" type="button" data-act="deselect" aria-label="Fechar">✕</button></div>`;
      html += `<label class="field"><span>Nome</span><input class="inp" data-f="label" maxlength="${DATA.limits.label}" value="${esc(it.label)}" placeholder="${esc(table ? "Mesa " + (tables().indexOf(it) + 1) : FIXTURES[it.kind])}"></label>`;
      const rotate = stepper("Rodar", ["rot-", "Rodar 15 graus para a esquerda", "↺"], ["rot+", "Rodar 15 graus para a direita", "↻"], it.r + "°");
      if (table) {
        html += `<div class="st-ctl">${stepper("Lugares", ["seats-", "Menos um lugar", "−"], ["seats+", "Mais um lugar", "+"], it.seats, it.seats <= 1, it.seats >= MAX_SEATS)}${rotate}</div>`;
        if (it.kind === "rect") html += `<label class="st-check"><input type="checkbox" data-f="ends" ${it.ends ? "checked" : ""} ${it.seats < 3 ? "disabled" : ""}> Um lugar em cada ponta</label>`;
        let taken = 0;
        const rows = Array.from({ length: it.seats }, (_, i) => {
          const who = plan.seats[it.id + ":" + i], p = who ? people.get(who) : null;
          if (who) taken++;
          return `<li><span class="n">${i + 1}</span>${!who ? `<span class="free">Livre</span>` : !p ? `<span class="stale">Já não vem</span><button type="button" class="st-link" data-act="free" data-seat="${it.id}:${i}">Libertar</button>`
            : `<span class="who">${esc(p.name)}${p.hh.status === "pending" ? ` <small class="res">reservado</small>` : ""}${p.diets.length || p.allergy ? ` <small>${esc([...p.diets, p.allergy].filter(Boolean).join(" · "))}</small>` : ""}</span><button type="button" class="st-link" data-act="free" data-seat="${it.id}:${i}" aria-label="Tirar ${esc(p.name)} do lugar">Tirar</button>`}</li>`;
        }).join("");
        html += `<details class="st-seats st-who"${seatsOpen ? " open" : ""}><summary class="st-l">Quem se senta aqui · ${taken} de ${it.seats}</summary><ol>${rows}</ol></details>`;
      } else {
        html += it.kind === "pillar"
          ? `<div class="st-two"><label class="field"><span>Diâmetro (m)</span><input class="inp" type="number" step="0.1" min="0.2" max="60" data-f="w" value="${it.w}"></label></div>`
          : `<div class="st-two"><label class="field"><span>Largura (m)</span><input class="inp" type="number" step="0.1" min="0.2" max="60" data-f="w" value="${it.w}"></label><label class="field"><span>Profundidade (m)</span><input class="inp" type="number" step="0.1" min="0.2" max="60" data-f="h" value="${it.h}"></label></div>`;
        html += `<div class="st-ctl">${rotate}</div>`;
      }
      html += `<div class="st-acts"><button class="btn" type="button" data-act="dup">Duplicar</button><button class="btn danger" type="button" data-act="del">Apagar</button></div>`;
    }
    // Selecting shows the frame and the handles only; the card opens with a double click (or Enter).
    // A corner opens no card: it is dragged, moved with the arrow keys, and removed with a double click (or Delete).
    // Only when something changed: panning and zooming redraw often, and the card keeps its scroll and focus.
    // (The card's own state is checked too, so a card that is showing always closes when it should.)
    if (html === lastSide && box.hidden === !html) return;
    const sameItem = box.dataset.for === (sel?.kind === "item" ? sel.id : sel?.kind ?? "");
    const scroll = box.scrollTop;
    lastSide = html;
    box.innerHTML = html;
    box.hidden = !html;
    box.dataset.for = sel?.kind === "item" ? sel.id : sel?.kind ?? "";
    if (sameItem) box.scrollTop = scroll;
  }

  /** Centres an item in the part of the plan the card doesn't cover. */
  function focusItem(it) {
    const box = canvas.getBoundingClientRect(), pop = $("st-sel");
    if (!box.width || !view) return;
    const k = view.w / box.width, sheet = matchMedia("(max-width: 960px)").matches;
    const freeW = pop.hidden || sheet ? box.width : box.width - pop.offsetWidth - 24;
    const freeH = pop.hidden || !sheet ? box.height : box.height - pop.offsetHeight - 16;
    view = { ...view, x: it.x - (freeW / 2) * k, y: it.y - (freeH / 2) * k };
    render();
  }

  /** Opens the details card of an item (selecting it), and moves the plan only if the card would cover the item. */
  function openCard(it) {
    sel = { kind: "item", id: it.id }; card = it.id; pick = null;
    render();
    const box = $("st-sel"), g = svg.querySelector(`.it[data-id="${it.id}"]`);
    if (box.hidden || !g) return;
    const a = box.getBoundingClientRect(), b = g.getBoundingClientRect();
    if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) focusItem(it);
  }
  /** Says once (per browser) how the details open, the first time something is added. */
  function tipOnce() {
    try { if (localStorage.getItem("sv-seat-tip")) return; localStorage.setItem("sv-seat-tip", "1"); } catch (err) { return; }
    toast(matchMedia("(hover: none)").matches ? "Dois toques num elemento abrem os detalhes: nome, lugares e rotação." : "Duplo clique num elemento abre os detalhes: nome, lugares e rotação.");
  }
  /** Deletes an item. An empty table just goes (Ctrl+Z brings it back); one with people sitting at it asks first. */
  function delItem(it) {
    const n = Object.keys(plan.seats).filter((s) => s.startsWith(it.id + ":")).length;
    const remove = () => {
      if (!plan.items.includes(it)) return; // gone meanwhile (undo, another delete)
      checkpoint();
      plan.items = plan.items.filter((i) => i !== it);
      for (const s of Object.keys(plan.seats)) if (s.startsWith(it.id + ":")) delete plan.seats[s];
      sel = null; changed();
    };
    if (!n) remove();
    else ask(`Apagar ${itemName(it)}? ${n === 1 ? "A pessoa sentada fica" : `As ${n} pessoas sentadas ficam`} sem lugar.`, { ok: "Apagar", danger: true }).then((yes) => { if (yes) remove(); });
  }

  /* ---------- "Lista por mesa": who sits where, under the plan ---------- */
  let lastTables = "";
  function renderTables() {
    const grid = $("st-tgrid");
    const seated = new Set(Object.values(plan.seats));
    const total = people.size, done = [...people.keys()].filter((k) => seated.has(k)).length;
    const sid = sel?.kind === "item" ? sel.id : null;
    const list = byTable();
    let html = list.map(({ t, rows }) => {
      const n = rows.filter((r) => r.p || r.stale).length, on = t.id === sid;
      return `<article class="st-tcard st-seats${on ? " on" : ""}" data-act="select-table" data-id="${t.id}">`
        + `<div class="st-tcard-head"><button type="button" class="st-tname" data-act="select-table" data-id="${t.id}" aria-pressed="${on}">${esc(tableName(t))}</button><span>${n} de ${t.seats}</span></div>`
        + `<ol>${rows.map((r) => `<li><span class="n">${r.n}</span>${r.p
          ? `<span class="who">${esc(r.p.name)}${r.p.diets.length || r.p.allergy ? `<i class="dot" title="${esc([...r.p.diets, r.p.allergy].filter(Boolean).join(" · "))}"></i>` : ""}${r.p.hh.status === "pending" ? ` <small class="res">reservado</small>` : ""}</span>`
          : r.stale ? `<span class="stale">Já não vem</span>` : `<span class="free">Livre</span>`}</li>`).join("")}</ol></article>`;
    }).join("");
    const waiting = [...households.values()].map((h) => ({ h, n: h.people.filter((p) => !seated.has(p.key)).length })).filter((x) => x.n);
    if (list.length && waiting.length) {
      html += `<article class="st-tcard st-seats wait"><div class="st-tcard-head"><b>Por sentar</b><span>${total - done}</span></div><ol>${waiting.map(({ h, n }) =>
        `<li><span class="who">${esc(h.label)}${h.people.length > 1 ? ` <small class="res">${n === h.people.length ? `${n} pessoas` : `${n} de ${h.people.length}`}</small>` : ""}</span></li>`).join("")}</ol></article>`;
    }
    if (!list.length) html = `<p class="st-p">Ainda não há mesas. Quando as adicionar e sentar os convidados, aparece aqui a lista de quem se senta em cada mesa.</p>`;
    const count = total ? `${done} de ${total} sentados${total - done ? `, ${total - done} por sentar` : ""}` : "";
    if ($("st-tables-count").textContent !== count) $("st-tables-count").textContent = count;
    if (html !== lastTables) { lastTables = html; grid.innerHTML = html; }
  }

  /* ---------- Side panel: the guests ---------- */
  function renderGuests() {
    const seated = new Map(Object.entries(plan.seats).map(([s, g]) => [g, s]));
    let total = 0, done = 0;
    for (const p of people.values()) { total++; if (seated.has(p.key)) done++; }
    const stale = Object.values(plan.seats).filter((g) => !people.has(g)).length;
    $("st-count").textContent = total ? `${done} de ${total} sentados` : "";
    const staleBox = $("st-stale");
    staleBox.hidden = !stale;
    if (stale) staleBox.querySelector("span").textContent = stale === 1 ? "1 lugar tem alguém que já não vem." : `${stale} lugares têm pessoas que já não vêm.`;
    const q = query.trim().toLowerCase();
    let html = "";
    for (const h of households.values()) {
      const n = h.people.filter((p) => seated.has(p.key)).length;
      if (filter === "por" && n === h.people.length) continue;
      if (q && !h.label.toLowerCase().includes(q) && !h.people.some((p) => p.name.toLowerCase().includes(q))) continue;
      const hp = pick?.kind === "household" && pick.key === h.key;
      html += `<li class="st-hh${hp ? " picked" : ""}"><div class="st-hh-head">`
        + (h.people.length > 1 ? `<button type="button" class="st-chip hh" data-hh="${esc(h.key)}" aria-pressed="${hp}" title="Arraste para sentar todos juntos"><span class="grip" aria-hidden="true">⠿</span><b>${esc(h.label)}</b></button>` : `<b class="solo">${esc(h.label)}</b>`)
        + `<span class="st-meta">${h.status === "pending" ? `<span class="st-tag">Por responder</span>` : ""}${n}/${h.people.length}</span></div><ul>`;
      for (const p of h.people) {
        const s = seated.get(p.key), pp = pick?.kind === "person" && pick.key === p.key;
        html += `<li><button type="button" class="st-chip person${s ? " seated" : ""}${pp ? " picked" : ""}" data-person="${esc(p.key)}" aria-pressed="${pp}">`
          + `<span class="grip" aria-hidden="true">⠿</span><span class="nm">${esc(p.name)}${p.diets.length || p.allergy ? ` <i class="dot" title="${esc([...p.diets, p.allergy].filter(Boolean).join(" · "))}"></i>` : ""}</span>`
          + `<small>${s ? esc(seatLabel(s)) : "Sem lugar"}${p.age && p.age !== DATA.adult ? " · " + esc(p.age) : ""}</small></button></li>`;
      }
      html += `</ul></li>`;
    }
    $("st-list").innerHTML = html || `<li class="st-empty">${!households.size ? "Ainda ninguém confirmou. Os convidados aparecem aqui quando disserem que vão." : q ? "Nenhum resultado." : "Estão todos sentados."}</li>`;
  }
  function renderHint() {
    const h = $("st-hint");
    if (pick) {
      const label = pick.kind === "person" ? people.get(pick.key)?.name : households.get(pick.key)?.label;
      h.innerHTML = `<span>Toque num lugar para sentar <b>${esc(label ?? "")}</b>${pick.kind === "household" ? " e a família" : ""}.</span> <button type="button" class="st-link" data-act="unpick">Cancelar</button>`;
      h.hidden = false;
    } else if (!plan.items.length) {
      h.innerHTML = `<span>Comece pela forma da sala: arraste os cantos, ou os <b>+</b> nas paredes para criar cantos novos (duplo clique num canto remove-o). Depois adicione mesas.</span>`;
      h.hidden = false;
    } else h.hidden = true;
  }

  /** Removes a corner of the room (a room keeps at least three). Ctrl+Z brings it back. */
  function removeCorner(i) {
    if (plan.room.length <= 3) return toast("A sala precisa de pelo menos três cantos.");
    checkpoint(); plan.room.splice(i, 1); sel = null; changed();
  }

  /** A question in the app's own dialog (added to the page by the app; the browser's box if it isn't there). */
  const ask = (message, o) => (window.svConfirm ? window.svConfirm(message, o) : Promise.resolve(confirm(message)));

  let toastTimer;
  function toast(t) { const el = $("st-toast"); el.textContent = t; el.classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("on"), 3800); }

  /* ---------- Adding things ---------- */
  /** Where a new piece goes: the free floor nearest the middle of the view (by each piece's reach, seats included). */
  function freeSpot(it) {
    const cx = snap(view.x + view.w / 2), cy = snap(view.y + view.h / 2);
    const R = (x) => { const { hw, hh } = reach(x); return Math.hypot(hw, hh); }, mine = R(it);
    const { hw, hh } = reach(it);
    const inside = (x, y) => [[x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]].every(([a, b]) => inRoom(a, b));
    const fits = (x, y) => inside(x, y) && plan.items.every((o) => Math.hypot(o.x - x, o.y - y) >= mine + R(o) * 0.85 + 0.2);
    for (let ring = 0; ring <= 40; ring++) {
      const n = Math.max(1, ring * 8);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * 2 * Math.PI, x = snap(cx + Math.cos(a) * ring * 0.5), y = snap(cy + Math.sin(a) * ring * 0.5);
        if (fits(x, y)) return [x, y];
      }
    }
    // A full room: the middle of the room.
    const b = bounds();
    return [snap((b.x0 + b.x1) / 2), snap((b.y0 + b.y1) / 2)];
  }
  /** Inside the room's walls (ray casting). */
  function inRoom(x, y) {
    let inside = false;
    const pts = plan.room;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function nextTableLabel() {
    const used = new Set(tables().map((t) => t.label));
    for (let n = 1; ; n++) if (!used.has("Mesa " + n)) return "Mesa " + n;
  }
  function add(kind) {
    if (plan.items.length >= MAX_ITEMS) return toast(`O plano chegou ao máximo de ${MAX_ITEMS} elementos.`);
    checkpoint();
    let it;
    if (isTable(kind)) {
      const seats = kind === "head" ? 6 : kind === "rect" ? 8 : 8;
      it = { id: newId(), kind, label: kind === "head" ? "Mesa de honra" : nextTableLabel(), r: 0, seats, ...(kind === "rect" ? { ends: false } : {}), ...tableSize(kind, seats, false) };
    } else {
      const size = { dance: [5, 5], stage: [4, 2.5], bar: [3, 0.8], buffet: [4, 0.9], door: [1.6, 0.3], pillar: [0.5, 0.5], other: [2, 1.5] }[kind];
      it = { id: newId(), kind, label: "", r: 0, w: size[0], h: size[1] };
    }
    [it.x, it.y] = freeSpot(it);
    plan.items.push(it);
    sel = { kind: "item", id: it.id };
    changed();
    tipOnce();
  }
  $("st-add").addEventListener("click", (e) => { const b = e.target.closest("[data-add]"); if (!b) return; add(b.dataset.add); b.closest("details")?.removeAttribute("open"); });

  /** "Sugerir mesas": round tables of 8 for everyone not seated yet, in rows inside the room. */
  function suggest() {
    const unseatedN = [...people.keys()].filter((k) => !seatOf(k)).length;
    const freeSeats = tables().reduce((n, t) => n + t.seats, 0) - Object.keys(plan.seats).length;
    const need = Math.ceil(Math.max(0, unseatedN - Math.max(0, freeSeats)) / 8);
    if (!need) return toast(unseatedN ? "Já há lugares livres para todos." : "Não há ninguém por sentar.");
    if (plan.items.length + need > MAX_ITEMS) return toast(`O plano chegou ao máximo de ${MAX_ITEMS} elementos.`);
    ask(`Adicionar ${need} mesa${need === 1 ? "" : "s"} redonda${need === 1 ? "" : "s"} de 8 lugares? ${unseatedN === 1 ? "Há 1 pessoa" : `Há ${unseatedN} pessoas`} sem lugar.`, { ok: need === 1 ? "Adicionar mesa" : `Adicionar ${need} mesas` })
      .then((yes) => { if (yes) addSuggested(need); });
  }
  function addSuggested(need) {
    checkpoint();
    const xs = plan.room.map((p) => p[0]), ys = plan.room.map((p) => p[1]);
    const x0 = Math.min(...xs) + 2, x1 = Math.max(...xs) - 2, y0 = Math.min(...ys) + 2, step = 3.4;
    const perRow = Math.max(1, Math.floor((x1 - x0) / step) + 1);
    let placed = 0;
    for (let k = 0; placed < need && k < 500; k++) {
      const x = snap(x0 + (k % perRow) * step), y = snap(y0 + Math.floor(k / perRow) * step);
      if (plan.items.some((i) => Math.hypot(i.x - x, i.y - y) < 2.6)) continue;
      plan.items.push({ id: newId(), kind: "round", label: nextTableLabel(), x, y, r: 0, seats: 8, ...tableSize("round", 8) });
      placed++;
    }
    changed(); fit();
  }

  /* ---------- The toolbar's menus ("Outros", "Mais opções") ---------- */
  // A <details> only folds when its own summary is pressed again. These are menus: a press anywhere else closes them
  // (on the way down, so it also works on the plan, which takes the pointer for itself), and so does Escape, which
  // gives the focus back to the button that opened the menu.
  const openMenus = () => [...document.querySelectorAll(".st-toolbar details[open]")];
  document.addEventListener("pointerdown", (e) => { for (const d of openMenus()) if (!d.contains(e.target)) d.removeAttribute("open"); }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const menus = openMenus();
    if (!menus.length) return;
    for (const d of menus) { d.removeAttribute("open"); if (d.contains(document.activeElement)) d.querySelector("summary").focus(); }
    e.stopImmediatePropagation(); // the menu was what Escape was for: the selection stays
  }, true);
  // Leaving the menu with the keyboard (Tab past its last item) closes it too.
  document.addEventListener("focusin", (e) => { for (const d of openMenus()) if (!d.contains(e.target)) d.removeAttribute("open"); });

  /* ---------- Panel actions ---------- */
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act, it = sel?.kind === "item" ? byId(sel.id) : null;
    if (act === "deselect") { card = null; render(); } // closes the card; the item stays selected
    else if (act === "select-table") {
      const t = byId(b.dataset.id);
      if (!t) return;
      // Once selects the table and brings it into view; again (a double click, or Enter twice) opens its details.
      if (sel?.kind === "item" && sel.id === t.id) openCard(t);
      else { sel = { kind: "item", id: t.id }; pick = null; render(); focusItem(t); }
      canvas.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    else if (act === "unpick") { pick = null; render(); }
    else if (act === "undo") restore(undo, redo);
    else if (act === "redo") restore(redo, undo);
    else if (act === "zoom-in") zoom(0.8);
    else if (act === "zoom-out") zoom(1.25);
    else if (act === "fit") fit();
    else if (act === "names") { names = !names; try { localStorage.setItem("sv-seat-names", names ? "1" : "0"); } catch (err) {} b.setAttribute("aria-pressed", names); render(); }
    else if (act === "suggest") { b.closest("details")?.removeAttribute("open"); suggest(); }
    else if (act === "print") { b.closest("details")?.removeAttribute("open"); printPlan(); }
    else if (act === "csv") { b.closest("details")?.removeAttribute("open"); exportCsv(); }
    else if (act === "free-stale") { checkpoint(); for (const [s, g] of Object.entries(plan.seats)) if (!people.has(g)) delete plan.seats[s]; changed(); }
    else if (act === "free") { checkpoint(); delete plan.seats[b.dataset.seat]; changed(); }
    else if (act === "del-corner" && sel?.kind === "corner") removeCorner(sel.i);
    else if (!it) return;
    else if (act === "seats-" || act === "seats+") {
      checkpoint();
      it.seats = Math.min(MAX_SEATS, Math.max(1, it.seats + (act === "seats+" ? 1 : -1)));
      if (it.kind === "rect" && it.seats < 3) it.ends = false;
      Object.assign(it, tableSize(it.kind, it.seats, it.ends));
      const n = trimSeats(it);
      if (n) toast(n === 1 ? "1 pessoa ficou sem lugar." : `${n} pessoas ficaram sem lugar.`);
      changed();
    } else if (act === "rot-" || act === "rot+") { checkpoint(); it.r = (it.r + (act === "rot+" ? 15 : 345)) % 360; changed(); }
    else if (act === "dup") {
      if (plan.items.length >= MAX_ITEMS) return toast(`O plano chegou ao máximo de ${MAX_ITEMS} elementos.`);
      checkpoint();
      const c = { ...it, id: newId(), x: snap(it.x + reach(it).hw * 2 + 0.6), label: isTable(it.kind) && it.kind !== "head" ? nextTableLabel() : it.label };
      plan.items.push(c); sel = { kind: "item", id: c.id }; card = c.id; changed(); // the card stays, now on the copy
    } else if (act === "del") delItem(it);
  });
  const sideBox = $("st-sel");
  // Remembers whether "Quem se senta aqui" is unfolded, for the next time the card is drawn. Only that: it must not
  // touch what renderSide compares against, or an empty card (closed) would look like nothing changed and stay open.
  sideBox.addEventListener("toggle", (e) => { if (e.target.matches?.(".st-who")) seatsOpen = e.target.open; }, true);
  sideBox.addEventListener("focusin", (e) => { if (e.target.matches("[data-f]")) pendingCheckpoint = snapshot(); });
  sideBox.addEventListener("input", (e) => {
    const f = e.target.dataset.f, it = sel?.kind === "item" ? byId(sel.id) : null;
    if (!f || !it) return;
    if (pendingCheckpoint) { undo.push(pendingCheckpoint); redo.length = 0; pendingCheckpoint = null; syncUndo(); }
    if (f === "label") {
      it.label = e.target.value.slice(0, DATA.limits.label);
      const h = sideBox.querySelector(".st-sel-head h2"); if (h) h.textContent = itemName(it);
      renderCanvasOnly(); scheduleSave(); return;
    }
    if (f === "ends") { it.ends = e.target.checked; Object.assign(it, tableSize(it.kind, it.seats, it.ends)); changed(); return; }
    const v = Number(e.target.value);
    if (!Number.isFinite(v) || v < 0.2 || v > 60) return;
    it[f] = r2(v); if (it.kind === "pillar") it.h = it.w;
    renderCanvasOnly(); scheduleSave();
  });
  /** Redraws without touching the side panel (keeps focus in the field being typed in). */
  let skipSide = false;
  function renderCanvasOnly() { skipSide = true; try { render(); } finally { skipSide = false; } }

  /* ---------- Guests list ---------- */
  $("st-q").addEventListener("input", (e) => { query = e.target.value; renderGuests(); });
  $("st-filter").addEventListener("click", (e) => {
    const b = e.target.closest("[data-filter]"); if (!b) return;
    filter = b.dataset.filter;
    for (const x of $("st-filter").querySelectorAll("[data-filter]")) x.setAttribute("aria-pressed", x === b);
    renderGuests();
  });

  /* ---------- Dragging guests (from the list, or from a seat) ---------- */
  const ghost = $("st-ghost");
  let gdrag = null; // { what: {kind, key}, fromSeat, x0, y0, started, el, pid }
  let hoverEl = null;
  function setHover(el) { if (hoverEl === el) return; hoverEl?.classList.remove("hover"); hoverEl = el; hoverEl?.classList.add("hover"); }
  function dropTarget(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    const seat = el.closest(".seat");
    if (seat && svg.contains(seat)) return { seat: seat.dataset.seat, el: seat };
    const it = el.closest(".it");
    if (it && svg.contains(it) && isTable(byId(it.dataset.id)?.kind)) return { table: it.dataset.id, el: it, pt: toRoom(x, y) };
    if (el.closest(".st-side")) return { list: true, el: $("st-guests") };
    return null;
  }
  function startGuestDrag(e, what, fromSeat) {
    gdrag = { what, fromSeat, x0: e.clientX, y0: e.clientY, started: false, pid: e.pointerId };
  }
  function moveGuestDrag(e) {
    if (!gdrag || e.pointerId !== gdrag.pid) return false;
    if (!gdrag.started) {
      if (Math.hypot(e.clientX - gdrag.x0, e.clientY - gdrag.y0) < 5) return true;
      gdrag.started = true;
      const label = gdrag.what.kind === "person" ? people.get(gdrag.what.key)?.name ?? "" : households.get(gdrag.what.key)?.label ?? "";
      const n = gdrag.what.kind === "household" ? households.get(gdrag.what.key)?.people.length : 0;
      ghost.innerHTML = `<b>${esc(label)}</b>${n ? `<span>${n} pessoas</span>` : ""}`;
      ghost.hidden = false;
      document.body.classList.add("st-dragging");
    }
    ghost.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
    const t = dropTarget(e.clientX, e.clientY);
    setHover(t?.el ?? null);
    return true;
  }
  function endGuestDrag(e) {
    if (!gdrag || e.pointerId !== gdrag.pid) return false;
    const d = gdrag; gdrag = null;
    ghost.hidden = true; document.body.classList.remove("st-dragging"); setHover(null);
    if (!d.started) return "click";
    const t = dropTarget(e.clientX, e.clientY);
    if (!t) return true;
    if (t.list) {
      if (d.what.kind === "person" && seatOf(d.what.key)) { checkpoint(); unseat(d.what.key); changed(); }
      return true;
    }
    applyDrop(d.what, t);
    return true;
  }
  function applyDrop(what, t) {
    if (what.kind === "household") {
      const [tid, n] = t.seat ? t.seat.split(":") : [t.table, null];
      const it = byId(tid); if (!it) return;
      checkpoint();
      seatHousehold(what.key, tid, n !== null ? Number(n) : nearestFree(it, t.pt) ?? 0);
      pick = null; changed();
      return;
    }
    let seat = t.seat;
    if (!seat) {
      const it = byId(t.table), i = nearestFree(it, t.pt);
      if (i === null) return toast(`${tableName(it)} está cheia.`);
      seat = it.id + ":" + i;
    }
    checkpoint();
    seatGuest(what.key, seat);
    pick = null; changed();
  }
  // A press that didn't become a drag is a tap (pick, then tap a seat); the click that follows it is ignored.
  let ignoreClickUntil = 0;
  $("st-list").addEventListener("pointerdown", (e) => {
    const c = e.target.closest(".st-chip");
    if (!c || e.button > 0) return;
    // Mouse: the whole chip drags. Touch and pen: only the grip, so the list still scrolls.
    if (e.pointerType !== "mouse" && !e.target.closest(".grip")) return;
    e.preventDefault();
    try { c.setPointerCapture(e.pointerId); } catch (err) {}
    startGuestDrag(e, c.dataset.hh ? { kind: "household", key: c.dataset.hh } : { kind: "person", key: c.dataset.person }, null);
  });
  $("st-list").addEventListener("pointermove", (e) => { moveGuestDrag(e); });
  $("st-list").addEventListener("pointerup", (e) => {
    const chip = gdrag ? e.target.closest(".st-chip") ?? document.querySelector(`.st-chip[data-person="${CSS.escape(gdrag.what.key)}"], .st-chip[data-hh="${CSS.escape(gdrag.what.key)}"]`) : null;
    const r = endGuestDrag(e);
    if (!r) return;
    ignoreClickUntil = performance.now() + 500;
    if (r === "click") togglePick(chip);
  });
  $("st-list").addEventListener("pointercancel", () => { gdrag = null; ghost.hidden = true; setHover(null); document.body.classList.remove("st-dragging"); });
  // Keyboard (Enter or Space), and taps on touch screens outside the grip.
  $("st-list").addEventListener("click", (e) => { if (performance.now() < ignoreClickUntil) return; togglePick(e.target.closest(".st-chip")); });
  function togglePick(c) {
    if (!c) return;
    const what = c.dataset.hh ? { kind: "household", key: c.dataset.hh } : { kind: "person", key: c.dataset.person };
    pick = pick && pick.kind === what.kind && pick.key === what.key ? null : what;
    render();
    if (pick && innerWidth < 900) canvas.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  /* ---------- The canvas: select, move, rotate, resize, corners, pan, pinch ---------- */
  let cornerTap = null; // { i, t }: the last corner tapped without being dragged, and when
  let itemTap = null;   // { id, t }: the same for a table or a piece (two in a row open its details)
  let drag = null; // { mode, ... }
  const pointers = new Map();
  svg.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 2) { // pinch
      const [a, b] = [...pointers.values()];
      drag = { mode: "pinch", d0: Math.hypot(a[0] - b[0], a[1] - b[1]), view0: { ...view }, mid: toRoom((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) };
      gdrag = null; return;
    }
    try { svg.setPointerCapture(e.pointerId); } catch (err) {}
    const pt = toRoom(e.clientX, e.clientY), t = e.target;
    const h = t.closest("[data-h]");
    if (h) {
      e.preventDefault();
      const kind = h.dataset.h;
      if (kind === "corner") {
        const i = Number(h.dataset.i);
        // A double click (or two taps). Counted here because the plan is redrawn on every press, so the browser's own
        // "dblclick" never sees the same element twice.
        if (cornerTap && cornerTap.i === i && performance.now() - cornerTap.t < 450) { cornerTap = null; drag = null; removeCorner(i); return; }
        sel = { kind: "corner", i }; drag = { mode: "corner", i, moved: false, pt }; render(); return;
      }
      if (kind === "mid") { drag = { mode: "mid", i: Number(h.dataset.i), moved: false, pt }; return; }
      const it = byId(sel?.id);
      if (it && kind === "rotate") { drag = { mode: "rotate", it, moved: false }; return; }
      if (it && kind === "resize") { drag = { mode: "resize", it, moved: false }; return; }
    }
    const seat = t.closest(".seat");
    if (seat) {
      const who = plan.seats[seat.dataset.seat];
      if (pick) { drag = { mode: "seat-tap", seat: seat.dataset.seat }; return; }
      if (who && people.has(who)) { startGuestDrag(e, { kind: "person", key: who }, seat.dataset.seat); drag = { mode: "guest", who }; return; }
    }
    const g = t.closest(".it");
    if (g) {
      const it = byId(g.dataset.id);
      if (pick && isTable(it.kind)) { drag = { mode: "table-tap", it, pt }; return; }
      // A double click (or two taps) opens the details. Counted here, like the corners: the plan is redrawn on every press.
      const twice = itemTap && itemTap.id === it.id && performance.now() - itemTap.t < 450;
      itemTap = null;
      if (twice) { drag = null; openCard(it); return; }
      sel = { kind: "item", id: it.id };
      drag = { mode: "move", it, dx: pt[0] - it.x, dy: pt[1] - it.y, moved: false, x0: e.clientX, y0: e.clientY, g: null };
      render();
      drag.g = svg.querySelector(`.it[data-id="${it.id}"]`);
      return;
    }
    drag = { mode: "pan", x0: e.clientX, y0: e.clientY, view0: { ...view }, moved: false, k: px() };
  });
  svg.addEventListener("pointermove", (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (drag?.mode === "guest") { moveGuestDrag(e); return; }
    if (!drag) return;
    if (drag.mode === "pinch") {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const f = drag.d0 / Math.max(1, d), nw = Math.min(400, Math.max(3, drag.view0.w * f)), k = nw / drag.view0.w;
      view = { x: drag.mid[0] - (drag.mid[0] - drag.view0.x) * k, y: drag.mid[1] - (drag.mid[1] - drag.view0.y) * k, w: nw, h: drag.view0.h * k };
      render(); return;
    }
    const pt = toRoom(e.clientX, e.clientY);
    if (drag.mode === "pan") {
      const dx = (e.clientX - drag.x0) * drag.k, dy = (e.clientY - drag.y0) * drag.k;
      if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) > 3) drag.moved = true;
      view = { ...drag.view0, x: drag.view0.x - dx, y: drag.view0.y - dy };
      svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
      return;
    }
    if (drag.mode === "move") {
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
      if (!drag.moved) { checkpoint(); drag.moved = true; }
      drag.it.x = e.altKey ? r2(pt[0] - drag.dx) : snap(pt[0] - drag.dx);
      drag.it.y = e.altKey ? r2(pt[1] - drag.dy) : snap(pt[1] - drag.dy);
      drag.g?.setAttribute("transform", `translate(${drag.it.x} ${drag.it.y}) rotate(${drag.it.r})`);
      return;
    }
    if (drag.mode === "rotate") {
      if (!drag.moved) { checkpoint(); drag.moved = true; }
      let a = (Math.atan2(pt[1] - drag.it.y, pt[0] - drag.it.x) * 180) / Math.PI + 90;
      a = e.shiftKey ? Math.round(a) : Math.round(a / 15) * 15;
      drag.it.r = ((a % 360) + 360) % 360;
      render(); return;
    }
    if (drag.mode === "resize") {
      if (!drag.moved) { checkpoint(); drag.moved = true; }
      const [lx, ly] = rot(pt[0] - drag.it.x, pt[1] - drag.it.y, -drag.it.r);
      if (drag.it.kind === "pillar") { drag.it.w = drag.it.h = Math.max(0.2, snap(Math.hypot(lx, ly) * 2 / Math.SQRT2, 0.1)); }
      else { drag.it.w = Math.min(60, Math.max(0.2, snap(Math.abs(lx) * 2, 0.1))); drag.it.h = Math.min(60, Math.max(0.2, snap(Math.abs(ly) * 2, 0.1))); }
      render(); return;
    }
    if (drag.mode === "mid") {
      if (!drag.moved && Math.hypot(pt[0] - drag.pt[0], pt[1] - drag.pt[1]) < 3 * px()) return;
      if (plan.room.length >= DATA.limits.points) { drag = null; return toast(`A sala pode ter até ${DATA.limits.points} cantos.`); }
      checkpoint();
      plan.room.splice(drag.i + 1, 0, [snap(pt[0]), snap(pt[1])]);
      drag = { mode: "corner", i: drag.i + 1, moved: true };
      sel = { kind: "corner", i: drag.i };
      render(); return;
    }
    if (drag.mode === "corner") {
      // A press only becomes a drag past a few pixels, so a click (or the two of a double click) never nudges the corner.
      if (!drag.moved && drag.pt && Math.hypot(pt[0] - drag.pt[0], pt[1] - drag.pt[1]) < 3 * px()) return;
      if (!drag.moved) { checkpoint(); drag.moved = true; }
      plan.room[drag.i] = [snap(pt[0]), snap(pt[1])];
      render(); return;
    }
  });
  function endPointer(e) {
    pointers.delete(e.pointerId);
    const d = drag;
    if (d?.mode === "pinch") { if (pointers.size < 2) drag = null; return; }
    drag = null;
    if (!d) return;
    if (d.mode === "guest") {
      const r = endGuestDrag(e);
      // A seat tapped without dragging: picks who sits there (then tap another seat to move them).
      if (r === "click") { pick = { kind: "person", key: d.who }; render(); }
      return;
    }
    if (d.mode === "seat-tap") {
      applyDrop(pick, { seat: d.seat });
      return;
    }
    if (d.mode === "table-tap") { applyDrop(pick, { table: d.it.id, pt: d.pt }); return; }
    // A corner pressed and let go without dragging: the first half of a double click.
    cornerTap = d.mode === "corner" && !d.moved ? { i: d.i, t: performance.now() } : null;
    itemTap = d.mode === "move" && !d.moved ? { id: d.it.id, t: performance.now() } : null;
    if (d.mode === "pan") { if (!d.moved) { if (sel || pick) { sel = null; pick = null; render(); } } else render(); return; }
    if (d.moved) changed();
    else if (d.mode === "move") render();
  }
  svg.addEventListener("pointerup", endPointer);
  svg.addEventListener("pointercancel", (e) => { pointers.delete(e.pointerId); if (drag?.moved) changed(); drag = null; gdrag = null; ghost.hidden = true; setHover(null); });
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { const [cx, cy] = toRoom(e.clientX, e.clientY); zoom(Math.exp(e.deltaY * 0.01), cx, cy); }
    else { const k = px(); view = { ...view, x: view.x + e.deltaX * k, y: view.y + e.deltaY * k }; render(); }
  }, { passive: false });

  /* ---------- Keyboard ---------- */
  svg.addEventListener("keydown", (e) => {
    const s = e.target.closest?.(".seat");
    if (s && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      const who = plan.seats[s.dataset.seat];
      if (pick) applyDrop(pick, { seat: s.dataset.seat });
      else if (who && people.has(who)) { pick = { kind: "person", key: who }; render(); }
      else openCard(byId(s.dataset.seat.split(":")[0])); // a free seat: its table's details (the keyboard's double click)
      svg.querySelector(`[data-seat="${s.dataset.seat}"]`)?.focus();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, select")) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? restore(redo, undo) : restore(undo, redo); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); restore(redo, undo); return; }
    if (e.key === "Escape") { if (pick || sel) { pick = null; sel = null; render(); } return; }
    const it = sel?.kind === "item" ? byId(sel.id) : null;
    if ((e.key === "Delete" || e.key === "Backspace") && (it || sel?.kind === "corner")) {
      e.preventDefault();
      if (it) delItem(it); else removeCorner(sel.i);
      return;
    }
    if (e.key.startsWith("Arrow") && (it || sel?.kind === "corner")) {
      e.preventDefault();
      const step = e.shiftKey ? 1 : 0.25, dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0, dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      checkpoint();
      if (it) { it.x = r2(it.x + dx); it.y = r2(it.y + dy); } else { const p = plan.room[sel.i]; plan.room[sel.i] = [r2(p[0] + dx), r2(p[1] + dy)]; }
      changed(); return;
    }
    if (it && e.key === "Enter" && !e.defaultPrevented && !e.target.closest("button, a, summary, [tabindex]")) { e.preventDefault(); openCard(it); return; }
    if (it && e.key.toLowerCase() === "r") { checkpoint(); it.r = (it.r + (e.shiftKey ? 345 : 15)) % 360; changed(); }
  });

  /* ---------- Printing and the list by table ---------- */
  function byTable() {
    return tables().map((t) => ({
      t, rows: Array.from({ length: t.seats }, (_, i) => { const who = plan.seats[t.id + ":" + i]; return { n: i + 1, p: who ? people.get(who) ?? null : null, stale: !!who && !people.has(who) }; }),
    }));
  }
  function printPlan() {
    const list = byTable().map(({ t, rows }) => `<section><h3>${esc(tableName(t))} <small>${rows.filter((r) => r.p).length}/${t.seats}</small></h3><ol>${rows.map((r) =>
      `<li>${r.p ? esc(r.p.name) + (r.p.diets.length || r.p.allergy ? ` <small>(${esc([...r.p.diets, r.p.allergy].filter(Boolean).join(" · "))})</small>` : "") : r.stale ? "<i>A rever</i>" : "<i>Livre</i>"}</li>`).join("")}</ol></section>`).join("");
    const unseated = [...people.values()].filter((p) => !seatOf(p.key));
    $("st-print").innerHTML = `<h2>${esc(DATA.title)} · Mesas e lugares</h2><div class="st-print-grid">${list}</div>${unseated.length ? `<h3>Sem lugar (${unseated.length})</h3><p>${unseated.map((p) => esc(p.name)).join(", ")}</p>` : ""}`;
    const was = names, oldSel = sel, oldPick = pick;
    names = true; sel = null; pick = null; fit();
    setTimeout(() => { print(); names = was; sel = oldSel; pick = oldPick; render(); }, 60);
  }
  function exportCsv() {
    const safe = (v) => (/^[=+\-@\t\r]/.test(String(v)) ? "'" + v : v);
    const lines = [["Mesa", "Lugar", "Nome", "Convite", "Idade", "Restrições", "Alergias / notas"]];
    for (const { t, rows } of byTable()) for (const r of rows) if (r.p) lines.push([tableName(t), r.n, r.p.name, r.p.hh.label, r.p.age ?? "", r.p.diets.join(", "), r.p.allergy]);
    for (const p of people.values()) if (!seatOf(p.key)) lines.push(["Sem lugar", "", p.name, p.hh.label, p.age ?? "", p.diets.join(", "), p.allergy]);
    const csv = lines.map((r) => r.map((v) => `"${String(safe(v)).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    a.download = `mesas-${DATA.slug || "convite"}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------- Start ---------- */
  document.querySelector('[data-act="names"]').setAttribute("aria-pressed", names);
  syncUndo();
  new ResizeObserver(() => { if (!view) fit(); else render(); }).observe(canvas);
  fit();
  status("Guardado", "ok");
})();
