// Logika bersama: dipakai website admin DAN bot WA (salinan di Tim_Tracker/bot/common.js).
// Jangan pakai API khusus browser/Node di file ini.

export const TZ = 'Asia/Jakarta';

export const DEFAULT_CONFIG = {
  radius: 20,          // meter: dianggap sudah sampai
  sendMin: 5,          // menit: HP tim kirim lokasi
  remindMin: 15,       // menit: jarak antar teguran
  remindMax: 8,        // maksimal teguran per tim per hari
  offlineMin: 20,      // menit tanpa update = offline
  group: 'Support Vgreen',
  activeFrom: '06:00', // teguran hanya dikirim di jam ini
  activeTo: '22:00',
  apkUrl: '',
  apkVer: 0,
};

// Normalisasi nomor HP Indonesia -> 62xxxxxxxx
export function normPhone(s) {
  let d = String(s ?? '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('0')) d = '62' + d.slice(1);
  else if (d.startsWith('8')) d = '62' + d;
  return d;
}

// 6281200001111 -> 0812-0000-1111
export function prettyPhone(p) {
  let d = normPhone(p);
  if (d.startsWith('62')) d = '0' + d.slice(2);
  return d.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3');
}

// Jarak dua titik (meter)
export function distM(lat1, lon1, lat2, lon2) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function fmtDist(m) {
  if (m == null || !isFinite(m)) return '-';
  if (m < 1000) return Math.round(m) + ' m';
  return (m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',') + ' km';
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const okLat = (v) => num(v) && Math.abs(v) <= 90;
const okLon = (v) => num(v) && Math.abs(v) <= 180;
export const hasLL = (o) => !!o && okLat(o.lat) && okLon(o.lon);

// Ambil koordinat dari link/teks Google Maps. null kalau tidak ada.
export function parseCoords(text) {
  const s = decodeURIComponent(String(text || '').replace(/\+/g, ' '));
  const pats = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,                         // titik tempat (paling akurat)
    /[?&](?:q|query|ll|destination|daddr|center|sll)=(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,                                      // tengah peta
    /^\s*(-?\d{1,2}\.\d{3,})\s*[, ]\s*(-?\d{1,3}\.\d{3,})\s*$/,          // "-6.2, 106.8"
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m) {
      const lat = +m[1], lon = +m[2];
      if (okLat(lat) && okLon(lon)) return { lat, lon };
    }
  }
  return null;
}

export function isShortMapsLink(u) {
  return /(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\//i.test(String(u || ''));
}

// Nama/alamat tempat dari link .../maps/place/<nama>/...
export function placeFromUrl(u) {
  const m = String(u || '').match(/\/maps\/place\/([^/?#]+)/);
  if (!m) return '';
  try { return decodeURIComponent(m[1].replace(/\+/g, ' ')).trim(); } catch { return ''; }
}

// Tanggal hari ini (WIB) -> '2026-12-12'
export function dayStr(ms = Date.now(), tz = TZ) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  return p; // en-CA = YYYY-MM-DD
}

// Jam:menit sekarang (WIB) dalam menit sejak 00:00
export function minuteOfDay(ms = Date.now(), tz = TZ) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  const [h, m] = p.split(':').map(Number);
  return h * 60 + m;
}

export function hmToMin(s) {
  const m = String(s || '').match(/^(\d{1,2}):(\d{2})$/);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}

export function inActiveHours(cfg, ms = Date.now()) {
  const a = hmToMin(cfg.activeFrom), b = hmToMin(cfg.activeTo);
  if (a == null || b == null) return true;
  const x = minuteOfDay(ms);
  return a <= b ? (x >= a && x < b) : (x >= a || x < b);
}

// Awal & akhir hari (WIB, UTC+7 tanpa DST) dalam ms
export function dayRange(day) {
  const t0 = Date.parse(day + 'T00:00:00+07:00');
  return [t0, t0 + 86400000];
}

// Isi kalimat teguran: {tag} {nama} {jarak} {site} {menit}
export function fillTemplate(t, v) {
  return String(t || '').replace(/\{(\w+)\}/g, (all, k) => (v[k] != null ? String(v[k]) : all));
}

// Pilih kalimat acak, hindari yang terakhir dipakai
export function pickTemplate(list, lastId) {
  if (!list.length) return null;
  const pool = list.length > 1 ? list.filter((t) => t.id !== lastId) : list;
  return pool[Math.floor(Math.random() * pool.length)];
}

// Posisi terbaru per nomor HP (satu orang bisa punya beberapa dokumen kalau install ulang)
export function latestByPhone(teams) {
  const out = {};
  for (const t of teams) {
    const p = normPhone(t.phone);
    if (!p) continue;
    if (!out[p] || (t.at || 0) > (out[p].at || 0)) out[p] = t;
  }
  return out;
}

/**
 * Hitung status semua anggota yang punya penugasan di hari itu.
 * assignments: [{id, site, lat, lon, members:[phone]}]
 * members: {phone: {name, phone}}
 * teams: hasil latestByPhone
 * -> [{phone, name, sites:[...], nearest:{site, dist, id}, arrived, at, acc, online, noDevice, noCoords}]
 */
export function evaluate(assignments, members, teams, cfg, now = Date.now()) {
  const byPhone = {};
  for (const a of assignments) {
    for (const p0 of a.members || []) {
      const p = normPhone(p0);
      (byPhone[p] ||= []).push(a);
    }
  }
  const res = [];
  for (const [phone, sites] of Object.entries(byPhone)) {
    const m = members[phone] || { name: prettyPhone(phone), phone };
    const t = teams[phone];
    const r = { phone, name: m.name, sites, nearest: null, arrived: false, at: t?.at || 0, acc: t?.acc, bat: t?.bat,
      online: !!t && now - (t.at || 0) <= (cfg.offlineMin || 20) * 60000, noDevice: !t, noCoords: false };
    const withC = sites.filter((s) => okLat(s.lat) && okLon(s.lon));
    r.noCoords = withC.length === 0;
    if (hasLL(t) && withC.length) {
      for (const s of withC) {
        const d = distM(t.lat, t.lon, s.lat, s.lon);
        if (!r.nearest || d < r.nearest.dist) r.nearest = { site: s.site, dist: d, id: s.id };
      }
      // toleransi akurasi GPS (maks 30 m) supaya yang sudah di lokasi tidak ikut ditegur
      const tol = Math.min(Math.max(+t.acc || 0, 0), 30);
      r.arrived = r.nearest.dist <= (cfg.radius || 20) + tol;
    }
    res.push(r);
  }
  res.sort((a, b) => a.name.localeCompare(b.name));
  return res;
}

export const DEFAULT_TEMPLATES = {
  remind: [
    '{tag} posisi masih {jarak} dari {site} nih, gas ya 🙏',
    '{tag} udah sampe {site} belum? Di sistem masih {jarak} lagi',
    'Cek dulu {tag}, masih {jarak} ke lokasi {site}, jangan kelamaan ya',
    '{tag} lokasi {site} masih {jarak} lagi, tolong segera merapat',
    'Halo {tag}, update dong posisinya, masih {jarak} dari {site}',
    '{tag} jangan lupa ke {site} ya, sekarang masih {jarak}',
    'Bro {tag}, {site} masih {jarak} lagi nih, ditunggu ya',
    '{tag} sudah jalan ke {site}? Posisi terakhir masih {jarak}',
    'Ingetin lagi {tag}, target hari ini {site}, masih {jarak} 🙏',
    '{tag} mohon segera ke {site}, jarak masih {jarak}',
  ],
  arrive: [
    'Mantap {tag}, sudah sampai {site} ✅',
    'Oke {tag} sudah di lokasi {site}, lanjut semangat kerjanya 💪',
    'Siap {tag}, terpantau sudah di {site} 👍',
    'Nah gitu {tag}, sudah sampai {site}, gas lanjut ✅',
  ],
};

// Ambil daftar "Nama = 08xx" dari teks tempelan (satu orang per baris)
export function parseMemberList(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/(\+?\d[\d\s-]{8,}\d)/);
    if (!m) continue;
    const phone = normPhone(m[1]);
    const name = line.replace(m[1], '').replace(/^\s*\d+[.)]\s*/, '').replace(/[=:\-–]+\s*$/, '').replace(/\s*[=:\-–]+\s*/g, ' ').trim();
    if (phone.length >= 10 && name) out.push({ name, phone });
  }
  return out;
}
