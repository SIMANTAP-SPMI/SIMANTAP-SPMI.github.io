/* Persetujuan penghapusan data AMI. AMI yang sudah dijadwalkan atau dijalankan SPM tercatat dan tidak boleh dihapus SPM begitu saja:
   SPM mengajukan, Wakil Direktur I menyetujui (atau menolak), lalu SPM menjalankan sekali. Developer boleh menghapus langsung.
   Koleksi Firestore "persetujuan" (baca: anggota, buat: SPM, ubah: SPM dan Wakil Direktur I). */
import { ctx, icon, esc, toast, eDeveloper, spmLevel, addLog, userName } from '../app.js';
import { DB } from '../db.js';

const COL = 'persetujuan';
const WARNA = { Menunggu: '#f5a524', Disetujui: '#10b981', Ditolak: '#f0616d', Terpakai: '#94a3b8' };
const waktu = (t) => new Date(t).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
export const JENIS = { 'hapus-jadwal': 'Hapus jadwal AMI yang sudah berjalan', 'hapus-isian': 'Hapus isian evaluasi diri dan hasil audit', 'reset-ami': 'Reset kegiatan AMI', 'hapus-gelombang': 'Hapus gelombang dan keluarkan auditee dari siklus', 'keluar-siklus': 'Keluarkan auditee yang sudah berisian dari siklus' };

export async function daftarPermintaan() {
  try { return (await DB.daftarDok(COL, 'tipe', 'permintaan')).sort((a, b) => String(b.t).localeCompare(String(a.t))); }
  catch (e) { console.warn('Persetujuan tidak terbaca:', e); return null; }
}

/** Izin menghapus data AMI yang sudah tercatat. Developer selalu boleh. Selain itu perlu permintaan berstatus Disetujui (dipakai sekali);
    bila belum ada, permintaan diajukan dan fungsi mengembalikan false. */
export async function izinHapus(jenis, objek, tahun, alasan) {
  if (eDeveloper() || DB.sim) return true;
  const ada = await daftarPermintaan();
  if (!ada) { toast('Persetujuan belum bisa diproses: aturan Firestore koleksi persetujuan belum ditambahkan'); return false; }
  const cocok = (r) => r.jenis === jenis && r.objek === objek && r.tahun === tahun;
  const ok = ada.find(r => cocok(r) && r.status === 'Disetujui');
  if (ok) { ok.status = 'Terpakai'; ok.dipakai = new Date().toISOString(); await DB.simpanDok(COL, ok); return true; }
  if (ada.some(r => cocok(r) && r.status === 'Menunggu')) { toast('Permintaan sudah diajukan dan menunggu persetujuan Wakil Direktur I'); return false; }
  const r = { id: 'P' + Date.now().toString(36), tipe: 'permintaan', jenis, objek, tahun, alasan, status: 'Menunggu', pengaju: userName(), t: new Date().toISOString() };
  try { await DB.simpanDok(COL, r); await addLog(`Mengajukan persetujuan Wakil Direktur I: ${JENIS[jenis]} (${objek}, ${tahun}). Alasan: ${alasan}`); toast('Data AMI sudah tercatat, tidak bisa dihapus langsung. Permintaan diajukan ke Wakil Direktur I'); }
  catch (e) { toast('Gagal mengajukan: ' + e.message); }
  return false;
}

/** Kartu daftar permintaan; Wakil Direktur I dan Developer dapat menyetujui atau menolak. */
export async function panelPersetujuan(box, ulang) {
  const daftar = await daftarPermintaan(); if (!daftar || !daftar.length) { box.innerHTML = ''; return; }
  const boleh = ctx.role === 'wadir1' || eDeveloper(), tampil = daftar.slice(0, 8);
  box.innerHTML = `<div class="card" style="margin-bottom:14px"><div class="card-h"><span class="ico-badge" style="--c:#f5a524">${icon('check')}</span><div><h3>Persetujuan penghapusan data AMI</h3><div class="sub">AMI yang sudah dijadwalkan atau dijalankan tidak dapat dihapus SPM tanpa persetujuan Wakil Direktur I.</div></div></div>
    <div class="tbl-wrap"><table class="tbl"><tbody>${tampil.map(r => `<tr><td class="small">${waktu(r.t)}<div class="muted">${esc(r.pengaju)}</div></td><td><b>${esc(JENIS[r.jenis] || r.jenis)}</b><div class="small muted">${esc(r.objek)} · ${r.tahun} · ${esc(r.alasan || '')}</div></td>
      <td><span class="tag" style="--c:${WARNA[r.status]}">${esc(r.status)}</span>${r.oleh ? `<div class="small muted">${esc(r.oleh)}</div>` : ''}</td>
      <td>${boleh && r.status === 'Menunggu' ? `<button class="btn sm pri" data-set="${r.id}|Disetujui">Setujui</button> <button class="btn sm ghost danger" data-set="${r.id}|Ditolak">Tolak</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  box.querySelectorAll('[data-set]').forEach(b => b.onclick = async () => {
    const [id, st] = b.dataset.set.split('|'), r = daftar.find(x => x.id === id); r.status = st; r.oleh = userName(); r.tglPutusan = new Date().toISOString();
    try { await DB.simpanDok(COL, r); await addLog(`${st === 'Disetujui' ? 'Menyetujui' : 'Menolak'} permintaan ${JENIS[r.jenis]} (${r.objek}, ${r.tahun})`); toast('Permintaan ' + st.toLowerCase()); ulang(); } catch (e) { toast('Gagal menyimpan: ' + e.message); }
  });
}
