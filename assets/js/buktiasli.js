/* SIMANTAP · Pembeda bukti asli dan bukti contoh.
   Data contoh lama memuat bukti buatan dengan pola nama Bukti_<unit>_<bulan><tahun>.pdf yang bukan berkas sungguhan. Bukti seperti itu disembunyikan dan tidak dihitung. */
const POLA_CONTOH = /^Bukti_[A-Za-z]{2,10}_[A-Za-z]{3}\d{4}\.pdf$/;
export const buktiContoh = (b) => !!b && POLA_CONTOH.test(String(b.nama || '').trim());
export const buktiAsli = (arr) => (arr || []).filter(b => !buktiContoh(b));
/** Salinan dengan penunjuk indeks asli (k), agar tombol hapus dan verifikasi menunjuk elemen yang benar. */
export const buktiBerindeks = (arr) => (arr || []).map((b, k) => ({ ...b, k })).filter(b => !buktiContoh(b));
