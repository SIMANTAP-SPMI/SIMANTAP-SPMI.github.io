/* Akun simulasi pimpinan: hanya lihat. Tombol dan isian yang mengubah data dikunci; menu, tab, saringan, unduh,
   dan halaman simulasi skenario tetap dapat dipakai. Datanya sendiri hanya ada di memori peramban. */
const UBAH = /(simpan|tambah|hapus|ubah|edit|sunting|unggah|impor|kirim|ajukan|sahkan|setujui|tolak|verifikasi|buat|susun|hasilkan|generate|muat |reset|atur ulang|pulihkan|cadang|kosongkan|tandai|tetapkan|tugaskan|catat|perpanjang|terapkan|isi |salin|ganti|perbarui|sinkron|mulai|selesaikan|tutup (temuan|siklus|periode)|buka kembali|kembalikan|aktifkan|nonaktifkan|daftarkan|undang|jadwalkan|selaraskan|urutkan|sinkronisasi|batalkan|atur |lapor |^isi$)/i;
const SEMBUNYI = /cadangan|pulihkan/i; // fitur cadangan basis data tidak ditampilkan
const AMAN = /^(unduh|ekspor|cetak|lihat|detail|rincian|pratinjau|tampilkan|sembunyikan|tutup$|batal$|keluar|kembali$|×|x$)/i;
const LUAR = '#side, #top, .top, .topbar, header, nav, .tabs, [role=tab], [role=tablist], #lgn';
const PESAN = 'Akun simulasi: hanya untuk melihat';

function bebas() { return /^#\/?(simulasi|skenario)/i.test(location.hash); }
function kunci(el) { if (el.disabled) return; el.disabled = true; el.title = PESAN; el.style.opacity = '.45'; el.style.cursor = 'not-allowed'; }
function saring() {
  if (bebas()) return;
  document.querySelectorAll('button, input[type=button], input[type=submit], a.btn').forEach(b => {
    if (b.closest(LUAR) || /(^|\s)(tab|seg)/.test(b.className)) return;
    const t = (b.innerText || b.value || b.title || b.getAttribute('aria-label') || '').trim();
    if (SEMBUNYI.test(t)) { b.style.display = 'none'; return; }
    if (AMAN.test(t)) return;
    const data = Object.keys(b.dataset).join(' ');
    if (UBAH.test(t) || (!t && /del|hapus|edit|ubah|add|tambah/i.test(data))) {
      if (b.tagName === 'A') { b.style.display = 'none'; } else kunci(b);
    }
  });
  document.querySelectorAll('input, textarea, select, [contenteditable=true]').forEach(f => {
    if (f.closest(LUAR)) return;
    const jenis = (f.type || '').toLowerCase();
    if (jenis === 'range' || jenis === 'search' || jenis === 'hidden' || jenis === 'button' || jenis === 'submit' || /cari|saring|filter/i.test((f.placeholder || '') + ' ' + (f.getAttribute('aria-label') || ''))) return;
    if (f.tagName === 'SELECT' && !f.closest('table, form, .modal, .dlg, dialog, .drawer')) return;
    if (f.isContentEditable && !f.matches('input, textarea, select')) { f.setAttribute('contenteditable', 'false'); return; }
    kunci(f);
  });
}

let aktif = false;
export function lihatSaja() {
  if (aktif) return; aktif = true;
  let antre = false;
  const jadwal = () => { if (antre) return; antre = true; queueMicrotask(() => { antre = false; saring(); }); };
  new MutationObserver(jadwal).observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', jadwal);
  ['submit', 'drop', 'dragstart'].forEach(j => document.addEventListener(j, e => { if (bebas() || (e.target.closest && e.target.closest('#lgn'))) return; e.preventDefault(); e.stopImmediatePropagation(); }, true));
  saring();
}
