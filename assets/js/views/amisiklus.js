/* Siklus AMI: penetapan lingkup indikator per auditee, timeline tahapan, dan monitoring kemajuan.
   Yang menetapkan tanggal, lingkup, dan penguncian adalah SPM (peran admin); peran lain hanya melihat.
   Data: dokumen "siklus-<tahun>" di koleksi settings (aturan Firestore settings: baca anggota, tulis SPM), sehingga tidak perlu koleksi baru.
   Bentuk dokumen: { id, tahun, gelombang: [{ id, nama, mulai, tahap: [{ k, nama, pj, mulai, hari, kunci }], baris: [{ auditee, lingkup: { mode: 'semua'|'sebagian', ids: [] } }] }] }.
   Tanpa dokumen siklus, semua indikator aktif ikut AMI (perilaku lama). */
import { detail as detailIndikator } from './indikator.js';
import { S, ctx, icon, esc, toast, openDrawer, closeDrawer, semuaSettings, spmLevel, save, remove, addLog, eAuditee } from '../app.js';
import { buatPotret, cekAmiSelesai, ubahJadwalLive } from './arsip.js';
import { chart, AX, countUp } from '../charts.js';
import { izinHapus, panelPersetujuan } from './persetujuan.js';
import { DB } from '../db.js';
import { UNITS, UNIT, SUMBER, AUDITORS } from '../seed.js';
const TEMUAN_W = { 'Terlampaui': '#0ea5e9', 'Sesuai': '#10b981', 'Observasi': '#f5a524', 'KTS Minor': '#fb923c', 'KTS Mayor': '#f0616d' };
import { active, isAkr, sumberTags } from './common.js';
import { tgl, today, tg, temuanTahun, berjalan, tahunAktif } from './siklus-core.js';

const DASAR = [
  { k: 'tetap', nama: 'Penetapan lingkup, jadwal, dan auditor', pj: 'SPM', hari: 7 },
  { k: 'ed', nama: 'Evaluasi diri dan unggah bukti', pj: 'Auditee', hari: 14 },
  { k: 'dok', nama: 'Pemeriksaan dokumen', pj: 'Auditor', hari: 7 },
  { k: 'lap', nama: 'Audit lapangan', pj: 'Auditor, Auditee', hari: 5 },
  { k: 'ba', nama: 'Berita Acara dan rapat penutup', pj: 'Auditor, SPM', hari: 3 },
  { k: 'tk', nama: 'Tindakan koreksi unit dan verifikasi', pj: 'Auditee, Auditor', hari: 30 }
];
const adaSPM = () => spmLevel();
const tambah = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const selisih = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
export const selesai = (t) => tambah(t.mulai, Math.max(1, +t.hari || 1) - 1);

export const daftarSiklus = () => S.siklus || [];
export const siklusTahun = (y) => daftarSiklus().find(s => s.tahun === y) || null;

/** Gelombang terakhir yang memuat auditee tertentu, atau null bila siklus belum menetapkan. */
export function gelombangUnit(unit, y = berjalan()) {
  const s = siklusTahun(y); if (!s) return null;
  const g = (s.gelombang || []).filter(x => (x.baris || []).some(b => b.auditee === unit));
  return g.length ? g[g.length - 1] : null;
}
export function barisUnit(unit, y = berjalan()) { const g = gelombangUnit(unit, y); return g ? g.baris.find(b => b.auditee === unit) : null; }

/** Indikator masuk lingkup AMI siklus berjalan? Tanpa penetapan SPM, semua indikator aktif ikut (perilaku lama). */
export function dalamLingkup(i, y = berjalan()) {
  const b = barisUnit(i.unit, y);
  if (!b || !b.lingkup || b.lingkup.mode !== 'sebagian') return true;
  return (b.lingkup.ids || []).includes(i.id);
}
/** Tenggat bawaan tindakan koreksi = akhir tahap 'Tindakan koreksi unit dan verifikasi' pada siklus unit (diatur SPM), atau null bila belum ada. */
export function tenggatTK(unit, y = berjalan()) { const g = gelombangUnit(unit, y), t = g && g.tahap.find(x => x.k === 'tk'); return t ? selesai(t) : null; }
export const lingkupUnit = (unit, y = berjalan()) => active().filter(i => i.unit === unit && dalamLingkup(i, y));

/** Isian terkunci bila SPM mengunci tahap itu dan batasnya lewat. 'ed' = evaluasi diri auditee, 'lap' = audit lapangan auditor. SPM tidak pernah terkunci. */
export function terkunci(i, k) {
  if (adaSPM()) return false;
  const g = gelombangUnit(i.unit); if (!g) return false;
  const t = g.tahap.find(x => x.k === k);
  return !!(t && t.kunci && today() > selesai(t));
}

function hitungUlang(g) { let t = g.mulai; g.tahap.forEach(x => { x.mulai = t; t = tambah(t, Math.max(1, +x.hari || 1)); }); }

async function simpan(s, aksi) {
  const i = S.siklus.findIndex(x => x.id === s.id); if (i >= 0) S.siklus[i] = s; else S.siklus.push(s);
  try { await DB.put('settings', s, semuaSettings()); } catch (e) { toast('Gagal menyimpan siklus: ' + e.message); return false; }
  await sinkronJadwal(s);
  return true;
}

/** Jadwal AMI (koleksi ami) diturunkan dari siklus: tiap auditee yang punya auditor mendapat satu baris jadwal; tanggal awal = awal tahap audit lapangan (bisa diubah per jadwal lewat tombol Ubah).
    Jadwal yang sudah ada tidak dipindah tanggalnya. SPM mengatur semuanya di sini, tidak ada pintu masuk kedua. */
function isiAuditor(s) {
  const p = 'AMI-' + String(s.tahun).slice(2);
  (s.gelombang || []).forEach(g => (g.baris || []).forEach(b => { if (!b.auditor) { const a = S.ami.find(x => x.auditee === b.auditee && String(x.id).startsWith(p)); b.auditor = a ? (a.auditor || []).slice() : []; } }));
}
async function sinkronJadwal(s) {
  const p = 'AMI-' + String(s.tahun).slice(2); isiAuditor(s);
  for (const g of s.gelombang || []) {
    const lap = (g.tahap || []).find(t => t.k === 'lap') || g.tahap[g.tahap.length - 1], tgl = lap ? lap.mulai : g.mulai;
    for (const b of g.baris || []) {
      const ada = S.ami.find(a => a.auditee === b.auditee && String(a.id).startsWith(p)), aud = b.auditor || [];
      if (!ada) { if (!aud.length) continue; const n = S.ami.filter(a => String(a.id).startsWith(p)).map(a => +String(a.id).slice(7) || 0); await save('ami', { id: p + '-' + String(Math.max(0, ...n) + 1).padStart(2, '0'), auditee: b.auditee, auditor: aud.slice(), tgl, status: 'Terjadwal' }); continue; }
      if (ada.status === 'Selesai') continue;
      if (aud.length !== (ada.auditor || []).length || aud.some((x, i) => x !== ada.auditor[i])) { ada.auditor = aud.slice(); await save('ami', ada); }
    }
  }
}

/** Susun siklus awal dari jadwal AMI yang sudah ada: jadwal berjarak lebih dari 30 hari dipisah menjadi gelombang. */
function buatDariJadwal(y) {
  const yy = String(y).slice(2), rows = S.ami.filter(a => a.id.startsWith('AMI-' + yy)).sort((a, b) => a.tgl.localeCompare(b.tgl));
  const grup = [];
  rows.forEach(a => { const g = grup[grup.length - 1]; if (g && selisih(g[0].tgl, a.tgl) <= 30) g.push(a); else grup.push([a]); });
  if (!grup.length) grup.push([]);
  const mundur = DASAR.slice(0, 3).reduce((n, t) => n + t.hari, 0);
  return { id: 'siklus-' + y, tahun: y, gelombang: grup.map((g, n) => {
    const w = { id: 'G' + (n + 1), nama: grup.length > 1 ? 'Tahap ' + (n + 1) : 'Siklus ' + y, mulai: g.length ? tambah(g[0].tgl, -mundur) : tambah(today(), 0), tahap: DASAR.map(t => Object.assign({ kunci: false }, t)), baris: g.map(a => ({ auditee: a.auditee, auditor: (a.auditor || []).slice(), lingkup: { mode: 'semua', ids: [] } })) };
    hitungUlang(w); return w;
  }) };
}

/* ---------- kemajuan per auditee ---------- */
function kemajuan(g, b, y) {
  const semuaAktif = active().filter(i => i.unit === b.auditee), ling = semuaAktif.filter(i => b.lingkup && b.lingkup.mode === 'sebagian' ? (b.lingkup.ids || []).includes(i.id) : true);
  const T = Object.fromEntries(g.tahap.map(t => [t.k, t])), h = today();
  const ed = ling.filter(i => i.ed).length, aud = ling.filter(i => i.ami).length;
  const tm = temuanTahun(y).filter(t => t.unit === b.auditee), cl = tm.filter(t => t.status === 'Close').length;
  const telat = (k, selesaiOk) => !selesaiOk && T[k] && h > selesai(T[k]);
  return { semuaAktif: semuaAktif.length, n: ling.length, ed, aud, tm: tm.length, cl,
    tED: telat('ed', ed >= ling.length), tLap: telat('lap', aud >= ling.length), tTK: telat('tk', cl >= tm.length) };
}
const bar = (a, n, c) => `<div style="display:flex;align-items:center;gap:6px"><div class="bar" style="flex:1"><i style="width:${n ? Math.round(a / n * 100) : 100}%;--c:${c}"></i></div><b class="small">${a}/${n}</b></div>`;

/* ---------- timeline ---------- */
function gantt(g, rtmTgl) {
  const awal = tambah(g.tahap[0].mulai, -1), akhir = tambah(selesai(g.tahap[g.tahap.length - 1]), 2), total = Math.max(1, selisih(awal, akhir));
  const pos = (d) => Math.max(0, Math.min(100, selisih(awal, d) / total * 100)), h = today();
  const garis = (d, warna, ket) => d >= awal && d <= akhir ? `<div title="${esc(ket)}" style="position:absolute;top:0;bottom:0;left:${pos(d)}%;width:2px;background:${warna}"></div>` : '';
  const kolom = '230px 1fr';
  return `<div style="overflow-x:auto"><div style="min-width:640px">
    <div style="display:grid;grid-template-columns:${kolom};align-items:center;font-size:11px;color:var(--muted);padding-bottom:4px"><div></div><div style="display:flex;justify-content:space-between"><span>${tgl(awal)}</span><span>${tgl(akhir)}</span></div></div>
    ${g.tahap.map((t, n) => { const m = t.mulai, s = selesai(t), lw = h > s, aktif = h >= m && h <= s;
      return `<div style="display:grid;grid-template-columns:${kolom};align-items:center;border-top:1px solid rgba(148,163,184,.2);padding:7px 0">
        <div><b style="font-size:13px">${n + 1}. ${esc(t.nama)}</b>${t.kunci ? ` <span class="tag" style="--c:#f0616d">${icon('check')} terkunci setelah batas</span>` : ''}<div class="muted small">${esc(t.pj)} · ${tgl(m)} – ${tgl(s)} (${t.hari} hari)</div></div>
        <div style="position:relative;height:22px;background:rgba(24,35,58,.05);border-radius:8px"><div style="position:absolute;top:3px;bottom:3px;left:${pos(m)}%;width:${Math.max(1.5, pos(tambah(s, 1)) - pos(m))}%;border-radius:6px;background:${aktif ? '#6366f1' : lw ? '#94a3b8' : '#a5b4fc'}"></div>${garis(h, '#ef4444', 'Hari ini')}${rtmTgl ? garis(rtmTgl, '#a855f7', 'RTM ' + tgl(rtmTgl)) : ''}</div></div>`; }).join('')}
    <div class="muted small" style="margin-top:6px"><span style="color:#ef4444">■</span> hari ini ${tgl(h)}${rtmTgl && rtmTgl >= awal && rtmTgl <= akhir ? ` · <span style="color:#a855f7">■</span> RTM ${tgl(rtmTgl)}` : ''}</div></div></div>`;
}

/** Auditee hanya melihat barisnya sendiri; auditor hanya auditee yang ditugaskan; SPM, Wakil Direktur I, dan Pimpinan melihat semua. */
const bolehLihatBaris = (b) => eAuditee(ctx.role) ? b.auditee === ctx.unit : ctx.role === 'auditor' ? (b.auditor || []).includes(ctx.auditor) : true;

/* ---------- tampilan tab ---------- */
export function siklusTab(el, ulang) {
  const y = tahunAktif(), s = siklusTahun(y), spm = adaSPM(); if (s) isiAuditor(s);
  const rtm = S.rtm.find(r => r.id === 'RTM-' + String(y).slice(2)), rtmTgl = rtm && rtm.tgl ? rtm.tgl : '';
  if (!s) {
    el.innerHTML = `<div class="card empty" style="text-align:center;padding:28px"><h3>Siklus AMI ${y} belum ditetapkan</h3>
      <p class="muted small" style="max-width:560px;margin:8px auto">Selama belum ditetapkan, semua indikator aktif setiap unit ikut diaudit. SPM menetapkan tanggal tahapan dan lingkup indikator per auditee di sini.</p>
      ${spm && y === berjalan() ? `<button class="btn pri" id="buat">${icon('plus')} Susun siklus ${y} dari jadwal AMI</button>` : `<div class="muted small">${spm ? 'Hanya siklus tahun berjalan yang dapat disusun.' : 'Penetapan dilakukan oleh SPM.'}</div>`}
      </div>`;
    const b = el.querySelector('#buat'); if (b) b.onclick = async () => { if (await simpan(buatDariJadwal(y))) { toast('Siklus disusun dari jadwal AMI; atur tanggal dan lingkup sesuai kebutuhan'); ulang(); } };
    return;
  }
  el.innerHTML = `<div id="pst"></div><div id="dash"></div><div class="card" style="padding:10px 14px;margin-bottom:14px"><div class="small">${spm ? 'SPM menentukan tanggal, lingkup, dan penguncian. ' : 'Tanggal dan lingkup ditetapkan SPM; Anda dapat melihatnya. '}Urutan satu siklus: lingkup dan jadwal, evaluasi diri, pemeriksaan dokumen, audit lapangan, Berita Acara, <b>tindakan koreksi unit</b>, lalu <b>RTM</b> (menerima hasil AMI sebagai masukan) yang memutuskan <b>RTL institusi</b>.</div></div>
  ${s.gelombang.map((g, gi) => {
    const dobel = g.baris.length;
    return `<div class="card" style="margin-bottom:16px">
      <div class="card-h"><span class="ico-badge" style="--c:#6366f1">${icon('calendar')}</span><div><h3>${esc(g.nama)}</h3><div class="sub">Mulai ${tgl(g.mulai)} · ${dobel} auditee: ${g.baris.map(b => b.auditee).join(', ') || 'belum ada'}</div></div><div class="sp"></div>
        ${spm ? `<button class="btn sm" data-tgl="${gi}">${icon('calendar')} Atur tanggal</button><button class="btn sm" data-aud="${gi}">${icon('user')} Auditee</button>${s.gelombang.length > 1 ? `<button class="btn sm" data-del="${gi}">${icon('close')} Hapus</button>` : ''}` : ''}</div>
      ${gantt(g, rtmTgl)}
      <h4 style="margin:16px 0 6px">Lingkup dan kemajuan per auditee</h4>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Auditee</th><th>Lingkup AMI</th><th>Evaluasi diri</th><th>Sudah diaudit</th><th>Tindakan koreksi</th><th>Penanda</th>${spm ? '<th></th>' : ''}</tr></thead><tbody>
      ${g.baris.filter(b => bolehLihatBaris(b)).map(b => { const k = kemajuan(g, b, y), sebagian = b.lingkup && b.lingkup.mode === 'sebagian'; const lw = [k.tED && 'Evaluasi diri terlambat', k.tLap && 'Audit terlambat', k.tTK && 'Tindakan koreksi terlambat'].filter(Boolean);
        return `<tr><td><b>${b.auditee}</b><div class="muted small">${esc((UNIT[b.auditee] || {}).nama || '')}</div></td>
          <td>${sebagian ? tg('#8b5cf6', 'Sebagian') : tg('#10b981', 'Semua')} <b>${k.n}</b> dari ${k.semuaAktif} indikator<div class="small muted" style="margin-top:3px">Auditor: ${(b.auditor || []).length ? (b.auditor || []).map(id => esc((AUDITORS.find(a => a.id === id) || {}).nama || id)).join(', ') : '<span style="color:#f0616d">belum dipilih</span>'}</div></td>
          <td style="min-width:120px">${bar(k.ed, k.n, '#0ea5e9')}</td><td style="min-width:120px">${bar(k.aud, k.n, '#8b5cf6')}</td>
          <td style="min-width:120px">${k.tm ? bar(k.cl, k.tm, '#10b981') : '<span class="muted small">belum ada temuan</span>'}</td>
          <td>${lw.length ? lw.map(x => tg('#f0616d', x)).join(' ') : '<span class="muted small">sesuai jadwal</span>'}</td>
          ${spm ? `<td><button class="btn sm" data-ling="${gi}|${b.auditee}">${icon('target')} Atur lingkup</button> <button class="btn sm ghost danger" data-kos="${b.auditee}" title="Hapus isian evaluasi diri dan hasil audit">${icon('trash')} Hapus isian</button></td>` : ''}</tr>`; }).join('') || `<tr><td colspan="7" class="empty">Belum ada auditee di tahap ini.${spm ? ' Tambahkan lewat tombol Auditee.' : ''}</td></tr>`}
      </tbody></table></div></div>`; }).join('')}
  ${spm ? `<button class="btn" id="gel">${icon('plus')} Tambah gelombang</button>` : ''}
  <div class="muted small" style="margin-top:10px">Indikator di luar lingkup tetap dipantau bulanan, tetapi tidak wajib evaluasi diri dan tidak diaudit pada siklus ini.</div>`;

  el.querySelectorAll('[data-tgl]').forEach(b => b.onclick = () => dialogTanggal(s, +b.dataset.tgl, ulang));
  el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => dialogHapus(s, +b.dataset.del, ulang));
  el.querySelectorAll('[data-aud]').forEach(b => b.onclick = () => dialogAuditee(s, +b.dataset.aud, ulang));
  panelPersetujuan(el.querySelector('#pst'), ulang);
  if (y === berjalan()) dashboardAMI(el.querySelector('#dash'), s, y, ulang);
  el.querySelectorAll('[data-kos]').forEach(b => b.onclick = () => dialogKosongkan(b.dataset.kos, y, ulang));
  el.querySelectorAll('[data-ling]').forEach(b => { const [gi, u] = b.dataset.ling.split('|'); b.onclick = () => dialogLingkup(s, +gi, u, ulang); });
  const gel = el.querySelector('#gel');
  if (gel) gel.onclick = async () => { const nx = Math.max(0, ...s.gelombang.map(x => +String(x.id).replace(/\D/g, '') || 0)) + 1; const w = { id: 'G' + nx, nama: 'Tahap ' + nx, mulai: today(), tahap: DASAR.map(t => Object.assign({ kunci: false }, t)), baris: [] }; hitungUlang(w); s.gelombang.push(w); if (await simpan(s)) { toast('Gelombang ditambahkan'); ulang(); } };
}

function dialogTanggal(s, gi, ulang) {
  const g = s.gelombang[gi];
  openDrawer(`<div class="card-h"><h3>Atur tanggal · ${esc(g.nama)}</h3><div class="sp"></div><button class="btn ghost" data-close>${icon('close')}</button></div>
    <div class="card"><div class="field"><label>Nama gelombang</label><input class="inp" id="gN" value="${esc(g.nama)}"></div>
    <div class="field" style="margin-top:10px"><label>Tanggal mulai siklus</label><input class="inp" type="date" id="gM" value="${g.mulai}"></div>
    <div class="muted small" style="margin:10px 0">Tiap tahap dapat diatur sendiri. Tombol di bawah menyusun ulang tahap berurutan dari tanggal mulai dan durasi.</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Tahap</th><th>Mulai</th><th>Hari</th><th>Kunci</th></tr></thead><tbody>
    ${g.tahap.map((t, n) => `<tr><td>${esc(t.nama)}</td><td><input class="inp" type="date" data-m="${n}" value="${t.mulai}"></td><td><input class="inp" type="number" min="1" style="width:70px" data-h="${n}" value="${t.hari}"></td>
      <td>${t.k === 'ed' || t.k === 'lap' ? `<input type="checkbox" data-k="${n}" ${t.kunci ? 'checked' : ''} title="Kunci isian setelah batas"> <span class="small">kunci</span>` : ''}</td></tr>`).join('')}
    </tbody></table></div>
    <div style="display:flex;gap:8px;margin-top:12px"><button class="btn" id="gU">${icon('loop')} Susun ulang berurutan</button><button class="btn pri" id="gS">${icon('check')} Simpan</button></div></div>`, d => {
    const baca = () => { g.nama = d.querySelector('#gN').value.trim() || g.nama; g.mulai = d.querySelector('#gM').value || g.mulai;
      g.tahap.forEach((t, n) => { t.mulai = d.querySelector(`[data-m="${n}"]`).value || t.mulai; t.hari = Math.max(1, +d.querySelector(`[data-h="${n}"]`).value || t.hari); const k = d.querySelector(`[data-k="${n}"]`); if (k) t.kunci = k.checked; }); };
    d.querySelector('#gU').onclick = () => { baca(); hitungUlang(g); d.querySelectorAll('[data-m]').forEach((i, n) => { i.value = g.tahap[n].mulai; }); toast('Tanggal disusun berurutan; tekan Simpan'); };
    d.querySelector('#gS').onclick = async () => { baca(); if (await simpan(s)) { closeDrawer(); toast('Tanggal tersimpan'); ulang(); } };
  });
}

function dialogAuditee(s, gi, ulang) {
  const g = s.gelombang[gi], dimana = (u) => s.gelombang.findIndex(x => x.baris.some(b => b.auditee === u));
  openDrawer(`<div class="card-h"><h3>Auditee · ${esc(g.nama)}</h3><div class="sp"></div><button class="btn ghost" data-close>${icon('close')}</button></div>
    <div class="card"><div class="small muted" style="margin-bottom:8px">Centang auditee untuk gelombang ini, lalu tekan Simpan. Satu auditee hanya di satu gelombang; mencentang unit dari gelombang lain memindahkannya ke sini.</div>
    <div style="display:flex;gap:8px;margin-bottom:6px"><button class="btn sm" id="aSemua">Centang semua</button><button class="btn sm ghost" id="aNol">Kosongkan</button></div>
    <div style="max-height:52vh;overflow:auto">${UNITS.map(u => { const di = dimana(u.id), lain = di >= 0 && di !== gi;
      return `<label style="display:flex;gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid rgba(148,163,184,.2);cursor:pointer"><input type="checkbox" data-u="${u.id}" ${di === gi ? 'checked' : ''}><b style="width:46px">${u.id}</b><span class="muted small" style="flex:1">${esc(u.nama)}</span>${lain ? `<span class="tag" style="--c:#94a3b8">sekarang di ${esc(s.gelombang[di].nama)}</span>` : ''}</label>`; }).join('')}</div>
    <button class="btn pri" id="aS" style="margin-top:12px">${icon('check')} Simpan</button></div>`, d => {
    const kotak = () => Array.from(d.querySelectorAll('[data-u]'));
    d.querySelector('#aSemua').onclick = () => kotak().forEach(c => { c.checked = true; });
    d.querySelector('#aNol').onclick = () => kotak().forEach(c => { c.checked = false; });
    d.querySelector('#aS').onclick = async () => {
      const pilih = kotak().filter(c => c.checked).map(c => c.dataset.u), lama = new Map(s.gelombang.flatMap(x => x.baris.map(b => [b.auditee, b])));
      const keluar = g.baris.map(b => b.auditee).filter(u => !pilih.includes(u) && !s.gelombang.some(x => x !== g && x.baris.some(b => b.auditee === u)) && sudahMulai(u, s.tahun));
      if (keluar.length && !(await izinHapus('keluar-siklus', keluar.join(','), s.tahun, 'Mengeluarkan ' + keluar.join(', ') + ' dari ' + g.nama))) { closeDrawer(); return ulang(); }
      s.gelombang.forEach(x => { x.baris = x.baris.filter(b => !pilih.includes(b.auditee)); });
      g.baris = pilih.map(u => lama.get(u) || { auditee: u, lingkup: { mode: 'semua', ids: [] } });
      if (await simpan(s)) { closeDrawer(); toast(`${pilih.length} auditee tersimpan di ${g.nama}`); ulang(); }
    };
  });
}

function dialogLingkup(s, gi, unit, ulang) {
  const g = s.gelombang[gi], b = g.baris.find(x => x.auditee === unit), inds = active().filter(i => i.unit === unit);
  const pilih = new Set(b.lingkup && b.lingkup.mode === 'sebagian' ? b.lingkup.ids : inds.map(i => i.id));
  const sumberAda = SUMBER.filter(x => inds.some(i => (i.sumber || []).includes(x.id)));
  openDrawer(`<div class="card-h"><h3>Lingkup AMI · ${unit}</h3><div class="sp"></div><button class="btn ghost" data-close>${icon('close')}</button></div>
    <div class="card">
    <div class="field" style="margin-bottom:12px"><label>Auditor yang mengaudit ${esc(unit)} (satu atau lebih; boleh juga mengaudit auditee lain)</label><div id="aAud" style="display:flex;gap:6px 14px;flex-wrap:wrap">${AUDITORS.filter(a => a.aktif !== false).map(a => `<label class="small" style="${a.home === unit ? 'opacity:.45' : ''}"><input type="checkbox" value="${a.id}" ${a.home === unit ? 'disabled' : ''} ${(b.auditor || []).includes(a.id) ? 'checked' : ''}> ${esc(a.nama)} <span class="muted">(${esc(a.home)})</span></label>`).join('') || '<span class="muted small">Belum ada auditor aktif (menu Pengguna & Peran).</span>'}</div><div class="muted small" style="margin-top:4px">Auditor tidak bisa memilih unit asalnya sendiri. Jadwal AMI dibuat otomatis dari pilihan ini.</div></div>
    <div id="pil"><div style="display:flex;gap:8px;margin-bottom:10px"><button class="btn" data-semua="1">${icon('check')} Centang semua</button><button class="btn danger" data-semua="0">${icon('close')} Kosongkan semua</button></div><div class="small muted" style="margin-bottom:6px">Atau pilih menurut penyaring: tiap penyaring mengganti pilihan sebelumnya. Tambah atau kurangi dengan centang manual.</div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">${sumberAda.map(x => `<button class="btn sm ghost" data-sb="${x.id}">${x.id}</button>`).join('')}
      ${['IKU', 'IKT', 'IK'].map(j => `<button class="btn sm ghost" data-jn="${j}">${j}</button>`).join('')}<button class="btn sm ghost" data-akr="1">Berkorelasi akreditasi</button><button class="btn sm ghost" data-akr="0">Audit internal saja</button></div>
    <div style="max-height:46vh;overflow:auto" class="tbl-wrap"><table class="tbl"><tbody>${inds.map(i => `<tr><td style="width:28px"><input type="checkbox" data-i="${i.id}"></td><td><b>${i.kode}</b> <span class="muted small">${i.jenis}</span><div class="small">${esc(i.teks)}</div><div style="margin-top:3px">${sumberTags(i)}</div></td></tr>`).join('')}</tbody></table></div></div>
    <div class="small" id="hit" style="margin:10px 0"></div><button class="btn pri" id="lS">${icon('check')} Simpan lingkup</button></div>`, d => {
    const cek = () => d.querySelectorAll('[data-i]');
    const segar = () => { cek().forEach(c => { c.checked = pilih.has(c.dataset.i); });
      d.querySelector('#hit').innerHTML = pilih.size === inds.length ? `Seluruh <b>${inds.length}</b> indikator diaudit.` : pilih.size ? `<b>${pilih.size}</b> dari ${inds.length} indikator diaudit.` : 'Belum ada indikator yang dipilih: auditee ini tidak diaudit.'; };
    const tandai = (f) => { pilih.clear(); inds.filter(f).forEach(i => pilih.add(i.id)); segar(); };
    cek().forEach(c => c.onchange = () => { c.checked ? pilih.add(c.dataset.i) : pilih.delete(c.dataset.i); segar(); });
    d.querySelectorAll('[data-sb]').forEach(x => x.onclick = () => tandai(i => (i.sumber || []).includes(x.dataset.sb)));
    d.querySelectorAll('[data-jn]').forEach(x => x.onclick = () => tandai(i => i.jenis === x.dataset.jn));
    d.querySelectorAll('[data-akr]').forEach(x => x.onclick = () => tandai(i => isAkr(i) === (x.dataset.akr === '1')));
    d.querySelectorAll('[data-semua]').forEach(x => x.onclick = () => { if (x.dataset.semua === '1') inds.forEach(i => pilih.add(i.id)); else pilih.clear(); segar(); });
    d.querySelector('#lS').onclick = async () => {
      b.auditor = Array.from(d.querySelectorAll('#aAud input:checked')).map(c => c.value);
      b.lingkup = pilih.size === inds.length ? { mode: 'semua', ids: [] } : { mode: 'sebagian', ids: Array.from(pilih) };
      if (await simpan(s)) { closeDrawer(); toast(`Lingkup ${unit} tersimpan`); ulang(); }
    };
    segar();
  });
}

function dialogHapus(s, gi, ulang) {
  const g = s.gelombang[gi], lain = s.gelombang.filter((x, n) => n !== gi);
  openDrawer(`<div class="card-h"><h3>Hapus ${esc(g.nama)}</h3><div class="sp"></div><button class="btn ghost" data-close>${icon('close')}</button></div>
    <div class="card"><div class="small" style="margin-bottom:10px">Gelombang ini memuat ${g.baris.length ? g.baris.length + ' auditee: <b>' + g.baris.map(b => b.auditee).join(', ') + '</b>' : 'tidak ada auditee'}. Hasil audit yang sudah diisi tidak ikut terhapus; hanya jadwal tahap dan lingkup yang dihapus dari siklus.</div>
    ${g.baris.length ? `<div class="field"><label>Auditee dipindahkan ke</label><select class="inp" id="hT">${lain.map(x => `<option value="${x.id}">${esc(x.nama)}</option>`).join('')}<option value="">Keluarkan dari siklus (semua indikator tetap ikut audit seperti sebelum siklus ditetapkan)</option></select></div>` : ''}
    <button class="btn pri" id="hS" style="margin-top:12px">${icon('check')} Hapus gelombang</button></div>`, d => {
    d.querySelector('#hS').onclick = async () => {
      const t = d.querySelector('#hT'), tujuan = t && t.value ? s.gelombang.find(x => x.id === t.value) : null;
      if (!tujuan && g.baris.some(b => sudahMulai(b.auditee, s.tahun)) && !(await izinHapus('hapus-gelombang', g.id, s.tahun, 'Menghapus ' + g.nama + ' beserta auditee: ' + g.baris.map(b => b.auditee).join(', ')))) { closeDrawer(); return ulang(); }
      if (tujuan) g.baris.forEach(b => tujuan.baris.push(b));
      s.gelombang = s.gelombang.filter(x => x !== g);
      if (await simpan(s)) { closeDrawer(); toast(`${g.nama} dihapus` + (tujuan ? `; auditee dipindah ke ${tujuan.nama}` : '')); ulang(); }
    };
  });
}

/** AMI auditee sudah dimulai: ada isian evaluasi diri atau hasil audit, atau jadwal AMI-nya sudah tiba atau Selesai. Yang sudah dimulai tercatat dan penghapusannya perlu persetujuan. */
const sudahMulai = (u, y) => S.indikator.some(i => i.unit === u && (i.ed || i.ami)) || S.ami.some(a => a.auditee === u && String(a.id).startsWith('AMI-' + String(y).slice(2)) && (a.status === 'Selesai' || a.tgl <= today()));

/** Hapus isian evaluasi diri dan hasil audit satu auditee (mis. data contoh). Arsip dibuat dulu; alasan wajib; tercatat di log. */
function dialogKosongkan(unit, y, ulang) {
  const inds = S.indikator.filter(i => i.unit === unit), nED = inds.filter(i => i.ed).length, nAmi = inds.filter(i => i.ami).length;
  openDrawer(`<div class="card-h"><h3>Hapus isian · ${esc(unit)}</h3><div class="sp"></div><button class="btn ghost" data-close>${icon('close')}</button></div>
    <div class="card"><div class="small" style="margin-bottom:10px">Isian yang ada: <b>${nED}</b> evaluasi diri dan <b>${nAmi}</b> hasil audit pada indikator ${esc(unit)}. Capaian bulanan, bukti, dan tindakan koreksi tidak ikut terhapus.</div>
    <label class="small" style="display:block"><input type="checkbox" id="kED" checked> Hapus evaluasi diri</label><label class="small" style="display:block;margin-top:6px"><input type="checkbox" id="kAM" checked> Hapus hasil audit</label>
    <div class="field" style="margin-top:12px"><label>Alasan (wajib)</label><input class="inp" id="kAl" placeholder="Mis. data contoh, dimulai dari kosong"></div>
    <div class="muted small" style="margin:8px 0">Sebelum menghapus, aplikasi membuat arsip otomatis (menu Arsip Tahun) agar isian lama masih bisa dilihat.</div>
    <button class="btn pri" id="kS" style="background:#f0616d">${icon('trash')} Hapus isian</button></div>`, d => {
    d.querySelector('#kS').onclick = async () => {
      const alasan = d.querySelector('#kAl').value.trim(), dED = d.querySelector('#kED').checked, dAM = d.querySelector('#kAM').checked;
      if (alasan.length < 5) return toast('Alasan wajib diisi');
      if (!dED && !dAM) return toast('Pilih yang akan dihapus');
      if (sudahMulai(unit, y) && !(await izinHapus('hapus-isian', unit, y, alasan))) { closeDrawer(); return ulang(); }
      try { await buatPotret({ tahun: y, jenis: 'otomatis', pemicu: 'sebelum hapus isian ' + unit, id: `A${y}-hapus-${unit}-${Date.now().toString(36)}` }); }
      catch (e) { if (!confirm('Arsip pengaman gagal dibuat (' + (e.code === 'permission-denied' ? 'aturan Firestore koleksi arsip belum ditambahkan' : e.message) + '). Tetap hapus tanpa arsip?')) return; }
      for (const i of inds) { let ubah = false; if (dED && i.ed) { delete i.ed; ubah = true; } if (dAM && i.ami) { delete i.ami; ubah = true; } if (ubah) await save('indikator', i); }
      await addLog(`Hapus isian ${unit}: ${dED ? nED + ' evaluasi diri ' : ''}${dAM ? nAmi + ' hasil audit' : ''}. Alasan: ${alasan}`);
      closeDrawer(); toast('Isian ' + unit + ' dihapus'); ulang();
    };
  });
}

/** Hapus satu bagian kegiatan AMI (satu tombol = satu menu, nama di dialog sama dengan judul menunya). */
const BAGIAN = {
  jadwal: { judul: 'Jadwal AMI', ket: 'Hanya daftar jadwal AMI yang dihapus. Tahap 1, lingkup, penugasan auditor, dan kemajuan per auditee tidak berubah.' },
  ed: { judul: 'Evaluasi diri', ket: 'Isian evaluasi diri semua indikator dihapus. Jadwal, lingkup, hasil audit, dan tindakan koreksi tidak berubah.' },
  ami: { judul: 'Hasil audit', ket: 'Hasil audit semua indikator dihapus. Jadwal, lingkup, evaluasi diri, dan tindakan koreksi tidak berubah.' },
  tk: { judul: 'Tindakan koreksi', ket: 'Tindakan koreksi (temuan dan tindak lanjutnya) pada siklus ini dihapus. Jadwal, lingkup, evaluasi diri, dan hasil audit tidak berubah.' }
};
function dialogHapusBagian(jenis, y, ulang) {
  const B = BAGIAN[jenis], p = 'AMI-' + String(y).slice(2), jadwal = S.ami.filter(a => String(a.id).startsWith(p));
  const rt = () => S.rtl.filter(r => { const m = String(r.sumberRTL || '').match(/\d{4}/); return (m ? +m[0] : berjalan()) === y; });
  const n = jenis === 'jadwal' ? jadwal.length : jenis === 'ed' ? S.indikator.filter(i => i.ed).length : jenis === 'ami' ? S.indikator.filter(i => i.ami).length : rt().length + (((S.ppepp.find(x => x.tahun === y) || {}).temuan || []).length);
  openDrawer(`<div class="card-h"><h3>Hapus ${B.judul} ${y}</h3><div class="sp"></div><button class="btn ghost" data-close>${icon('close')}</button></div>
    <div class="card"><div class="small" style="margin-bottom:10px">Yang akan dihapus: <b>${n}</b> data pada menu <b>${B.judul}</b>.</div><div class="small">${B.ket}</div>
    <div class="field" style="margin-top:12px"><label>Alasan (wajib)</label><input class="inp" id="rAl" placeholder="Mis. data contoh, AMI belum dijadwalkan SPM"></div>
    <div class="muted small" style="margin:8px 0">Aplikasi membuat arsip otomatis dulu (menu Arsip Tahun).</div>
    <button class="btn pri" id="rS" style="background:#f0616d">${icon('trash')} Hapus ${B.judul}</button></div>`, d => {
    d.querySelector('#rS').onclick = async () => {
      const al = d.querySelector('#rAl').value.trim();
      if (al.length < 5) return toast('Alasan wajib diisi');
      if (!n) return toast('Tidak ada data untuk dihapus');
      if (UNITS.some(u => sudahMulai(u.id, y)) && !(await izinHapus('reset-ami', B.judul, y, al))) { closeDrawer(); return ulang(); }
      try { await buatPotret({ tahun: y, jenis: 'otomatis', pemicu: 'sebelum hapus ' + B.judul, id: `A${y}-hapus-${jenis}-${Date.now().toString(36)}` }); }
      catch (e) { if (!confirm('Arsip pengaman gagal dibuat (' + (e.code === 'permission-denied' ? 'aturan Firestore koleksi arsip belum ditambahkan' : e.message) + '). Tetap hapus tanpa arsip?')) return; }
      if (jenis === 'jadwal') for (const a of jadwal) await remove('ami', a.id);
      if (jenis === 'ed' || jenis === 'ami') for (const i of S.indikator) if (i[jenis]) { delete i[jenis]; await save('indikator', i); }
      if (jenis === 'tk') {
        for (const r of rt()) await remove('rtl', r.id);
        const dp = S.ppepp.find(x => x.tahun === y); if (dp && (dp.temuan || []).length) { dp.temuan = []; await save('ppepp', dp); }
      }
      await addLog(`Hapus ${B.judul} ${y}. Alasan: ${al}`);
      closeDrawer(); toast(B.judul + ' ' + y + ' dihapus'); ulang();
    };
  });
}

/* ---------- dasbor AMI: SPM (dan Wakil Direktur I, Pimpinan) melihat seluruh siklus; Auditee dan Auditor melihat bagiannya ---------- */
const kpiK = (judul, nilai, warna, ket = '') => `<div class="card kpi" style="--c:${warna}"><div class="lbl"><span class="dot" style="--c:${warna}"></span>${judul}</div><div class="val" style="font-size:26px">${nilai}</div>${ket ? `<div class="muted small">${ket}</div>` : ''}</div>`;
const tahapNow = (g) => { if (!g) return null; const h = today(), t = g.tahap.find(x => h >= x.mulai && h <= selesai(x)); return t ? { t, ket: 'sedang berjalan' } : (g.tahap.find(x => x.mulai > h) ? { t: g.tahap.find(x => x.mulai > h), ket: 'berikutnya' } : { t: g.tahap[g.tahap.length - 1], ket: 'sudah lewat' }); };
const namaAud = (ids) => (ids || []).map(id => (AUDITORS.find(a => a.id === id) || {}).nama || id).join(', ') || '–';

let fJ = 'semua', qJ = '';
function dashboardAMI(box, s, y, ulang) {
  if (!box) return;
  const auditor = ctx.role === 'auditor', pelaksana = eAuditee(ctx.role), lihatSemua = !auditor && !pelaksana;
  const p = 'AMI-' + String(y).slice(2);
  let jadwal = S.ami.filter(a => String(a.id).startsWith(p));
  const baris = s ? s.gelombang.flatMap(g => g.baris.map(b => ({ g, b }))) : [];
  let mine = baris;
  if (pelaksana) { mine = baris.filter(x => x.b.auditee === ctx.unit); jadwal = jadwal.filter(a => a.auditee === ctx.unit); }
  if (auditor) { mine = baris.filter(x => (x.b.auditor || []).includes(ctx.auditor)); jadwal = jadwal.filter(a => (a.auditor || []).includes(ctx.auditor)); }
  const K = mine.map(x => Object.assign({ u: x.b.auditee, g: x.g, b: x.b }, kemajuan(x.g, x.b, y)));
  const sum = (f) => K.reduce((a, k) => a + f(k), 0), nL = sum(k => k.n), nED = sum(k => k.ed), nAu = sum(k => k.aud), nTm = sum(k => k.tm), nCl = sum(k => k.cl);
  const telat = K.filter(k => k.tED || k.tLap || k.tTK).length, selesaiJ = jadwal.filter(a => a.status === 'Selesai').length;
  const pct = (a, b) => b ? Math.round(a / b * 100) + '%' : '–';
  const inds = active().filter(i => i.ami && (lihatSemua || K.some(k => k.u === i.unit)));
  let kartu;
  if (pelaksana) { const k = K[0], tn = k ? tahapNow(k.g) : null; kartu = !k ? '' :
    kpiK('Tahap sekarang', tn ? esc(tn.t.nama) : '–', '#6366f1', tn ? tn.ket : '') + kpiK('Evaluasi diri', `${k.ed}/${k.n}`, k.ed >= k.n ? '#10b981' : '#f5a524', 'indikator dalam lingkup') + kpiK('Sudah diaudit', `${k.aud}/${k.n}`, '#8b5cf6', 'oleh ' + esc(namaAud(k.b.auditor))) + kpiK('Tindakan koreksi', `${k.cl}/${k.tm}`, '#0ea5e9', k.tm ? 'selesai dari temuan' : 'belum ada temuan'); }
  else if (auditor) kartu = kpiK('Auditee ditugaskan', K.length, '#6366f1', K.map(k => k.u).join(', ') || 'belum ada penugasan') + kpiK('Indikator diaudit', `${nAu}/${nL}`, '#8b5cf6', pct(nAu, nL) + ' dari lingkup') + kpiK('Tindakan koreksi selesai', `${nCl}/${nTm}`, '#0ea5e9') + kpiK('Jadwal terdekat', jadwal.filter(a => a.status !== 'Selesai').map(a => a.tgl).sort()[0] ? tgl(jadwal.filter(a => a.status !== 'Selesai').map(a => a.tgl).sort()[0]) : '–', '#f5a524');
  else kartu = kpiK('Auditee dalam siklus', K.length, '#6366f1', `${selesaiJ} dari ${jadwal.length} jadwal selesai`) + kpiK('Evaluasi diri terisi', pct(nED, nL), '#0ea5e9', `${nED} dari ${nL} indikator`) + kpiK('Sudah diaudit', pct(nAu, nL), '#8b5cf6', `${nAu} dari ${nL} indikator`) + kpiK('Tindakan koreksi selesai', pct(nCl, nTm), '#10b981', `${nCl} dari ${nTm} temuan`) + kpiK('Auditee terlambat', telat, telat ? '#f0616d' : '#10b981', telat ? 'perlu ditindaklanjuti' : 'sesuai jadwal');
  const spm = spmLevel();
  const butir = (pelaksana || auditor) ? [...new Set(K.map(k => k.u))].flatMap(u => lingkupUnit(u, y)) : [];
  const semuaJ = jadwal, h0 = today();
  const cocok = (a) => fJ === 'semua' || (fJ === 'selesai' ? a.status === 'Selesai' : fJ === 'terlambat' ? a.status !== 'Selesai' && a.tgl < h0 : a.status !== 'Selesai' && a.tgl >= h0);
  jadwal = semuaJ.filter(a => cocok(a) && (!qJ || (a.auditee + ' ' + namaAud(a.auditor)).toLowerCase().includes(qJ.toLowerCase())));
  const cnt = (f) => semuaJ.filter(a => f === 'semua' || (f === 'selesai' ? a.status === 'Selesai' : f === 'terlambat' ? a.status !== 'Selesai' && a.tgl < h0 : a.status !== 'Selesai' && a.tgl >= h0)).length;
  const chips = [['semua', 'Semua'], ['akan', 'Akan datang'], ['terlambat', 'Terlambat'], ['selesai', 'Selesai']].map(([k, n]) => `<button class="btn sm ${fJ === k ? '' : 'ghost'}" data-fj="${k}">${n} (${cnt(k)})</button>`).join(' ');
  box.innerHTML = `<div class="grid g4" style="margin-bottom:14px;grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">${kartu}</div>
  ${K.length && !pelaksana ? `<div class="card" style="margin-bottom:14px"><div class="card-h"><span class="ico-badge" style="--c:#8b5cf6">${icon('pulse')}</span><div><h3>${auditor ? 'Kemajuan audit saya' : 'Kemajuan per auditee'}</h3><div class="sub">Evaluasi diri, hasil audit, dan tindakan koreksi terhadap lingkup AMI</div></div>${spm && y === berjalan() ? `<div class="sp"></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn sm ghost danger" data-hbag="ed">${icon('trash')} Hapus Evaluasi diri</button><button class="btn sm ghost danger" data-hbag="ami">${icon('trash')} Hapus Hasil audit</button><button class="btn sm ghost danger" data-hbag="tk">${icon('trash')} Hapus Tindakan koreksi</button></div>` : ''}</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Auditee</th><th>Auditor</th><th>Evaluasi diri</th><th>Hasil audit</th><th>Tindakan koreksi</th></tr></thead><tbody>${K.map(k => `<tr><td><b>${esc(k.u)}</b><div class="muted small">${esc((UNIT[k.u] || {}).nama || '')}</div></td><td class="small">${esc(namaAud(k.b.auditor))}</td><td style="min-width:110px">${bar(k.ed, k.n, '#0ea5e9')}</td><td style="min-width:110px">${bar(k.aud, k.n, '#8b5cf6')}</td><td style="min-width:110px">${k.tm ? bar(k.cl, k.tm, '#10b981') : '<span class="muted small">belum ada temuan</span>'}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
  ${(pelaksana || auditor) && s ? `<div class="card" style="margin-bottom:14px"><div class="card-h"><span class="ico-badge" style="--c:#14b8a6">${icon('target')}</span><div><h3>${auditor ? 'Butir yang saya audit' : 'Butir AMI saya'} (${butir.length})</h3><div class="sub">${auditor ? 'Klik baris atau tombol Audit: bagian Hasil audit ada di panel yang terbuka.' : 'Klik baris atau tombol Isi: isi skala, analisis, dan unggah bukti di bagian Evaluasi diri pada panel yang terbuka.'}</div></div></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Kode</th><th>Butir</th>${auditor ? '<th>Auditee</th>' : ''}<th>Evaluasi diri</th><th>Hasil audit</th><th></th></tr></thead><tbody>${butir.map(i => `<tr class="click" data-butir="${i.id}"><td><b>${esc(i.kode)}</b></td><td>${esc(i.teks)}</td>${auditor ? `<td>${esc(i.unit)}</td>` : ''}<td>${i.ed ? '<span class="st ok">Terisi</span>' : '<span class="st near">Belum</span>'}</td><td>${i.ami ? '<span class="st ok">Selesai</span>' : '<span class="st near">Belum</span>'}</td><td><button class="btn sm">${auditor ? 'Audit' : 'Isi'}</button></td></tr>`).join('') || `<tr><td colspan="6" class="empty">Belum ada butir dalam lingkup AMI.</td></tr>`}</tbody></table></div></div>` : ''}
  ${lihatSemua && inds.length ? `<div class="grid g2" style="margin-bottom:14px"><div class="card"><div class="card-h"><span class="ico-badge" style="--c:#f0616d">${icon('audit')}</span><div><h3>Komposisi hasil audit</h3></div></div><div class="chart" id="dPie"></div></div><div class="card"><div class="card-h"><span class="ico-badge" style="--c:#8b5cf6">${icon('dash')}</span><div><h3>Hasil audit per auditee</h3></div></div><div class="chart" id="dBar"></div></div></div>` : ''}
  <div class="card" style="margin-bottom:14px"><div class="card-h"><span class="ico-badge" style="--c:#0ea5e9">${icon('calendar')}</span><div><h3>Jadwal AMI ${y}</h3><div class="sub">${spm ? 'Dibuat otomatis dari penugasan di Atur lingkup. Tanggal dapat diubah per jadwal.' : 'Jadwal dan auditor yang bertugas'}</div>${spm && y === berjalan() ? `<div class="sp"></div><button class="btn sm ghost danger" data-hbag="jadwal">${icon('trash')} Hapus Jadwal AMI</button>` : ''}</div></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px">${chips}<input id="qJ" class="inp" placeholder="Cari auditee atau auditor" value="${esc(qJ)}" style="max-width:220px;margin-left:auto"></div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>ID</th><th>Auditee</th><th>Auditor</th><th>Tanggal</th><th>Status</th>${spm ? '<th></th>' : ''}</tr></thead><tbody>${jadwal.map(a => `<tr><td><b>${esc(a.id)}</b></td><td><b>${esc(a.auditee)}</b><div class="muted small">${esc((UNIT[a.auditee] || {}).nama || '')}</div></td><td>${esc(namaAud(a.auditor))}</td><td>${tgl(a.tgl)}</td><td><span class="st ${a.status === 'Selesai' ? 'ok' : 'near'}">${esc(a.status)}</span></td>
      ${spm ? `<td style="white-space:nowrap">${a.status !== 'Selesai' ? `<button class="btn sm" data-done="${a.id}">${icon('check')} Tandai selesai</button> ` : ''}<button class="btn sm ghost" data-ubah="${a.id}">${icon('edit')} Ubah</button> <button class="btn sm ghost danger" data-hapusami="${a.id}">${icon('trash')} Hapus</button></td>` : ''}</tr>`).join('') || `<tr><td class="empty" colspan="6">${s ? 'Belum ada jadwal. Pilih auditor di Atur lingkup pada tabel di bawah.' : 'Siklus belum ditetapkan.'}</td></tr>`}</tbody></table></div></div>`;
  box.querySelectorAll('[data-butir]').forEach(r => r.onclick = () => detailIndikator(r.dataset.butir, ulang));
  box.querySelectorAll('[data-hbag]').forEach(b => b.onclick = () => dialogHapusBagian(b.dataset.hbag, y, ulang));
  box.querySelectorAll('[data-fj]').forEach(b => b.onclick = () => { fJ = b.dataset.fj; dashboardAMI(box, s, y, ulang); });
  const qi = box.querySelector('#qJ'); if (qi) qi.oninput = () => { qJ = qi.value; const pos = qi.selectionStart; dashboardAMI(box, s, y, ulang); const n = box.querySelector('#qJ'); n.focus(); n.setSelectionRange(pos, pos); };
  box.querySelectorAll('[data-done]').forEach(b => b.onclick = async () => { const a = S.ami.find(x => x.id === b.dataset.done); a.status = 'Selesai'; await save('ami', a, `AMI ${a.id} selesai`); toast('Jadwal AMI ditandai selesai'); await cekAmiSelesai(a); ulang(); });
  box.querySelectorAll('[data-ubah]').forEach(b => b.onclick = () => ubahJadwalLive(S.ami.find(x => x.id === b.dataset.ubah), ulang, (a, aksi) => save('ami', a, aksi)));
  box.querySelectorAll('[data-hapusami]').forEach(b => b.onclick = async () => {
    const a = S.ami.find(x => x.id === b.dataset.hapusami); if (!a) return;
    const alasan = (prompt(`Hapus jadwal ${a.id} (${a.auditee}, ${a.tgl})? Tulis alasan:`) || '').trim(); if (!alasan) return;
    if (alasan.length < 5) return toast('Alasan wajib diisi (min. 5 huruf)');
    if ((a.status === 'Selesai' || a.tgl <= today()) && !(await izinHapus('hapus-jadwal', a.id, y, alasan))) return ulang();
    await remove('ami', a.id, `Jadwal ${a.id} (${a.auditee}) dihapus. Alasan: ${alasan}`); toast('Jadwal dihapus'); ulang();
  });
  const pie = box.querySelector('#dPie');
  if (pie) {
    chart(pie, { tooltip: { formatter: '{b}: {c} ({d}%)' }, series: [{ type: 'pie', roseType: 'radius', radius: ['22%', '80%'], itemStyle: { borderRadius: 8, borderColor: '#fff', borderWidth: 2 }, label: { fontSize: 11 }, data: Object.keys(TEMUAN_W).map(t => ({ name: t, value: inds.filter(i => i.ami.temuan === t).length, itemStyle: { color: TEMUAN_W[t] } })).filter(d => d.value) }] });
    const aud = [...new Set(inds.map(i => i.unit))];
    chart(box.querySelector('#dBar'), { tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } }, legend: { bottom: 0, icon: 'circle', itemWidth: 8, textStyle: { fontSize: 11 } }, grid: { left: 8, right: 10, top: 10, bottom: 30, containLabel: true }, xAxis: { type: 'category', data: aud, ...AX }, yAxis: { type: 'value', ...AX },
      series: Object.keys(TEMUAN_W).map(t => ({ name: t, type: 'bar', stack: 'a', barWidth: 26, data: aud.map(u => inds.filter(i => i.unit === u && i.ami.temuan === t).length), itemStyle: { color: TEMUAN_W[t] } })) });
  }
}
