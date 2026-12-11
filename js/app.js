import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore, collection, doc, onSnapshot, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import { FIREBASE } from './config.js';
import * as C from './common.js';

const fb = initializeApp(FIREBASE);
const auth = getAuth(fb);
const db = getFirestore(fb);

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#10b981', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899', '#14b8a6', '#6366f1', '#ef4444', '#84cc16', '#0ea5e9'];
const colorOf = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

function ago(ms) {
  if (!ms) return 'belum pernah';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'baru saja';
  if (s < 3600) return Math.floor(s / 60) + ' mnt lalu';
  if (s < 86400) return Math.floor(s / 3600) + ' jam lalu';
  return Math.floor(s / 86400) + ' hari lalu';
}
const clock = (ms) => new Date(ms).toLocaleTimeString('id-ID', { timeZone: C.TZ, hour: '2-digit', minute: '2-digit' });
const dateLong = (d) => new Date(d + 'T12:00:00+07:00').toLocaleDateString('id-ID', { timeZone: C.TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const addDays = (d, n) => C.dayStr(Date.parse(d + 'T12:00:00+07:00') + n * 86400000);

let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
}

function openModal(html, wide = false) {
  const card = $('#modalCard'); card.className = 'modal-card' + (wide ? ' wide' : ''); card.innerHTML = html;
  $('#modal').classList.remove('hidden');
  return card;
}
function closeModal() { $('#modal').classList.add('hidden'); $('#modalCard').innerHTML = ''; }
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });

function confirmBox(text, okLabel = 'Hapus') {
  return new Promise((res) => {
    const c = openModal(`<h3>Konfirmasi</h3><p>${text}</p><div class="modal-foot"><button class="btn" data-x>Batal</button><button class="btn danger" data-ok>${esc(okLabel)}</button></div>`);
    c.querySelector('[data-x]').onclick = () => { closeModal(); res(false); };
    c.querySelector('[data-ok]').onclick = () => { closeModal(); res(true); };
  });
}

async function safe(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
  catch (e) { console.error(e); toast('Gagal: ' + (e.code || e.message)); throw e; }
}

// ---------- state ----------
const S = {
  cfg: { ...C.DEFAULT_CONFIG },
  members: {},        // phone -> {name, phone}
  teams: [],          // semua dokumen HP
  latest: {},         // phone -> dokumen terbaru
  today: C.dayStr(),
  asToday: [],        // penugasan hari ini (peta)
  asDate: C.dayStr(),
  asSel: [],          // penugasan tanggal terpilih
  tpl: [],
  ctrl: [],
  bot: null,
  logs: [],
  sel: null,          // phone yang dipilih di peta
  prevOnline: {},
};
const unsubs = [];
let asUnsub = null, asTodayUnsub = null;

// ---------- auth ----------
onAuthStateChanged(auth, (u) => {
  if (u) {
    $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
    start();
  } else {
    stop();
    $('#app').classList.add('hidden'); $('#login').classList.remove('hidden');
  }
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#lgErr').textContent = ''; $('#lgBtn').disabled = true;
  try { await signInWithEmailAndPassword(auth, $('#lgEmail').value.trim(), $('#lgPass').value); }
  catch (err) {
    $('#lgErr').textContent = /invalid|wrong|user-not-found/.test(err.code) ? 'Email atau password salah.' : 'Gagal masuk: ' + err.code;
  } finally { $('#lgBtn').disabled = false; }
});
$('#lgReset').onclick = async () => {
  const em = $('#lgEmail').value.trim();
  if (!em) { $('#lgErr').textContent = 'Isi email dulu, lalu klik "Lupa password".'; return; }
  try { await sendPasswordResetEmail(auth, em); $('#lgErr').textContent = 'Link reset password sudah dikirim ke ' + em; }
  catch (err) { $('#lgErr').textContent = 'Gagal: ' + err.code; }
};
$('#logoutBtn').onclick = () => signOut(auth);

function stop() { while (unsubs.length) unsubs.pop()(); asUnsub?.(); asTodayUnsub?.(); asUnsub = asTodayUnsub = null; }

// ---------- start ----------
let started = false;
async function start() {
  if (!started) { initMap(); bindUI(); started = true; }
  try { await seed(); } catch (e) { console.error(e); toast('Tidak bisa membaca data. Pastikan login dengan email admin.'); }

  unsubs.push(onSnapshot(doc(db, 'config', 'app'), (d) => { S.cfg = { ...C.DEFAULT_CONFIG, ...(d.data() || {}) }; fillCfgForm(); schedule(); }));
  unsubs.push(onSnapshot(collection(db, 'members'), (qs) => {
    S.members = {}; qs.forEach((d) => { const v = d.data(); S.members[C.normPhone(v.phone || d.id)] = { id: d.id, ...v, phone: C.normPhone(v.phone || d.id) }; });
    schedule();
  }));
  unsubs.push(onSnapshot(collection(db, 'teams'), (qs) => {
    S.teams = qs.docs.map((d) => ({ id: d.id, ...d.data() }));
    S.latest = C.latestByPhone(S.teams);
    schedule();
  }));
  unsubs.push(onSnapshot(collection(db, 'templates'), (qs) => { S.tpl = qs.docs.map((d) => ({ id: d.id, ...d.data() })); renderTpl(); }));
  unsubs.push(onSnapshot(collection(db, 'controllers'), (qs) => { S.ctrl = qs.docs.map((d) => ({ id: d.id, ...d.data() })); renderCtrl(); }));
  unsubs.push(onSnapshot(doc(db, 'bot', 'status'), (d) => { S.bot = d.data() || null; renderBot(); }));
  unsubs.push(onSnapshot(query(collection(db, 'logs'), orderBy('at', 'desc'), limit(40)), (qs) => { S.logs = qs.docs.map((d) => d.data()); renderLogs(); }));
  subToday();
  subAssign();
}

function subToday() {
  asTodayUnsub?.();
  S.today = C.dayStr();
  asTodayUnsub = onSnapshot(query(collection(db, 'assignments'), where('date', '==', S.today)), (qs) => {
    S.asToday = qs.docs.map((d) => ({ id: d.id, ...d.data() }));
    schedule();
  });
}
function subAssign() {
  asUnsub?.();
  asUnsub = onSnapshot(query(collection(db, 'assignments'), where('date', '==', S.asDate)), (qs) => {
    S.asSel = qs.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    renderAssign();
  });
}

// Isi data awal kalau masih kosong (sekali saja)
async function seed() {
  const cfgRef = doc(db, 'config', 'app');
  if (!(await getDoc(cfgRef)).exists()) await setDoc(cfgRef, { ...C.DEFAULT_CONFIG });
  if ((await getDocs(query(collection(db, 'templates'), limit(1)))).empty) {
    const b = writeBatch(db);
    let i = 0;
    for (const type of ['remind', 'arrive']) for (const text of C.DEFAULT_TEMPLATES[type]) b.set(doc(collection(db, 'templates')), { type, text, createdAt: Date.now() + i++ });
    await b.commit();
  }
}

// ---------- UI binding ----------
function bindUI() {
  $$('#nav button').forEach((b) => b.onclick = () => showView(b.dataset.v));
  $('#asDate').value = S.asDate;
  $('#asDate').onchange = (e) => { S.asDate = e.target.value || C.dayStr(); subAssign(); };
  $('#asNew').onclick = () => assignForm();
  $('#asCopy').onclick = copyYesterday;
  $('#tmNew').onclick = () => memberForm();
  $('#tmBulk').onclick = bulkMembers;
  $$('[data-add]').forEach((b) => b.onclick = () => addTpl(b.dataset.add));
  $('#ctrlForm').onsubmit = addCtrl;
  $('#cfgForm').onsubmit = saveCfg;
  $('#routeClose').onclick = clearRoute;
  $('#routeDate').onchange = () => route.phone && showRoute(route.phone, $('#routeDate').value);
  setInterval(() => { if (C.dayStr() !== S.today) subToday(); schedule(); renderBot(); }, 30000);
}

function showView(v) {
  $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  $$('.view').forEach((s) => s.classList.toggle('on', s.id === 'v-' + v));
  if (v === 'map') setTimeout(() => map.invalidateSize(), 50);
}

let rafPending = false;
function schedule() {
  if (rafPending) return; rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderMap(); renderTeam(); renderAssign(); });
}

// ---------- MAP ----------
let map, layerPins, layerSites, layerRoute;
const pinByPhone = {};
function initMap() {
  map = L.map('map', { zoomControl: true }).setView([-6.2, 106.82], 11);
  const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Esri' });
  osm.addTo(map);
  L.control.layers({ 'Peta': osm, 'Satelit': sat }, null, { position: 'bottomright' }).addTo(map);
  layerSites = L.layerGroup().addTo(map);
  layerRoute = L.layerGroup().addTo(map);
  layerPins = L.layerGroup().addTo(map);
}

function statusOf(t) {
  if (!t) return { k: 'none', label: 'Belum install', cls: 'b-gray', color: '#9ca3af' };
  const off = Date.now() - (t.at || 0) > S.cfg.offlineMin * 60000;
  if (off) return { k: 'off', label: 'Offline ' + ago(t.at), cls: 'b-bad', color: '#ef4444' };
  if (t.gps === false) return { k: 'gps', label: 'GPS mati', cls: 'b-warn', color: '#f59e0b' };
  return { k: 'on', label: 'Online', cls: 'b-ok', color: '#10b981' };
}

let fitted = false;
function renderMap() {
  const ev = C.evaluate(S.asToday, S.members, S.latest, S.cfg);
  const evBy = Object.fromEntries(ev.map((r) => [r.phone, r]));
  $('#todayLbl').textContent = dateLong(S.today);

  // lokasi site
  layerSites.clearLayers();
  for (const a of S.asToday) {
    if (!C.hasLL(a)) continue;
    L.circle([a.lat, a.lon], { radius: S.cfg.radius, color: '#059669', weight: 2, fillOpacity: 0.12 }).addTo(layerSites);
    L.marker([a.lat, a.lon], { icon: L.divIcon({ className: '', html: '<div class="site-pin">🚩</div>', iconSize: [26, 26], iconAnchor: [6, 24] }) })
      .bindPopup(`<b>${esc(a.site)}</b><br>${esc(a.addr || '')}<br>Tim: ${(a.members || []).map((p) => esc(S.members[C.normPhone(p)]?.name || p)).join(', ')}`)
      .addTo(layerSites);
  }

  // posisi tim
  layerPins.clearLayers();
  const pts = [];
  for (const [phone, t] of Object.entries(S.latest)) {
    if (!C.hasLL(t)) continue;
    const name = S.members[phone]?.name || t.name || phone;
    const st = statusOf(t);
    const r = evBy[phone];
    const color = st.k !== 'on' ? st.color : r ? (r.arrived ? '#10b981' : '#f59e0b') : '#3b82f6';
    const m = L.marker([t.lat, t.lon], {
      icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${color}">${esc(initials(name))}<span class="pin-lbl">${esc(name)}</span></div>`, iconSize: [34, 34], iconAnchor: [17, 17] }),
      zIndexOffset: phone === S.sel ? 1000 : 0,
    }).bindPopup(popupHtml(phone, t, r, st));
    m.on('click', () => selectMember(phone, false));
    m.addTo(layerPins);
    if (t.acc && t.acc > 25) L.circle([t.lat, t.lon], { radius: t.acc, color, weight: 1, fillOpacity: 0.05 }).addTo(layerPins);
    pinByPhone[phone] = m;
    pts.push([t.lat, t.lon]);
  }
  for (const a of S.asToday) if (C.hasLL(a)) pts.push([a.lat, a.lon]);
  if (!fitted && pts.length) { map.fitBounds(pts, { padding: [40, 40], maxZoom: 15 }); fitted = true; }

  // statistik
  const assigned = ev.length, arrived = ev.filter((r) => r.arrived).length;
  const offline = Object.keys(S.members).filter((p) => S.latest[p] && statusOf(S.latest[p]).k === 'off').length;
  $('#stats').innerHTML = `
    <div class="stat g"><b>${arrived}/${assigned}</b><span>Sudah sampai</span></div>
    <div class="stat a"><b>${assigned - arrived}</b><span>Belum sampai</span></div>
    <div class="stat r"><b>${offline}</b><span>Offline</span></div>`;

  // kartu tim yang ditugaskan
  $('#cards').innerHTML = ev.length ? ev.map((r) => memberCard(r.phone, r)).join('')
    : `<div class="card empty">Belum ada penugasan hari ini.<br><button class="btn sm primary" style="margin-top:10px" onclick="document.querySelector('[data-v=assign]').click()">Buat penugasan</button></div>`;

  // perangkat lain (tidak ditugaskan hari ini)
  const others = new Set([...Object.keys(S.members), ...Object.keys(S.latest)]);
  ev.forEach((r) => others.delete(r.phone));
  const list = [...others].sort((a, b) => (S.latest[b]?.at || 0) - (S.latest[a]?.at || 0));
  $('#devCards').innerHTML = list.map((p) => memberCard(p, null)).join('') || '<div class="muted">-</div>';
  $$('.mcard').forEach((el) => el.onclick = (e) => { if (!e.target.closest('button,a')) selectMember(el.dataset.p, true); });
  $$('[data-route]').forEach((b) => b.onclick = () => showRoute(b.dataset.route));

  renderAlerts(ev);
}

function popupHtml(phone, t, r, st) {
  const name = S.members[phone]?.name || t.name || phone;
  return `<b>${esc(name)}</b> <span class="badge ${st.cls}">${esc(st.label)}</span><br>
    Update: ${t.at ? clock(t.at) + ' (' + ago(t.at) + ')' : '-'}<br>
    Baterai: ${t.bat != null ? t.bat + '%' + (t.chg ? ' ⚡' : '') : '-'} · Akurasi: ${t.acc ? Math.round(t.acc) + ' m' : '-'}
    ${r?.nearest ? `<br>Ke <b>${esc(r.nearest.site)}</b>: ${C.fmtDist(r.nearest.dist)} ${r.arrived ? '✅' : ''}` : ''}<br>
    <a target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lon}">🧭 Navigasi ke sini</a>`;
}

function memberCard(phone, r) {
  const t = S.latest[phone];
  const m = S.members[phone];
  const name = m?.name || t?.name || C.prettyPhone(phone);
  const st = statusOf(t);
  let arr = '';
  if (r) {
    if (r.noCoords) arr = '<span class="badge b-warn">Titik lokasi belum ada</span>';
    else if (!t) arr = '';
    else arr = r.arrived ? '<span class="badge b-ok">✅ Sudah sampai</span>' : `<span class="badge b-warn">🚶 ${C.fmtDist(r.nearest?.dist)} lagi</span>`;
  }
  const nav = C.hasLL(t) ? `<a class="btn sm" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lon}">🧭 Navigasi</a>` : '';
  const wa = `<a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/${phone}">💬 WA</a>`;
  const rt = t ? `<button class="btn sm" data-route="${phone}">🛣️ Rute</button>` : '';
  return `<div class="card mcard ${S.sel === phone ? 'sel' : ''}" data-p="${phone}">
    <div class="mhead"><div class="avatar" style="background:${colorOf(name)}">${esc(initials(name))}</div>
      <div><div class="mname">${esc(name)}</div><div class="mmeta">${r ? 'Site: ' + esc(r.sites.map((s) => s.site).join(', ')) : esc(C.prettyPhone(phone))}</div></div>
      <span class="badge ${st.cls} ml">${esc(st.label)}</span></div>
    ${t ? `<div class="mbody"><span>🕒 ${t.at ? clock(t.at) : '-'}</span><span>🔋 ${t.bat != null ? t.bat + '%' : '-'}${t.chg ? '⚡' : ''}</span><span>🎯 ${t.acc ? Math.round(t.acc) + ' m' : '-'}</span>${t.model ? `<span>📱 ${esc(t.model)}</span>` : ''}</div>` : '<div class="mbody"><span>Belum install aplikasi / belum mengisi nomor ini</span></div>'}
    ${arr ? `<div class="mstate">${arr}</div>` : ''}<div class="mact">${rt}${nav}${wa}</div></div>`;
}

function selectMember(phone, fly) {
  S.sel = phone;
  $$('.mcard').forEach((el) => el.classList.toggle('sel', el.dataset.p === phone));
  const t = S.latest[phone];
  if (fly && C.hasLL(t)) {
    if (innerWidth <= 900) $('#v-map').scrollTo({ top: 0, behavior: 'smooth' });
    map.flyTo([t.lat, t.lon], Math.max(map.getZoom(), 16), { duration: 0.6 });
    setTimeout(() => pinByPhone[phone]?.openPopup(), 650);
  }
}

function renderAlerts(ev) {
  const out = [];
  const now = Date.now();
  for (const [p, m] of Object.entries(S.members)) {
    const t = S.latest[p];
    if (!t) continue;
    const st = statusOf(t);
    const was = S.prevOnline[p];
    S.prevOnline[p] = st.k !== 'off';
    if (st.k === 'off') {
      out.push(`<div class="alert">📵 ${esc(m.name)} offline<small>Update terakhir ${clock(t.at)} (${ago(t.at)}). HP mati, tidak ada sinyal, atau aplikasi dimatikan.</small></div>`);
      if (was === true) toast(`⚠️ ${m.name} baru saja offline`, 5000);
    } else if (t.gps === false) out.push(`<div class="alert warn">📡 ${esc(m.name)}: GPS dimatikan<small>Minta nyalakan Lokasi di HP.</small></div>`);
    else if (t.bat != null && t.bat <= 15 && !t.chg && now - t.at < 3600000) out.push(`<div class="alert warn">🪫 Baterai ${esc(m.name)} tinggal ${t.bat}%</div>`);
  }
  for (const r of ev) if (r.noDevice) out.push(`<div class="alert warn">📲 ${esc(r.name)} ditugaskan tapi belum install aplikasi</div>`);
  $('#alerts').innerHTML = out.slice(0, 5).join('') + (out.length > 5 ? `<div class="alert warn">+${out.length - 5} peringatan lain</div>` : '');
}

// ----- rute / jejak -----
const route = { phone: null };
async function showRoute(phone, day) {
  day = day || S.today;
  route.phone = phone;
  const name = S.members[phone]?.name || phone;
  const docs = S.teams.filter((t) => C.normPhone(t.phone) === phone);
  const [t0, t1] = C.dayRange(day);
  $('#routeBar').classList.remove('hidden');
  $('#routeDate').value = day;
  $('#routeInfo').textContent = `Memuat rute ${name}…`;
  let pts = [];
  try {
    for (const d of docs) {
      const qs = await getDocs(query(collection(db, 'teams', d.id, 'track'), where('at', '>=', t0), where('at', '<', t1), orderBy('at')));
      qs.forEach((x) => pts.push(x.data()));
    }
  } catch (e) { console.error(e); toast('Gagal memuat rute'); }
  pts = pts.filter((p) => C.hasLL(p)).sort((a, b) => a.at - b.at);
  layerRoute.clearLayers();
  if (!pts.length) { $('#routeInfo').textContent = `${name}: belum ada jejak di tanggal ini`; return; }
  let km = 0;
  for (let i = 1; i < pts.length; i++) km += C.distM(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
  const ll = pts.map((p) => [p.lat, p.lon]);
  L.polyline(ll, { color: colorOf(name), weight: 5, opacity: 0.85 }).addTo(layerRoute);
  pts.forEach((p, i) => L.circleMarker([p.lat, p.lon], { radius: i === 0 || i === pts.length - 1 ? 7 : 4, color: '#fff', weight: 2, fillColor: i === 0 ? '#3b82f6' : i === pts.length - 1 ? '#ef4444' : colorOf(name), fillOpacity: 1 })
    .bindTooltip(`${clock(p.at)}${p.bat != null ? ' · 🔋' + p.bat + '%' : ''}`).addTo(layerRoute));
  map.fitBounds(ll, { padding: [50, 50], maxZoom: 17 });
  $('#routeInfo').textContent = `${name}: ${pts.length} titik · ${C.fmtDist(km)} · ${clock(pts[0].at)}–${clock(pts[pts.length - 1].at)}`;
}
function clearRoute() { route.phone = null; layerRoute.clearLayers(); $('#routeBar').classList.add('hidden'); }

// ---------- PENUGASAN ----------
function renderAssign() {
  const el = $('#asList');
  if (!el) return;
  const ev = C.evaluate(S.asSel, S.members, S.latest, S.cfg);
  if (!S.asSel.length) { el.innerHTML = `<div class="card empty">Belum ada penugasan untuk ${esc(dateLong(S.asDate))}.</div>`; return; }
  el.innerHTML = S.asSel.map((a) => {
    const has = C.hasLL(a);
    const coord = has ? `<span class="badge b-ok">📍 Titik terpasang</span> <span class="muted">${(+a.lat).toFixed(6)}, ${(+a.lon).toFixed(6)}</span>`
      : a.status === 'pending' ? '<span class="badge b-warn">⏳ Menunggu bot mengambil titik dari link</span>'
      : '<span class="badge b-bad">❗ Titik belum ada, klik Edit → Pilih titik di peta</span>';
    const chips = (a.members || []).map((p) => {
      const r = ev.find((x) => x.phone === C.normPhone(p));
      const nm = S.members[C.normPhone(p)]?.name || p;
      const s = r && S.asDate === S.today && r.nearest ? (r.arrived ? ' ✅' : ' · ' + C.fmtDist(r.nearest.dist)) : '';
      return `<span class="chip static">${esc(nm)}${s}</span>`;
    }).join('');
    return `<div class="card acard">
      <h4>${esc(a.site)}</h4>
      ${a.addr ? `<div class="addr">${esc(a.addr)}</div>` : ''}
      <div class="chips">${chips || '<span class="muted">Belum ada anggota</span>'}</div>
      <div class="coord">${coord}</div>
      <div class="mact">
        ${a.link ? `<a class="btn sm" href="${esc(a.link)}" target="_blank" rel="noopener">🔗 Link Maps</a>` : ''}
        ${has ? `<button class="btn sm" data-see="${a.id}">🗺️ Lihat</button>` : ''}
        <span class="ml"></span>
        <button class="btn sm" data-edit="${a.id}">Edit</button>
        <button class="btn sm danger" data-del="${a.id}">Hapus</button>
      </div></div>`;
  }).join('');
  $$('[data-edit]', el).forEach((b) => b.onclick = () => assignForm(S.asSel.find((a) => a.id === b.dataset.edit)));
  $$('[data-del]', el).forEach((b) => b.onclick = async () => {
    const a = S.asSel.find((x) => x.id === b.dataset.del);
    if (await confirmBox(`Hapus penugasan <b>${esc(a.site)}</b>?`)) safe(() => deleteDoc(doc(db, 'assignments', a.id)), 'Penugasan dihapus');
  });
  $$('[data-see]', el).forEach((b) => b.onclick = () => {
    const a = S.asSel.find((x) => x.id === b.dataset.see);
    showView('map'); setTimeout(() => map.flyTo([a.lat, a.lon], 17), 100);
  });
}

async function copyYesterday() {
  const prev = addDays(S.asDate, -1);
  const qs = await getDocs(query(collection(db, 'assignments'), where('date', '==', prev)));
  if (qs.empty) { toast('Tidak ada penugasan di ' + dateLong(prev)); return; }
  const exist = new Set(S.asSel.map((a) => a.site.toLowerCase()));
  const b = writeBatch(db); let n = 0;
  qs.forEach((d) => {
    const v = d.data();
    if (exist.has(String(v.site).toLowerCase())) return;
    b.set(doc(collection(db, 'assignments')), { ...v, date: S.asDate, createdAt: Date.now() + n++ });
  });
  if (!n) { toast('Semua lokasi kemarin sudah ada di tanggal ini'); return; }
  await safe(() => b.commit(), `${n} penugasan disalin`);
}

// form tambah/edit penugasan
function assignForm(a, keep) {
  const f = keep || { id: a?.id || null, site: a?.site || '', link: a?.link || '', addr: a?.addr || '', lat: a?.lat ?? null, lon: a?.lon ?? null, members: (a?.members || []).map(C.normPhone), status: a?.status || '' };
  const mem = Object.values(S.members).sort((x, y) => x.name.localeCompare(y.name));
  const has = C.hasLL(f);
  const c = openModal(`
    <h3>${f.id ? 'Edit' : 'Tambah'} lokasi · ${esc(dateLong(S.asDate))}</h3>
    <form id="asForm">
      <label>Nama site<input name="site" value="${esc(f.site)}" placeholder="mis. Permata Senayan" required></label>
      <label>Link Google Maps / koordinat<input name="link" value="${esc(f.link)}" placeholder="https://maps.app.goo.gl/…  atau  -6.2088, 106.8456"></label>
      <div class="coord" id="asCoord"></div>
      <div class="row gap wrap"><button class="btn sm" type="button" id="asPick">📍 Pilih titik di peta</button><span class="muted" style="font-size:12px">Untuk radius ${S.cfg.radius} m, pastikan titiknya tepat di lokasi.</span></div>
      <label>Alamat / catatan<input name="addr" value="${esc(f.addr)}" placeholder="opsional"></label>
      <div><b style="font-size:13px">Anggota tim</b><div class="chips" id="asMem">${mem.map((m) => `<span class="chip ${f.members.includes(m.phone) ? 'on' : ''}" data-p="${m.phone}">${esc(m.name)}</span>`).join('')}</div></div>
      <div class="modal-foot"><button class="btn" type="button" data-x>Batal</button><button class="btn primary" type="submit">Simpan</button></div>
    </form>`);
  const form = c.querySelector('#asForm');
  const showCoord = (msg) => {
    const ok = C.hasLL(f);
    $('#asCoord').innerHTML = msg || (ok ? `<span class="badge b-ok">📍 ${(+f.lat).toFixed(6)}, ${(+f.lon).toFixed(6)}</span>` : '<span class="muted">Titik belum ada</span>');
  };
  showCoord();
  const sync = () => { f.site = form.site.value; f.link = form.link.value.trim(); f.addr = form.addr.value; };
  form.link.addEventListener('change', async () => {
    sync();
    const v = f.link;
    if (!v) return;
    const p = C.parseCoords(v);
    if (p) { f.lat = p.lat; f.lon = p.lon; f.status = 'ok'; showCoord(); if (!f.addr) { const n = C.placeFromUrl(v); if (n) { f.addr = n; form.addr.value = n; } } return; }
    if (C.isShortMapsLink(v)) {
      f.status = 'pending';
      if (!has) { f.lat = null; f.lon = null; }
      showCoord('<span class="badge b-warn">⏳ Link pendek: titik akan diambil otomatis oleh bot (laptop bot harus menyala). Bisa juga klik "Pilih titik di peta".</span>');
      return;
    }
    const place = C.placeFromUrl(v) || v;
    showCoord('<span class="muted">Mencari alamat…</span>');
    const r = await geocode(place);
    if (r[0]) { f.lat = +r[0].lat; f.lon = +r[0].lon; f.status = 'ok'; if (!f.addr) { f.addr = r[0].display_name; form.addr.value = f.addr; } showCoord(`<span class="badge b-warn">📍 Perkiraan dari alamat: ${f.lat.toFixed(6)}, ${f.lon.toFixed(6)}. Cek lagi dengan "Pilih titik di peta".</span>`); }
    else showCoord('<span class="badge b-bad">Titik tidak ditemukan. Klik "Pilih titik di peta".</span>');
  });
  $$('#asMem .chip').forEach((ch) => ch.onclick = () => {
    const p = ch.dataset.p; ch.classList.toggle('on');
    f.members = ch.classList.contains('on') ? [...new Set([...f.members, p])] : f.members.filter((x) => x !== p);
  });
  c.querySelector('[data-x]').onclick = closeModal;
  c.querySelector('#asPick').onclick = () => { sync(); pickPoint(f, () => assignForm(null, f)); };
  form.onsubmit = async (e) => {
    e.preventDefault(); sync();
    if (!f.members.length) { toast('Pilih minimal satu anggota tim'); return; }
    const okC = C.hasLL(f);
    const data = { date: S.asDate, site: f.site.trim(), link: f.link, addr: f.addr.trim(), members: f.members,
      lat: okC ? +f.lat : null, lon: okC ? +f.lon : null,
      status: okC ? 'ok' : (C.isShortMapsLink(f.link) ? 'pending' : 'need'), updatedAt: Date.now() };
    await safe(() => f.id ? updateDoc(doc(db, 'assignments', f.id), data) : addDoc(collection(db, 'assignments'), { ...data, createdAt: Date.now() }), 'Penugasan disimpan');
    closeModal();
  };
}

async function geocode(q) {
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=id&q=' + encodeURIComponent(q), { headers: { 'Accept-Language': 'id' } });
    return r.ok ? await r.json() : [];
  } catch { return []; }
}

// peta pemilih titik
let pickMap;
function pickPoint(f, back) {
  const c = openModal(`
    <h3>Pilih titik lokasi</h3>
    <div class="row gap"><input id="pkQ" placeholder="Cari alamat / nama tempat" style="flex:1"><button class="btn" id="pkGo">Cari</button></div>
    <div id="pkRes" class="muted" style="font-size:12.5px;margin-top:6px"></div>
    <div id="pickMap"></div>
    <div class="row gap"><span class="muted" id="pkLL">Klik peta atau geser pin ke titik yang tepat.</span></div>
    <div class="modal-foot"><button class="btn" data-x>Batal</button><button class="btn primary" data-ok>Pakai titik ini</button></div>`, true);
  pickMap?.remove();
  const start = C.hasLL(f) ? [f.lat, f.lon] : [-6.2, 106.82];
  pickMap = L.map('pickMap').setView(start, C.hasLL(f) ? 18 : 11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(pickMap);
  L.control.layers({
    'Peta': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }),
    'Satelit': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19 }),
  }).addTo(pickMap);
  let cur = C.hasLL(f) ? { lat: f.lat, lon: f.lon } : null;
  const mk = L.marker(start, { draggable: true });
  const set = (ll) => { cur = { lat: ll.lat, lon: ll.lng }; mk.setLatLng(ll).addTo(pickMap); $('#pkLL').textContent = `📍 ${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}`; };
  if (cur) set(L.latLng(cur.lat, cur.lon));
  mk.on('dragend', () => set(mk.getLatLng()));
  pickMap.on('click', (e) => set(e.latlng));
  setTimeout(() => pickMap.invalidateSize(), 80);
  const q = c.querySelector('#pkQ');
  q.value = f.site || C.placeFromUrl(f.link) || '';
  const go = async () => {
    $('#pkRes').textContent = 'Mencari…';
    const r = await geocode(q.value);
    if (!r.length) { $('#pkRes').textContent = 'Tidak ditemukan. Geser peta manual.'; return; }
    $('#pkRes').innerHTML = r.map((x, i) => `<a href="#" data-i="${i}">${esc(x.display_name)}</a>`).join('<br>');
    $$('#pkRes a').forEach((a) => a.onclick = (e) => { e.preventDefault(); const x = r[+a.dataset.i]; pickMap.setView([+x.lat, +x.lon], 18); set(L.latLng(+x.lat, +x.lon)); });
  };
  c.querySelector('#pkGo').onclick = go;
  q.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
  c.querySelector('[data-x]').onclick = () => back();
  c.querySelector('[data-ok]').onclick = () => {
    if (!cur) { toast('Klik peta dulu untuk memilih titik'); return; }
    f.lat = cur.lat; f.lon = cur.lon; f.status = 'ok'; back();
  };
}

// ---------- TIM ----------
function renderTeam() {
  const mem = Object.values(S.members).sort((a, b) => a.name.localeCompare(b.name));
  $('#tmList').innerHTML = mem.length ? mem.map((m) => {
    const t = S.latest[m.phone]; const st = statusOf(t);
    return `<div class="tr"><div class="avatar" style="background:${colorOf(m.name)}">${esc(initials(m.name))}</div>
      <div class="grow"><div class="t1">${esc(m.name)}</div><div class="t2">${esc(C.prettyPhone(m.phone))}${t ? ` · update ${ago(t.at)} · 🔋${t.bat ?? '-'}% · v${t.ver || '?'}` : ''}</div></div>
      <span class="badge ${st.cls}">${esc(st.label)}</span>
      <button class="btn sm" data-me="${m.phone}">Edit</button><button class="btn sm danger" data-md="${m.phone}">Hapus</button></div>`;
  }).join('') : '<div class="empty">Belum ada anggota</div>';
  $$('[data-me]').forEach((b) => b.onclick = () => memberForm(S.members[b.dataset.me]));
  $$('[data-md]').forEach((b) => b.onclick = async () => {
    const m = S.members[b.dataset.md];
    if (await confirmBox(`Hapus anggota <b>${esc(m.name)}</b>?`)) safe(() => deleteDoc(doc(db, 'members', m.id)), 'Anggota dihapus');
  });

  const unk = S.teams.filter((t) => !S.members[C.normPhone(t.phone)]).sort((a, b) => (b.at || 0) - (a.at || 0));
  $('#tmUnknown').innerHTML = unk.length ? unk.map((t) => `<div class="tr"><div class="grow"><div class="t1">${esc(t.name || '(tanpa nama)')}</div>
      <div class="t2">${esc(C.prettyPhone(t.phone) || 'tanpa nomor')} · ${esc(t.model || '')} · update ${ago(t.at)}</div></div>
      ${t.phone ? `<button class="btn sm" data-add="${t.id}">Jadikan anggota</button>` : ''}<button class="btn sm danger" data-rm="${t.id}">Hapus perangkat</button></div>`).join('')
    : '<div class="empty">Semua perangkat sudah cocok ✅</div>';
  $$('#tmUnknown [data-add]').forEach((b) => b.onclick = () => { const t = S.teams.find((x) => x.id === b.dataset.add); memberForm({ name: t.name, phone: C.normPhone(t.phone) }, true); });
  $$('#tmUnknown [data-rm]').forEach((b) => b.onclick = async () => {
    if (await confirmBox('Hapus perangkat ini dari daftar? (Kalau aplikasinya masih aktif, perangkat akan muncul lagi.)')) safe(() => deleteDoc(doc(db, 'teams', b.dataset.rm)), 'Perangkat dihapus');
  });
}

function memberForm(m, isNew) {
  const editing = m && !isNew;
  const c = openModal(`<h3>${editing ? 'Edit' : 'Tambah'} anggota</h3>
    <form id="mf"><label>Nama<input name="name" value="${esc(m?.name || '')}" required></label>
    <label>Nomor WA<input name="phone" value="${esc(m ? C.prettyPhone(m.phone) : '')}" inputmode="tel" placeholder="08xx" required></label>
    <div class="modal-foot"><button class="btn" type="button" data-x>Batal</button><button class="btn primary">Simpan</button></div></form>`);
  c.querySelector('[data-x]').onclick = closeModal;
  c.querySelector('#mf').onsubmit = async (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim(), phone = C.normPhone(e.target.phone.value);
    if (phone.length < 10) { toast('Nomor WA tidak valid'); return; }
    await safe(async () => {
      if (editing && m.id !== phone) await deleteDoc(doc(db, 'members', m.id));
      await setDoc(doc(db, 'members', phone), { name, phone, createdAt: m?.createdAt || Date.now() }, { merge: true });
    }, 'Anggota disimpan');
    closeModal();
  };
}

function bulkMembers() {
  const c = openModal(`<h3>Tempel daftar anggota</h3>
    <p class="hint" style="margin:0 0 6px">Satu orang per baris, contoh:<br><code>1. Boy = 081200001111</code></p>
    <form id="bf"><textarea name="t" rows="9" placeholder="1. Nama = 08xx"></textarea><div class="muted" id="bfPrev"></div>
    <div class="modal-foot"><button class="btn" type="button" data-x>Batal</button><button class="btn primary">Simpan semua</button></div></form>`);
  const f = c.querySelector('#bf');
  f.t.oninput = () => { const l = C.parseMemberList(f.t.value); $('#bfPrev').textContent = l.length ? 'Terbaca: ' + l.map((x) => x.name + ' (' + C.prettyPhone(x.phone) + ')').join(', ') : ''; };
  c.querySelector('[data-x]').onclick = closeModal;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const l = C.parseMemberList(f.t.value);
    if (!l.length) { toast('Tidak ada baris yang terbaca'); return; }
    const b = writeBatch(db);
    l.forEach((x, i) => b.set(doc(db, 'members', x.phone), { name: x.name, phone: x.phone, createdAt: Date.now() + i }, { merge: true }));
    await safe(() => b.commit(), l.length + ' anggota disimpan');
    closeModal();
  };
}

// ---------- TEGURAN ----------
function renderTpl() {
  const sample = { tag: '@Boy @Dimas', nama: 'Boy, Dimas', jarak: '3,2 km', site: 'Permata Senayan' };
  for (const type of ['remind', 'arrive']) {
    const list = S.tpl.filter((t) => t.type === type).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const id = type === 'remind' ? 'Remind' : 'Arrive';
    $('#cnt' + id).textContent = `(${list.length})`;
    $('#tpl' + id + 'List').innerHTML = list.map((t) => `<div class="tpl"><div class="txt">${esc(t.text)}<span class="pv">Contoh: ${esc(C.fillTemplate(t.text, sample))}</span></div>
      <button class="btn sm" data-te="${t.id}">Edit</button><button class="btn sm danger" data-td="${t.id}">Hapus</button></div>`).join('') || '<div class="empty">Belum ada kalimat</div>';
  }
  $$('[data-te]').forEach((b) => b.onclick = () => {
    const t = S.tpl.find((x) => x.id === b.dataset.te);
    const c = openModal(`<h3>Edit kalimat</h3><form id="tf"><textarea name="text" rows="3" required>${esc(t.text)}</textarea>
      <div class="modal-foot"><button class="btn" type="button" data-x>Batal</button><button class="btn primary">Simpan</button></div></form>`);
    c.querySelector('[data-x]').onclick = closeModal;
    c.querySelector('#tf').onsubmit = async (e) => { e.preventDefault(); await safe(() => updateDoc(doc(db, 'templates', t.id), { text: e.target.text.value.trim() }), 'Disimpan'); closeModal(); };
  });
  $$('[data-td]').forEach((b) => b.onclick = async () => {
    const t = S.tpl.find((x) => x.id === b.dataset.td);
    if (S.tpl.filter((x) => x.type === t.type).length <= 1) { toast('Sisakan minimal 1 kalimat'); return; }
    if (await confirmBox('Hapus kalimat ini?')) safe(() => deleteDoc(doc(db, 'templates', t.id)), 'Kalimat dihapus');
  });
}
async function addTpl(type) {
  const ta = $(type === 'remind' ? '#tplRemind' : '#tplArrive');
  const text = ta.value.trim();
  if (!text) return;
  if (!text.includes('{tag}')) toast('Tips: pakai {tag} supaya nama tim ter-tag', 3500);
  await safe(() => addDoc(collection(db, 'templates'), { type, text, createdAt: Date.now() }), 'Kalimat ditambahkan');
  ta.value = '';
}

// ---------- PENGENDALI ----------
function renderCtrl() {
  const list = [...S.ctrl].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  $('#ctrlList').innerHTML = list.map((c) => `<div class="tr"><div class="avatar" style="background:${colorOf(c.name)}">${esc(initials(c.name))}</div>
    <div class="grow"><div class="t1">${esc(c.name)}</div><div class="t2">${esc(C.prettyPhone(c.phone))}</div></div>
    <button class="btn sm danger" data-cd="${c.id}">Hapus</button></div>`).join('') || '<div class="empty">Belum ada pengendali. Bot tidak akan menanggapi siapa pun.</div>';
  $$('[data-cd]').forEach((b) => b.onclick = async () => {
    const c = S.ctrl.find((x) => x.id === b.dataset.cd);
    if (await confirmBox(`Hapus <b>${esc(c.name)}</b> (${esc(C.prettyPhone(c.phone))}) dari pengendali bot?`)) safe(() => deleteDoc(doc(db, 'controllers', c.id)), 'Pengendali dihapus');
  });
}
async function addCtrl(e) {
  e.preventDefault();
  const name = $('#ctrlName').value.trim(), phone = C.normPhone($('#ctrlPhone').value);
  if (phone.length < 10) { toast('Nomor WA tidak valid'); return; }
  await safe(() => setDoc(doc(db, 'controllers', phone), { name, phone, createdAt: Date.now() }), 'Pengendali ditambahkan');
  e.target.reset();
}

// ---------- PENGATURAN ----------
function fillCfgForm() {
  const f = $('#cfgForm');
  if (!f || f.contains(document.activeElement)) return;
  for (const k of ['radius', 'sendMin', 'remindMin', 'remindMax', 'offlineMin', 'group', 'activeFrom', 'activeTo']) if (f[k]) f[k].value = S.cfg[k] ?? '';
  renderApk();
}
let apkInfo = null;
async function renderApk() {
  if (!apkInfo) {
    try { apkInfo = await (await fetch('download/version.json?t=' + Date.now())).json(); } catch { apkInfo = {}; }
  }
  const u = apkInfo.url ? new URL(apkInfo.url, location.href).href : '';
  $('#apkInfo').innerHTML = `<dl class="kv"><dt>Versi terbaru</dt><dd>${esc(apkInfo.name || '-')}</dd>
    <dt>Link download</dt><dd>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>` : 'belum tersedia'}</dd></dl>
    ${u ? `<div class="row gap" style="margin-top:12px"><button class="btn sm" id="apkCopy">Salin link</button><a class="btn sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent('Install aplikasi Tim Tracker dari link ini ya: ' + u)}">Bagikan via WA</a></div>
    <p class="hint" style="margin-top:10px">Kirim link ini ke tim untuk install. Kalau ada versi baru, aplikasi di HP tim otomatis menampilkan tombol Update.</p>` : ''}`;
  const b = $('#apkCopy');
  if (b) b.onclick = () => navigator.clipboard.writeText(u).then(() => toast('Link disalin'));
}
async function saveCfg(e) {
  e.preventDefault();
  const f = e.target;
  const v = {};
  for (const k of ['radius', 'sendMin', 'remindMin', 'remindMax', 'offlineMin']) v[k] = Math.max(1, +f[k].value || C.DEFAULT_CONFIG[k]);
  for (const k of ['group', 'activeFrom', 'activeTo']) v[k] = f[k].value.trim() || C.DEFAULT_CONFIG[k];
  await safe(() => setDoc(doc(db, 'config', 'app'), v, { merge: true }), 'Pengaturan disimpan');
  document.activeElement?.blur();
}

function renderBot() {
  const b = S.bot;
  const pill = $('#botPill');
  const alive = b && Date.now() - (b.at || 0) < 3 * 60000;
  let txt = 'Bot: offline', cls = 'bad';
  if (alive && b.wa === 'open') { txt = b.paused ? 'Bot: dijeda' : 'Bot: online'; cls = b.paused ? 'warn' : 'ok'; }
  else if (alive && b.wa === 'qr') { txt = 'Bot: perlu scan QR'; cls = 'warn'; }
  else if (alive) { txt = 'Bot: menyambung…'; cls = 'warn'; }
  pill.textContent = txt; pill.className = 'pill ' + cls;
  $('#botInfo').innerHTML = b ? `<dl class="kv">
      <dt>Status</dt><dd>${esc(txt.replace('Bot: ', ''))}${alive ? '' : ' (laptop mati / bot dimatikan?)'}</dd>
      <dt>Terakhir aktif</dt><dd>${b.at ? clock(b.at) + ' · ' + ago(b.at) : '-'}</dd>
      <dt>Grup WA</dt><dd>${b.groupOk ? '✅ ' + esc(b.group) : '❌ Grup "' + esc(S.cfg.group) + '" belum ditemukan. Pastikan nomor bot sudah masuk grup.'}</dd>
      <dt>Nomor bot</dt><dd>${esc(b.me ? C.prettyPhone(b.me) : '-')}</dd>
      <dt>Versi bot</dt><dd>${esc(b.ver || '-')}</dd></dl>`
    : '<p class="muted">Bot belum pernah dijalankan.</p>';
}

function renderLogs() {
  $('#logList').innerHTML = S.logs.map((l) => `<div><time>${l.at ? new Date(l.at).toLocaleString('id-ID', { timeZone: C.TZ, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</time>${esc(l.text)}</div>`).join('') || '<div class="muted">Belum ada aktivitas</div>';
}
