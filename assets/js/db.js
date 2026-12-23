/* SIMANTAP 2.0 · Lapisan database
   - Mode "firebase": Cloud Firestore (dimuat dari CDN gstatic bila konfigurasi diisi
     di config.js atau di halaman Pengaturan).
   - Mode "local": localStorage peramban (fallback, untuk demo/offline).
   Seluruh data dimuat ke memori saat start; setiap perubahan ditulis per dokumen. */
import { FIREBASE_CONFIG } from './config.js';

export const COLLECTIONS = ['indikator', 'ami', 'rtl', 'rtm', 'dokumen', 'log', 'settings', 'pengguna', 'iabee', 'led', 'lam', 'ppepp'];
/* Koleksi yang boleh kosong atau belum diizinkan aturan Firestore: kegagalan baca tidak menghentikan aplikasi. */
const OPSIONAL = ['pengguna', 'iabee', 'led', 'lam', 'ppepp'];
const LS_PREFIX = 'simantap2web_';
const LS_FBCFG = 'simantap2web_firebase_config';
const FB_VER = '10.12.2';

let mode = 'local', fs = null, auth = null, lastError = null, user = null;

/* Akun simulasi pimpinan (Kepala Badan): nama pengguna tetap, bukan akun Firebase. Hanya membuka data contoh di memori peramban,
   tidak pernah tersambung ke Firestore, dan tidak menampilkan menu pengguna atau basis data. Sandi disimpan sebagai sidik. */
const SIM_AKUN = { nama: 'kaban', sidik: '7167aad3ee5d4d5542a2f000a206d5b411a34c6e7320ce0eb817561df44d7989' };
const SIM_AKUN_KEY = 'simantap_akun_simulasi';
let akunSim = false;

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat ' + src));
    document.head.appendChild(s);
  });
}

export function getFirebaseConfig() {
  try { const c = JSON.parse(localStorage.getItem(LS_FBCFG) || 'null'); if (c && c.projectId) return c; } catch (e) { /* abaikan */ }
  return FIREBASE_CONFIG.projectId ? FIREBASE_CONFIG : null;
}
export function saveFirebaseConfig(cfg) {
  try { cfg ? localStorage.setItem(LS_FBCFG, JSON.stringify(cfg)) : localStorage.removeItem(LS_FBCFG); } catch (e) { /* abaikan */ }
}

async function initFirebase(cfg) {
  await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app-compat.js`);
  await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-firestore-compat.js`);
  await loadScript(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-auth-compat.js`);
  const app = window.firebase.apps.length ? window.firebase.app() : window.firebase.initializeApp(cfg);
  fs = app.firestore();
  auth = app.auth();
  user = await new Promise(res => { const off = auth.onAuthStateChanged(u => { off(); res(u); }); });
  if (!user) return; // uji koneksi dilakukan setelah masuk
  await fs.collection('settings').limit(1).get(); // uji koneksi & aturan akses
}

export const DB = {
  get mode() { return mode; },
  get error() { return lastError; },
  get user() { return user; },
  /** true bila basis data bersama aktif tetapi pengguna belum masuk. */
  get needLogin() { return mode === 'firebase' && !user; },

  /** Akun simulasi: true bila nama pengguna dan sandi cocok; data contoh dibuka di memori saja. */
  get akunSimulasi() { return akunSim; },
  async masukSimulasi(nama, sandi) {
    if (String(nama || '').trim().toLowerCase() !== SIM_AKUN.nama) return false;
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(SIM_AKUN.nama + ':' + String(sandi || '').trim().toLowerCase()));
    if (Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('') !== SIM_AKUN.sidik) throw Object.assign(new Error('Sandi akun simulasi tidak cocok'), { code: 'auth/wrong-password' });
    try { sessionStorage.setItem(SIM_AKUN_KEY, '1'); } catch (e) { /* abaikan */ }
    this.bukaSimulasi(); return true;
  },
  /** Halaman dimuat ulang pada tab yang sama: tetap di akun simulasi (data contoh dimulai dari awal). */
  lanjutSimulasi() { let ada = false; try { ada = sessionStorage.getItem(SIM_AKUN_KEY) === '1'; } catch (e) { /* abaikan */ } if (ada) this.bukaSimulasi(); return ada; },
  bukaSimulasi() { akunSim = true; mode = 'local'; user = null; this.mulaiSimulasi(); },
  keluarSimulasi() { try { sessionStorage.removeItem(SIM_AKUN_KEY); } catch (e) { /* abaikan */ } },

  async login(email, pass) {
    email = String(email || '').trim().toLowerCase();
    let r;
    try { r = await auth.signInWithEmailAndPassword(email, pass); }
    catch (e) { // huruf besar otomatis atau spasi dari papan ketik HP: coba sekali lagi dalam bentuk rapi
      const rapi = String(pass || '').trim().toLowerCase();
      if (rapi && rapi !== pass && /wrong-password|invalid-credential|invalid-login/.test(e.code || '')) r = await auth.signInWithEmailAndPassword(email, rapi); else throw e;
    }
    user = r.user;
    await fs.collection('settings').limit(1).get();
    return user;
  },
  async resetPassword(email) { await auth.sendPasswordResetEmail(email); },
  /** Ganti kata sandi akun yang sedang masuk; kata sandi lama diminta ulang bila Firebase mewajibkannya. */
  async gantiSandi(lama, baru) {
    try { await user.updatePassword(baru); return; }
    catch (e) { if (e.code !== 'auth/requires-recent-login') throw e; }
    await user.reauthenticateWithCredential(window.firebase.auth.EmailAuthProvider.credential(user.email, String(lama)));
    await user.updatePassword(baru);
  },
  async logout() { if (auth) await auth.signOut(); user = null; },
  useLocal() { mode = 'local'; },
  /** Membuat akun masuk tanpa mengeluarkan admin yang sedang masuk (aplikasi Firebase kedua). */
  async buatAkun(email, sandi) {
    if (this.sim) throw new Error('tidak tersedia di mode simulasi');
    const fb = window.firebase, nama = 'simantap-daftar';
    const app2 = fb.apps.find(a => a.name === nama) || fb.initializeApp(fb.app().options, nama);
    try { await app2.auth().createUserWithEmailAndPassword(email, sandi); return 'baru'; }
    catch (e) { if (e.code === 'auth/email-already-in-use') return 'ada'; throw e; }
    finally { try { await app2.auth().signOut(); } catch (e) { /* abaikan */ } }
  },

  async init() {
    const cfg = getFirebaseConfig();
    if (cfg) {
      try { await initFirebase(cfg); mode = 'firebase'; }
      catch (e) { lastError = e.message || String(e); mode = 'local'; console.warn('Firestore tidak tersedia, memakai database lokal:', lastError); }
    }
    return mode;
  },

  async loadAll() {
    const out = {};
    if (akunSim) { COLLECTIONS.forEach(c => { out[c] = []; }); return out; } // selalu mulai dari data contoh
    if (mode === 'firebase') {
      for (const c of COLLECTIONS) {
        try { const snap = await fs.collection(c).get(); out[c] = snap.docs.map(d => d.data()); }
        catch (e) { if (!OPSIONAL.includes(c)) throw e; console.warn('Koleksi ' + c + ' tidak terbaca:', e.message); out[c] = []; }
      }
    } else {
      for (const c of COLLECTIONS) {
        try { out[c] = JSON.parse(localStorage.getItem(LS_PREFIX + c) || '[]'); } catch (e) { out[c] = []; }
      }
    }
    return out;
  },

  /* Mode simulasi: semua tulisan hanya ditampung di memori (tidak ke Firestore/penyimpanan lokal); memuat ulang halaman = data asli kembali. */
  sim: false, _ov: {},
  mulaiSimulasi() { this.sim = true; this._ov = {}; },
  _ovSet(col, id, doc) { (this._ov[col] = this._ov[col] || {})[String(id)] = doc; },
  async put(col, doc, all) {
    if (this.sim) return this._ovSet(col, doc.id, JSON.parse(JSON.stringify(doc)));
    if (mode === 'firebase') { await fs.collection(col).doc(String(doc.id)).set(JSON.parse(JSON.stringify(doc))); }
    else this._saveLocal(col, all);
  },

  /* Dokumen sesuka hati di koleksi yang tidak dimuat saat start (arsip): disimpan, dibaca, didaftar, dan dihapus per dokumen. */
  _lsBaca(col) { if (akunSim) return []; try { return JSON.parse(localStorage.getItem(LS_PREFIX + col) || '[]'); } catch (e) { return []; } },
  async simpanDok(col, doc) {
    if (this.sim) return this._ovSet(col, doc.id, JSON.parse(JSON.stringify(doc)));
    if (mode === 'firebase') { await fs.collection(col).doc(String(doc.id)).set(JSON.parse(JSON.stringify(doc))); return; }
    const a = this._lsBaca(col), i = a.findIndex(x => x.id === doc.id); if (i >= 0) a[i] = doc; else a.push(doc); this._saveLocal(col, a);
  },
  async bacaDok(col, id) {
    if (this.sim && this._ov[col] && String(id) in this._ov[col]) return this._ov[col][String(id)];
    if (mode === 'firebase') { const d = await fs.collection(col).doc(String(id)).get(); return d.exists ? d.data() : null; }
    return this._lsBaca(col).find(x => x.id === id) || null;
  },
  async daftarDok(col, field, nilai) {
    if (this.sim) { const nyata = await this._daftarNyata(col, field, nilai).catch(() => []), ov = this._ov[col] || {}; return [...nyata.filter(d => !(String(d.id) in ov)), ...Object.values(ov).filter(d => d && d[field] === nilai)]; }
    return this._daftarNyata(col, field, nilai);
  },
  async _daftarNyata(col, field, nilai) {
    if (mode === 'firebase') { const snap = await fs.collection(col).where(field, '==', nilai).get(); return snap.docs.map(d => d.data()); }
    return this._lsBaca(col).filter(x => x[field] === nilai);
  },
  async hapusDok(col, id) {
    if (this.sim) return this._ovSet(col, id, null);
    if (mode === 'firebase') { await fs.collection(col).doc(String(id)).delete(); return; }
    this._saveLocal(col, this._lsBaca(col).filter(x => x.id !== id));
  },

  /** Baca koleksi milik aplikasi lain (hanya baca, mis. umpan dari KUREKAM). Gagal = daftar kosong. */
  async bacaLuar(col) {
    if (mode !== 'firebase') return [];
    try { const snap = await fs.collection(col).get(); return snap.docs.map(d => d.data()); }
    catch (e) { console.warn('Koleksi ' + col + ' tidak terbaca:', e.message); return []; }
  },

  async del(col, id, all) {
    if (this.sim) return this._ovSet(col, id, null);
    if (mode === 'firebase') await fs.collection(col).doc(String(id)).delete();
    else this._saveLocal(col, all);
  },

  async replaceAll(col, arr) {
    if (this.sim) return;
    if (mode === 'firebase') {
      const old = await fs.collection(col).get();
      let batch = fs.batch(), n = 0;
      const flush = async () => { await batch.commit(); batch = fs.batch(); n = 0; };
      for (const d of old.docs) { batch.delete(d.ref); if (++n >= 400) await flush(); }
      for (const doc of arr) { batch.set(fs.collection(col).doc(String(doc.id)), JSON.parse(JSON.stringify(doc))); if (++n >= 400) await flush(); }
      if (n) await batch.commit();
    } else this._saveLocal(col, arr);
  },

  _saveLocal(col, arr) {
    try { localStorage.setItem(LS_PREFIX + col, JSON.stringify(arr)); }
    catch (e) { lastError = 'Penyimpanan lokal penuh/terblokir'; console.warn(e); }
  },

  clearLocal() { COLLECTIONS.forEach(c => { try { localStorage.removeItem(LS_PREFIX + c); } catch (e) { /* abaikan */ } }); }
};
