/* ============================================================================
   E-JABATAN PRO — app.js
   Prinsip kecepatan:
   1) BOOT SEKALI: satu panggilan membawa referensi, peta (beserta hitungan ASN), dashboard, diagnosa.
   2) STALE-WHILE-REVALIDATE: data tersimpan di IndexedDB → aplikasi terbuka INSTAN, lalu disegarkan diam-diam.
   3) Filter, cari, urut, halaman, pindah menu, unduh Excel → dihitung di browser (0 panggilan server).
   4) Pemeriksaan versi ringan (ping) tiap 90 dtk saat tab aktif; data diunduh ulang HANYA bila ada perubahan.
   ============================================================================ */
'use strict';

// ---------------------------------------------------------------------------
// 1. STATE
// ---------------------------------------------------------------------------
const AppState = {
  me: null,
  currentPage: 'dashboard',
  petaFilters: {}, petaView: [], petaPage: 1, petaPageSize: 25, petaNames: {},
  asnKelompokAktif: 'CPNS_PNS', asnData: null, asnView: [], asnPage: 1, asnPageSize: 25,
  asnF: { q: '', jabatan: '', pd: '', uk: '', jenis: '', eselon: '', tahun: '', bulan: '', rumpun: '', pTahunIni: false, p12: false },
  laporanTabAktif: 'klasifikasi', laporanFilters: {},
  masterTipeAktif: 'perangkat-daerah', masterView: [],
  pendingUploadKind: null, pendingUploadFile: null, modalAsnListFull: [], diagnosa: null, resetPinId: null
};
const Store = { boot: null, ver: null, verAsn: null, asn: {}, asnP: {}, lap: {}, lapP: {} };
const ASN_GROUPS = ['CPNS_PNS', 'PPPK', 'PPPK_PW'];
const ASN_KELOMPOK_LABEL = { 'CPNS_PNS': 'CPNS & PNS', 'PPPK': 'PPPK Penuh Waktu', 'PPPK_PW': 'PPPK Paruh Waktu' };

const EMPTY_REFS = { perangkatDaerah: [], unitKerja: [], jenisUnitKerja: [], jabatan: [], jenisJabatan: [], klasifikasi: [], rumpun: [] };
function R() { return (Store.boot && Store.boot.refs) || EMPTY_REFS; }
function isAdmin() { return !!(AppState.me && AppState.me.peran === 'Admin'); }

// ---------------------------------------------------------------------------
// 2. HELPER UI
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
function showLoading() { $('loadingOverlay').classList.remove('hidden'); }
function hideLoading() { $('loadingOverlay').classList.add('hidden'); }

function showToast(message, type, opt) {
  const box = $('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'info');
  const icon = type === 'success' ? 'check_circle' : (type === 'error' ? 'error' : 'info');
  el.innerHTML = '<span class="material-symbols-outlined">' + icon + '</span><span>' + escapeHtml(message) + '</span>';
  if (opt && opt.actionText) {
    const b = document.createElement('button'); b.className = 'toast-action'; b.textContent = opt.actionText;
    b.onclick = () => { el.remove(); opt.onAction && opt.onAction(); };
    el.appendChild(b);
  }
  box.appendChild(el);
  if (!(opt && opt.sticky)) setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(() => el.remove(), 260); }, 3600);
}
function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function debounce(fn, wait) { let t; return function (...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), wait); }; }
function fmtNum(n) { return Number(n || 0).toLocaleString('id-ID'); }
function normKey(v) { return String(v === null || v === undefined ? '' : v).replace(/[\u00a0\s]+/g, ' ').trim().toUpperCase(); }
function statusBucket(status) {
  const t = normKey(status);
  if (t.indexOf('CPNS') !== -1) return 'CPNS';
  const pppk = t.indexOf('PPPK') !== -1 || t.indexOf('P3K') !== -1;
  const paruh = t.indexOf('PARUH') !== -1 || /(^|[^A-Z])PW([^A-Z]|$)/.test(t);
  if (pppk || paruh) return paruh ? 'PPPK_PW' : 'PPPK';
  return 'PNS';
}
// --- Jenis Jabatan: kode internal tetap, NAMA tampil selalu dari Master Data > Jenis Jabatan ---
const JENIS_KIND_ORDER = ['PELAKSANA', 'FUNGSIONAL', 'PENGAWAS', 'ADMINISTRATOR', 'JPT_PRATAMA', 'JPT_MADYA'];
const MANAJERIAL_KINDS = ['PENGAWAS', 'ADMINISTRATOR', 'JPT_PRATAMA', 'JPT_MADYA'];
const JENIS_DEFAULT_NAMA = { PELAKSANA: 'Pelaksana', FUNGSIONAL: 'Fungsional', PENGAWAS: 'Pengawas', ADMINISTRATOR: 'Administrator',
  JPT_PRATAMA: 'Pimpinan Tinggi Pratama', JPT_MADYA: 'Pimpinan Tinggi Madya' };
function jenisKind(text) {                                   // sama dengan klasifikasi di server
  const t = String(text === null || text === undefined ? '' : text).toLowerCase().replace(/\s+/g, ' ').trim().replace(/^jabatan /, '');
  if (t.indexOf('pimpinan tinggi madya') > -1 || /\bjpt\b.*\bmadya\b/.test(t)) return 'JPT_MADYA';
  if (t.indexOf('pimpinan tinggi pratama') > -1 || /\bjpt\b.*\bpratama\b/.test(t)) return 'JPT_PRATAMA';
  if (t.indexOf('administrator') > -1) return 'ADMINISTRATOR';
  if (t.indexOf('pengawas') > -1) return 'PENGAWAS';
  if (t.indexOf('fungsional') > -1) return 'FUNGSIONAL';
  if (t.indexOf('pelaksana') > -1) return 'PELAKSANA';
  return '';
}
let _jn = { src: null, map: null };
function jenisNames() {
  const src = R().jenisJabatan;
  if (_jn.src !== src || !_jn.map) {
    const m = {};
    (src || []).forEach((r) => { const k = jenisKind(r.Nama); if (k && !m[k]) m[k] = String(r.Nama).trim(); });
    JENIS_KIND_ORDER.forEach((k) => { if (!m[k]) m[k] = JENIS_DEFAULT_NAMA[k]; });
    _jn = { src: src, map: m };
  }
  return _jn.map;
}
function jenisName(kind) { return jenisNames()[kind]; }
function normJenis(text) { const k = jenisKind(text); return k ? jenisNames()[k] : String(text === null || text === undefined ? '' : text); }
function manajerialNames() { return MANAJERIAL_KINDS.map(jenisName); }
/** Nilai unik Jenis Jabatan pada data, diurutkan menurut urutan jenis baku (lalu abjad). */
function jenisOptionsFrom(rows) {
  const set = {}; rows.forEach((r) => { if (r.jenisJabatan) set[r.jenisJabatan] = 1; });
  const ord = (n) => { const i = JENIS_KIND_ORDER.indexOf(jenisKind(n)); return i === -1 ? 99 : i; };
  return Object.keys(set).sort((x, y) => ord(x) - ord(y) || x.localeCompare(y, 'id'));
}
function parseDdMmYyyyClient(str) {
  if (!str) return null;
  const p = String(str).split('-'); if (p.length !== 3) return null;
  return new Date(Number(p[2]), Number(p[1]) - 1, Number(p[0]));
}
function selectOptions(list, valueField, labelField, selected, placeholder) {
  let html = placeholder !== false ? '<option value="">' + (placeholder || 'Semua') + '</option>' : '';
  list.forEach((it) => {
    const val = valueField ? it[valueField] : it;
    const lbl = labelField ? it[labelField] : it;
    html += '<option value="' + escapeHtml(val) + '"' + (String(selected) === String(val) ? ' selected' : '') + '>' + escapeHtml(lbl) + '</option>';
  });
  return html;
}
function unitKerjaForPD(pd) { return R().unitKerja.filter((u) => !pd || u.PerangkatDaerah === pd); }
function emptyState(msg) { return '<div class="empty-state"><span class="material-symbols-outlined">inbox</span><span>' + escapeHtml(msg) + '</span></div>'; }
function skeletonPage() {
  return '<div class="kpi-grid">' + '<div class="skeleton skel-kpi"></div>'.repeat(4) + '</div>' +
    '<div class="panel"><div class="skeleton skel-row" style="width:40%"></div>' + '<div class="skeleton skel-row"></div>'.repeat(6) + '</div>';
}

/** Panggilan TULIS/aksi eksplisit: tampilkan overlay, tampilkan pesan galat jelas, kembalikan null bila gagal. */
async function sv(action, data, opts) {
  showLoading();
  try { const d = await api(action, data, opts); return (d === null || d === undefined) ? true : d; }
  catch (err) { if (err.code !== 'AUTH') showToast(err.message || 'Terjadi kesalahan pada server.', 'error'); return null; }
  finally { hideLoading(); }
}

function setSync(state) {
  const d = $('syncDot'), t = $('syncText'); if (!d) return;
  d.classList.toggle('syncing', state === 'syncing'); d.classList.toggle('offline', state === 'offline');
  t.textContent = state === 'syncing' ? 'Menyegarkan…' : state === 'offline' ? 'Offline (data tersimpan)' : 'Terbarui';
}

// ---------------------------------------------------------------------------
// 3. AUTENTIKASI
// ---------------------------------------------------------------------------
window.addEventListener('DOMContentLoaded', bootstrap);

async function bootstrap() {
  registerServiceWorker();
  setupInstallPrompt();
  Api.onAuthLost = (msg) => { if (SessionStore.token) { showToast(msg || 'Sesi berakhir. Silakan masuk kembali.', 'error'); doLogout(false); } };
  document.addEventListener('click', onDelegatedClick);
  window.addEventListener('hashchange', () => { if (!$('appRoot').classList.contains('hidden')) showPage(currentHashPage()); });
  window.addEventListener('online', () => { if (SessionStore.token) refreshBoot(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && SessionStore.token) checkVersion(); });

  if (SessionStore.load() && SessionStore.token) {
    AppState.me = { email: SessionStore.data.email, username: SessionStore.data.username, nama: SessionStore.data.nama,
      peran: SessionStore.data.peran, allowedPD: SessionStore.data.allowedPD };
    await enterApp();
  } else {
    showLogin();
  }
}

function showLogin() {
  $('appRoot').classList.add('hidden');
  $('loginRoot').classList.remove('hidden');
  if (/GANTI_DENGAN/.test(GAS_URL)) {
    const eb = $('loginError');
    eb.textContent = 'Konfigurasi belum lengkap: isi GAS_URL di js/config.js.'; eb.classList.remove('hidden');
  }
  setupGoogleLogin();
}

function togglePasswordVisibility() {
  const input = $('loginPassword'), icon = $('pwToggleIcon');
  if (input.type === 'password') { input.type = 'text'; icon.textContent = 'visibility_off'; }
  else { input.type = 'password'; icon.textContent = 'visibility'; }
}

async function handleLogin(ev) {
  ev.preventDefault();
  const email = $('loginEmail').value.trim();
  const pin = $('loginPassword').value;
  const errBox = $('loginError');
  errBox.classList.add('hidden');
  if (!/^\d{6}$/.test(pin)) { errBox.textContent = 'PIN harus 6 digit angka.'; errBox.classList.remove('hidden'); return; }
  const btn = $('loginSubmitBtn');
  btn.disabled = true; btn.textContent = 'Memeriksa...';
  try {
    const d = await api('login', { email: email, pin: pin });
    await completeLogin(d);
  } catch (e) {
    errBox.textContent = e.message || 'Email atau PIN salah.'; errBox.classList.remove('hidden');
  } finally { btn.disabled = false; btn.textContent = 'Masuk'; }
}

/** Dipakai bersama oleh login PIN dan login Google: simpan sesi lalu masuk aplikasi. */
async function completeLogin(d) {
  SessionStore.save({ token: d.token, email: d.email, username: d.username, nama: d.nama, peran: d.peran, allowedPD: d.allowedPD });
  AppState.me = { email: d.email, username: d.username, nama: d.nama, peran: d.peran, allowedPD: d.allowedPD, wajibGantiPin: d.wajibGantiPin };
  $('loginPassword').value = '';
  $('loginError').classList.add('hidden');
  await enterApp();
  if (d.wajibGantiPin) openChangePin(true);
}

// ---------------------------------------------------------------------------
// Login Google (OAuth 2.0 / Google Identity Services) — berdampingan dengan email + PIN.
// Client ID dibaca dari backend (doGet) supaya config.js tetap hanya berisi GAS_URL.
// Token ID diverifikasi di SERVER; browser hanya meneruskannya bersama nonce sekali pakai.
// ---------------------------------------------------------------------------
const GCID_KEY = 'ejabatan_gcid';
let _gsiPromise = null, _gNonce = null;

function randomNonce() {
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function loadGsi() {
  if (window.google && google.accounts && google.accounts.id) return Promise.resolve();
  if (_gsiPromise) return _gsiPromise;
  _gsiPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
    s.onload = resolve; s.onerror = () => { _gsiPromise = null; reject(new Error('Layanan Google tidak dapat dimuat.')); };
    document.head.appendChild(s);
  });
  return _gsiPromise;
}
async function fetchGoogleClientId() {
  try {
    const res = await fetch(GAS_URL, { redirect: 'follow' });
    const j = await res.json();
    const cid = (j && j.data && j.data.googleClientId) || '';
    try { if (cid) localStorage.setItem(GCID_KEY, cid); else localStorage.removeItem(GCID_KEY); } catch (e) { }
    return cid;
  } catch (e) { return null; }                               // jaringan gagal → pakai cache bila ada
}
async function setupGoogleLogin() {
  const wrap = $('googleBtnWrap');
  if (!wrap || /GANTI_DENGAN/.test(GAS_URL) || !/^https?:$/.test(location.protocol)) return;
  let cached = ''; try { cached = localStorage.getItem(GCID_KEY) || ''; } catch (e) { }
  let cid = cached;
  if (cached) fetchGoogleClientId().then((n) => { if (n !== null && n !== cached) setupGoogleLogin(); });   // segarkan diam-diam
  else { cid = await fetchGoogleClientId() || ''; }
  if (!cid) { wrap.classList.add('hidden'); return; }
  try { await loadGsi(); } catch (e) { wrap.classList.add('hidden'); return; }
  _gNonce = randomNonce();                                    // nonce BARU tiap kali (anti-replay)
  google.accounts.id.initialize({ client_id: cid, callback: onGoogleCredential, nonce: _gNonce, auto_select: false, cancel_on_tap_outside: true });
  const holder = $('googleBtn'); holder.innerHTML = '';
  google.accounts.id.renderButton(holder, { type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular',
    logo_alignment: 'left', locale: 'id', width: Math.min(320, Math.max(220, (holder.clientWidth || 320))) });
  wrap.classList.remove('hidden');
}
async function onGoogleCredential(resp) {
  const errBox = $('loginError'); errBox.classList.add('hidden');
  if (!resp || !resp.credential) return;
  showLoading();
  try {
    const d = await api('googleLogin', { credential: resp.credential, nonce: _gNonce });
    await completeLogin(d);
  } catch (e) {
    errBox.textContent = e.message || 'Login Google gagal.'; errBox.classList.remove('hidden');
    setupGoogleLogin();                                       // nonce lama sudah terpakai → siapkan yang baru
  } finally { hideLoading(); }
}

function applyMe(me) {
  AppState.me = Object.assign({}, AppState.me, me);
  SessionStore.patch({ peran: me.peran, nama: me.nama, allowedPD: me.allowedPD });
  $('sidebarUserName').textContent = me.nama || me.username;
  $('sidebarUserRole').textContent = me.peran === 'Admin' ? 'Administrator' : 'Operator';
  $('userAvatar').textContent = (me.nama || me.username || '?').trim().charAt(0).toUpperCase();
  const adm = me.peran === 'Admin';
  document.querySelectorAll('.admin-only').forEach((el) => { el.style.display = adm ? '' : 'none'; });
  const lbl = $('menuLabelAdmin'); if (lbl) lbl.style.display = adm ? '' : 'none';
  if (me.wajibGantiPin && $('modalPin').classList.contains('hidden')) openChangePin(true);
}

function applyConfigUi() {
  const c = (Store.boot && Store.boot.config) || {};
  if (c.APP_NAME) { $('brandName').textContent = c.APP_NAME; $('topbarAppName').textContent = c.APP_NAME; }
  if (c.INSTANSI) $('brandSub').textContent = c.INSTANSI;
  if (c.TAHUN_ANGGARAN) $('taBadge').textContent = 'TA ' + c.TAHUN_ANGGARAN;
}

async function enterApp() {
  $('loginRoot').classList.add('hidden');
  $('appRoot').classList.remove('hidden');
  applyMe(AppState.me);
  const email = SessionStore.data.email;

  const cached = await Idb.get('boot:' + email);          // data tersimpan dari kunjungan sebelumnya
  if (cached && cached.data) {
    Store.boot = cached.data; Store.ver = cached.data.ver; Store.verAsn = cached.data.verAsn;
    applyConfigUi();
    showPage(currentHashPage());                           // tampil INSTAN
    refreshBoot();                                         // segarkan diam-diam
  } else {
    showPage(currentHashPage());                           // skeleton
    await refreshBoot({ force: true });
  }
  startPolling();
  schedulePrefetch();
  Xlsx.preload();
  maybeShowInstallBanner();
}

// --- Ubah PIN sendiri ---
function openChangePin(wajib) {
  ['pinLama', 'pinBaru', 'pinKonfirmasi'].forEach((id) => { $(id).value = ''; });
  $('pinError').classList.add('hidden');
  $('pinNotice').classList.toggle('hidden', !wajib);
  $('pinCancelBtn').style.display = wajib ? 'none' : '';
  openModal('modalPin');
}
async function submitChangePin() {
  const lama = $('pinLama').value, baru = $('pinBaru').value, konf = $('pinKonfirmasi').value;
  const err = $('pinError');
  const showErr = (m) => { err.textContent = m; err.classList.remove('hidden'); };
  err.classList.add('hidden');
  if (!lama) return showErr('PIN lama wajib diisi.');
  if (!/^\d{6}$/.test(baru)) return showErr('PIN baru harus 6 digit angka.');
  if (baru === lama) return showErr('PIN baru harus berbeda dari PIN lama.');
  if (baru !== konf) return showErr('Konfirmasi PIN tidak sama.');
  const btn = $('pinSaveBtn'); btn.disabled = true;
  try {
    const d = await api('changeOwnPin', { pinLama: lama, pinBaru: baru });
    SessionStore.patch({ token: d.token });                // sesi perangkat ini dilanjutkan; perangkat lain berakhir
    if (AppState.me) AppState.me.wajibGantiPin = false;
    closeModal('modalPin');
    showToast('PIN berhasil diubah.', 'success');
  } catch (e) { showErr(e.message || 'Gagal mengubah PIN.'); }
  finally { btn.disabled = false; ['pinLama', 'pinBaru', 'pinKonfirmasi'].forEach((id) => { $(id).value = ''; }); }
}

async function handleLogout() {
  if (SessionStore.token) api('logout').catch(() => { });
  doLogout(true);
}
async function doLogout(clearCache) {
  const email = SessionStore.data && SessionStore.data.email;
  SessionStore.clear();
  stopPolling();
  Store.boot = null; Store.ver = null; Store.verAsn = null; Store.asn = {}; Store.asnP = {}; Store.lap = {}; Store.lapP = {};
  AppState.me = null; AppState.petaFilters = {}; AppState.asnF = { q: '', jabatan: '', pd: '', uk: '', jenis: '', eselon: '', tahun: '', bulan: '', rumpun: '', pTahunIni: false, p12: false };
  document.querySelectorAll('.modal-overlay').forEach((m) => m.classList.add('hidden'));
  try { if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect(); } catch (e) { }
  await Idb.clear();                                       // data pengguna tidak tertinggal di perangkat
  history.replaceState(null, '', location.pathname);
  showLogin();
}

function toggleSidebar() {
  const sb = $('sidebar');
  if (window.innerWidth <= 768) { sb.classList.toggle('mobile-open'); $('sidebarBackdrop').classList.toggle('show', sb.classList.contains('mobile-open')); }
  else sb.classList.toggle('collapsed');
}
function closeSidebarMobile() { $('sidebar').classList.remove('mobile-open'); $('sidebarBackdrop').classList.remove('show'); }

// ---------------------------------------------------------------------------
// 4. STORE DATA: boot, versi, ASN, laporan
// ---------------------------------------------------------------------------
let _bootBusy = null;
function refreshBoot(opts) {
  if (_bootBusy) return _bootBusy;
  _bootBusy = (async () => {
    setSync('syncing');
    try {
      const force = !!(opts && opts.force);
      const d = await api('boot', { ver: force ? undefined : Store.ver });
      if (d.me) applyMe(d.me);
      if (!d.unchanged) {
        const asnChanged = Store.verAsn !== d.verAsn;
        Store.boot = d; Store.ver = d.ver; Store.verAsn = d.verAsn;
        if (asnChanged) { Store.asn = {}; Store.asnP = {}; }
        Store.lap = {}; Store.lapP = {};
        Idb.set('boot:' + SessionStore.data.email, { ver: d.ver, data: d });
        applyConfigUi();
        onDataRefreshed();
      }
      setSync('ok');
    } catch (e) {
      if (e.code === 'OFFLINE' || e.code === 'NETWORK' || e.code === 'TIMEOUT') setSync('offline');
      else { setSync('ok'); if (!Store.boot && e.code !== 'AUTH') showFatal(e.message); }
    } finally { _bootBusy = null; }
  })();
  return _bootBusy;
}

function showFatal(msg) {
  $('contentRoot').innerHTML = '<div class="panel"><h3 class="panel-title"><span class="material-symbols-outlined">cloud_off</span> Data belum dapat dimuat</h3>' +
    '<p style="margin:0 0 12px;">' + escapeHtml(msg) + '</p><button class="btn-primary" onclick="forceSync()">Coba lagi</button></div>';
}
async function forceSync() { await refreshBoot({ force: true }); if (Store.boot) { showToast('Data diperbarui.', 'success'); showPage(AppState.currentPage); } }

/** Dipanggil setelah boot baru (versi berubah). Perbarui hanya bagian yang bergantung data, tanpa merusak input pengguna. */
function onDataRefreshed() {
  if (!Store.boot) return;
  switch (AppState.currentPage) {
    case 'dashboard': renderDashboard(); break;
    case 'peta-jabatan': refreshPetaView(); loadPetaDiagnosa(); break;
    case 'data-asn': showAsn(); break;
    case 'laporan': loadLaporanContent(); break;
    case 'master-data': loadMasterContent(); break;
    case 'pengguna': loadUserContent(); break;
  }
}

let _pollTimer = null;
function startPolling() { stopPolling(); _pollTimer = setInterval(checkVersion, 90000); }
function stopPolling() { if (_pollTimer) clearInterval(_pollTimer); _pollTimer = null; }
async function checkVersion() {
  if (document.hidden || !SessionStore.token || _bootBusy) return;
  try { const d = await api('ping'); if (d.ver !== Store.ver) refreshBoot(); else setSync('ok'); }
  catch (e) { if (e.code === 'OFFLINE' || e.code === 'NETWORK') setSync('offline'); }
}

/** Muat tabel ASN satu kelompok: memori → IndexedDB (jika versi sama) → server. */
function loadAsn(kel) {
  if (Store.asn[kel]) return Promise.resolve(Store.asn[kel]);
  if (Store.asnP[kel]) return Store.asnP[kel];
  const email = SessionStore.data.email;
  const p = (async () => {
    const hit = await Idb.get('asn:' + email + ':' + kel);
    let payload = null;
    if (hit && hit.ver === Store.verAsn && hit.data) payload = hit.data;
    else {
      const d = await api('asnGroup', { kelompok: kel });
      payload = { cols: d.cols, rows: d.rows };
      Store.verAsn = d.verAsn || Store.verAsn;
      Idb.set('asn:' + email + ':' + kel, { ver: Store.verAsn, data: payload });
    }
    const idx = {}; payload.cols.forEach((c, i) => { idx[c] = i; });
    const hay = payload.rows.map((r) => (String(r[idx.NIP]) + ' ' + String(r[idx.Nama])).toLowerCase());
    return (Store.asn[kel] = { cols: payload.cols, rows: payload.rows, idx: idx, hay: hay });
  })();
  Store.asnP[kel] = p;
  const clear = () => { delete Store.asnP[kel]; };
  p.then(clear, clear);
  return p;
}

/** Saat browser menganggur: siapkan tabel ASN & laporan agar klik berikutnya instan. */
function schedulePrefetch() {
  const conn = navigator.connection || {};
  if (conn.saveData) return;                               // hormati mode hemat data
  const go = async () => {
    if (document.hidden || !SessionStore.token) return;
    try { for (const g of ASN_GROUPS) await loadAsn(g); } catch (e) { /* diam: akan dimuat saat dibutuhkan */ }
    try { await prefetchLaporan(); } catch (e) { }
  };
  setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(go, { timeout: 8000 }) : go()), 2500);
}

/** Muat satu laporan: memori → IndexedDB (versi sama) → server. */
function loadLaporanData(jenis) {
  if (Store.lap[jenis]) return Promise.resolve(Store.lap[jenis]);
  if (Store.lapP[jenis]) return Store.lapP[jenis];
  const email = SessionStore.data.email, ver = Store.ver;
  const p = (async () => {
    const hit = await Idb.get('lap:' + email + ':' + jenis);
    if (hit && hit.ver === ver) return (Store.lap[jenis] = hit.data);
    const d = await api('laporan', { jenis: jenis });
    Idb.set('lap:' + email + ':' + jenis, { ver: ver, data: d.data });
    return (Store.lap[jenis] = d.data);
  })();
  Store.lapP[jenis] = p;
  const clear = () => { delete Store.lapP[jenis]; };
  p.then(clear, clear);
  return p;
}
async function prefetchLaporan() {
  const keys = LAPORAN_TABS.map((t) => t.key).filter((k) => !Store.lap[k]);
  if (!keys.length) return;
  const email = SessionStore.data.email, ver = Store.ver;
  // Yang sudah ada di IndexedDB dimuat dari sana; sisanya diambil dalam SATU request batch
  const need = [];
  for (const k of keys) {
    const hit = await Idb.get('lap:' + email + ':' + k);
    if (hit && hit.ver === ver) Store.lap[k] = hit.data; else need.push(k);
  }
  if (!need.length || ver !== Store.ver) return;
  const res = await Api.batchCalls(need.map((k) => ({ action: 'laporan', data: { jenis: k } })));
  res.forEach((r, i) => {
    if (r && r.success && ver === Store.ver) { Store.lap[need[i]] = r.data.data; Idb.set('lap:' + email + ':' + need[i], { ver: ver, data: r.data.data }); }
  });
}

// ---------------------------------------------------------------------------
// 5. ROUTER (hash, tanpa muat ulang halaman; tombol Kembali Android berfungsi)
// ---------------------------------------------------------------------------
const PAGE_TITLES = { 'dashboard': 'Dashboard', 'peta-jabatan': 'Peta Jabatan', 'data-asn': 'Data ASN', 'laporan': 'Laporan', 'master-data': 'Master Data', 'pengguna': 'Pengguna & Akses' };
const PAGE_RENDERERS = { 'dashboard': () => renderDashboard(), 'peta-jabatan': () => renderPetaJabatan(), 'data-asn': () => renderDataAsn(),
  'laporan': () => renderLaporan(), 'master-data': () => renderMasterData(), 'pengguna': () => renderPengguna() };

function currentHashPage() { const h = (location.hash || '').replace('#', ''); return PAGE_RENDERERS[h] ? h : 'dashboard'; }
function navigateTo(page) {
  if (!PAGE_RENDERERS[page]) return;
  if (location.hash !== '#' + page) location.hash = page; else showPage(page);
}
function showPage(page) {
  if (!PAGE_RENDERERS[page]) page = 'dashboard';
  if ((page === 'master-data' || page === 'pengguna') && !isAdmin()) { showToast('Anda tidak memiliki akses ke halaman ini.', 'error'); page = 'dashboard'; }
  AppState.currentPage = page;
  document.querySelectorAll('.nav-link').forEach((el) => el.classList.toggle('active', el.dataset.page === page));
  $('pageTitle').textContent = PAGE_TITLES[page];
  closeSidebarMobile();
  $('contentRoot').scrollTop = 0;
  if (!Store.boot) { $('contentRoot').innerHTML = skeletonPage(); return; }
  PAGE_RENDERERS[page]();
}

// Delegasi klik untuk tombol dinamis (aman dari karakter kutip pada nama jabatan, dll.)
const ACTIONS = {};
function onDelegatedClick(ev) {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.act];
  if (fn) fn(el.dataset, el, ev);
}

// ===========================================================================
// 6. DASHBOARD — dari data boot (tanpa panggilan server)
// ===========================================================================
function renderDashboard() {
  const root = $('contentRoot');
  const d = Store.boot && Store.boot.dash;
  if (!d) { root.innerHTML = skeletonPage(); return; }
  const c = d.counts, totalAsn = d.totalAsn;
  const pct = d.totalFormasi > 0 ? Math.min(100, Math.round((totalAsn / d.totalFormasi) * 100)) : 0;
  const selisihClass = d.selisih < 0 ? 'kpi-error' : '';
  const eye = '<span class="material-symbols-outlined" style="font-size:14px;">visibility</span> Lihat';

  root.innerHTML = `
    <div class="page-header">
      <h2>Dashboard</h2>
      <span class="badge-count"><span class="material-symbols-outlined" style="font-size:15px;">update</span> Diperbarui ${escapeHtml(new Date(d.updatedAt).toLocaleString('id-ID'))}</span>
      <div class="page-header-actions">
        <button class="btn-secondary" onclick="forceSync()"><span class="material-symbols-outlined">sync</span> Sinkronisasi Data</button>
      </div>
    </div>

    <div class="info-banner">
      <span class="material-symbols-outlined">info</span>
      <span>Ringkasan ini menampilkan agregat Formasi vs ASN Tahun Anggaran berjalan, dihitung otomatis dari Peta Jabatan dan Data ASN.</span>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-top"><span class="kpi-label">Total Formasi</span><span class="material-symbols-outlined" style="color:var(--primary)">work</span></div><div class="kpi-value">${fmtNum(d.totalFormasi)}</div></div>
      <div class="kpi-card"><div class="kpi-top"><span class="kpi-label">CPNS</span><span class="status-pill status-cpns">CPNS</span></div><div class="kpi-value">${fmtNum(c.CPNS)}</div><button class="kpi-link" onclick="openAsnModal('CPNS','','','','CPNS')">${eye}</button></div>
      <div class="kpi-card"><div class="kpi-top"><span class="kpi-label">PNS</span><span class="status-pill status-fulfilled">PNS</span></div><div class="kpi-value">${fmtNum(c.PNS)}</div><button class="kpi-link" onclick="openAsnModal('PNS','','','','PNS')">${eye}</button></div>
      <div class="kpi-card"><div class="kpi-top"><span class="kpi-label">PPPK</span><span class="status-pill status-pppk">PPPK</span></div><div class="kpi-value">${fmtNum(c.PPPK)}</div><button class="kpi-link" onclick="openAsnModal('PPPK','','','','PPPK')">${eye}</button></div>
      <div class="kpi-card"><div class="kpi-top"><span class="kpi-label">PPPK Paruh Waktu</span><span class="status-pill status-pppkpw">PPPK PW</span></div><div class="kpi-value">${fmtNum(c.PPPK_PW)}</div><button class="kpi-link" onclick="openAsnModal('PPPK Paruh Waktu','','','','PARUH')">${eye}</button></div>
      <div class="kpi-card">
        <div class="kpi-top"><span class="kpi-label">Total Ketersediaan ASN</span><span class="material-symbols-outlined" style="color:var(--primary)">groups</span></div>
        <div class="kpi-value">${fmtNum(totalAsn)}</div>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <span class="kpi-sub">${pct}% dari total formasi</span>
      </div>
      <div class="kpi-card ${selisihClass}">
        <div class="kpi-top"><span class="kpi-label">Selisih Formasi</span><span class="material-symbols-outlined">${d.selisih < 0 ? 'trending_down' : 'trending_up'}</span></div>
        <div class="kpi-value">${d.selisih > 0 ? '+' : ''}${fmtNum(d.selisih)}</div>
        <span class="kpi-sub">${d.selisih < 0 ? 'Kekurangan ASN' : 'Surplus / terpenuhi'}</span>
      </div>
    </div>

    <div class="bento-grid">
      <div class="panel">
        <h3 class="panel-title"><span class="material-symbols-outlined">bar_chart</span> Formasi vs Jumlah ASN berdasarkan Jenis Jabatan</h3>
        ${groupedBarChart((d.byJenis || []).map((x) => x.jenis), [
          { name: 'Formasi', color: SERIES_COLORS[0], values: (d.byJenis || []).map((x) => x.formasi) },
          { name: 'Jumlah ASN', color: SERIES_COLORS[1], values: (d.byJenis || []).map((x) => x.asn) }])}
      </div>
      <div class="panel">
        <h3 class="panel-title"><span class="material-symbols-outlined">donut_large</span> Komposisi Status ASN</h3>
        ${donutChart([
          { label: 'CPNS', value: c.CPNS, color: '#1D4ED8' }, { label: 'PNS', value: c.PNS, color: '#166534' },
          { label: 'PPPK', value: c.PPPK, color: '#6B21A8' }, { label: 'PPPK PW', value: c.PPPK_PW, color: '#9A3412' }])}
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <h3 class="panel-title"><span class="material-symbols-outlined">category</span> Jumlah ASN berdasarkan Rumpun Jabatan</h3>
        ${barRows(rumpunTop(d.byRumpun), 'var(--primary)')}
      </div>
      <div class="panel">
        <h3 class="panel-title"><span class="material-symbols-outlined">event_upcoming</span> Proyeksi Pensiun Jabatan Manajerial (5 Tahun)</h3>
        ${groupedBarChart((d.pensiun || {}).tahun || [], Object.keys((d.pensiun || {}).manajerial || {}).map((k, i) => ({ name: k, color: SERIES_COLORS[i], values: d.pensiun.manajerial[k] })))}
      </div>
    </div>

    <div class="panel">
      <h3 class="panel-title"><span class="material-symbols-outlined">event_upcoming</span> Proyeksi Pensiun Jabatan Non Manajerial (5 Tahun)</h3>
      ${groupedBarChart((d.pensiun || {}).tahun || [], Object.keys((d.pensiun || {}).nonManajerial || {}).map((k, i) => ({ name: k, color: SERIES_COLORS[i], values: d.pensiun.nonManajerial[k] })))}
    </div>`;
}

/** Rumpun: 10 terbanyak, sisanya digabung "Lainnya". */
function rumpunTop(list) {
  const out = {}; const arr = list || [];
  arr.slice(0, 10).forEach(x => { out[x.rumpun] = x.jumlah; });
  const rest = arr.slice(10).reduce((a, x) => a + x.jumlah, 0);
  if (rest) out['Lainnya'] = rest;
  return out;
}

// ---- Diagram batang berkelompok (SVG ringan, tanpa pustaka) ----
const SERIES_COLORS = ['#1B4332', '#D4A017', '#1D4ED8', '#9A3412', '#6B21A8', '#166534'];
function groupedBarChart(cats, series) {
  const all = series.reduce((a, s) => a.concat(s.values), []);
  const maxV = Math.max(0, ...all);
  if (!cats.length || maxV === 0) return emptyState('Belum ada data untuk ditampilkan.');
  const W = 640, H = 260, pl = 40, pr = 8, pt = 22, pb = 34;
  const step = maxV <= 4 ? 1 : Math.pow(10, Math.floor(Math.log10(maxV / 4)));
  const unit = [1, 2, 2.5, 5, 10].map(m => m * step).find(u => maxV / u <= 5) || step * 10;
  const top = Math.ceil(maxV / unit) * unit;
  const gw = (W - pl - pr) / cats.length;
  const bw = Math.max(6, Math.min(30, (gw - 14) / series.length));
  const y = v => pt + (H - pt - pb) * (1 - v / top);
  let svg = '';
  for (let t = 0; t <= top; t += unit) {
    svg += '<line x1="' + pl + '" x2="' + (W - pr) + '" y1="' + y(t) + '" y2="' + y(t) + '" stroke="var(--outline)" stroke-width="1"/>' +
           '<text x="' + (pl - 6) + '" y="' + (y(t) + 4) + '" text-anchor="end" font-size="10" fill="var(--on-surface-variant)">' + fmtNum(t) + '</text>';
  }
  cats.forEach((c, ci) => {
    const gx = pl + ci * gw + (gw - bw * series.length) / 2;
    series.forEach((s, si) => {
      const v = s.values[ci] || 0, x = gx + si * bw, h = (H - pb) - y(v);
      svg += '<rect x="' + x + '" y="' + y(v) + '" width="' + (bw - 2) + '" height="' + Math.max(0, h) + '" rx="2" fill="' + s.color + '"><title>' + escapeHtml(c) + ' — ' + escapeHtml(s.name) + ': ' + fmtNum(v) + '</title></rect>';
      if (v > 0) svg += '<text x="' + (x + (bw - 2) / 2) + '" y="' + (y(v) - 4) + '" text-anchor="middle" font-size="10" font-weight="600" fill="var(--on-surface)">' + fmtNum(v) + '</text>';
    });
    const lbl = String(c).length > 16 ? String(c).slice(0, 15) + '…' : String(c);
    svg += '<text x="' + (pl + ci * gw + gw / 2) + '" y="' + (H - pb + 16) + '" text-anchor="middle" font-size="11" fill="var(--on-surface-variant)"><title>' + escapeHtml(c) + '</title>' + escapeHtml(lbl) + '</text>';
  });
  const legend = series.map(s => '<span class="legend-row"><span class="legend-dot" style="background:' + s.color + '"></span>' + escapeHtml(s.name) + '</span>').join('');
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" style="max-height:300px;">' + svg + '</svg>' +
         '<div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:8px;">' + legend + '</div>';
}

function donutChart(segments) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  const r = 44, circumf = 2 * Math.PI * r;
  let offset = 0;
  const circles = segments.map(seg => {
    const frac = seg.value / total;
    const dash = frac * circumf;
    const c = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${seg.color}" stroke-width="16"
      stroke-dasharray="${dash} ${circumf - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 60 60)"/>`;
    offset += dash;
    return c;
  }).join('');
  const legend = segments.map(seg => `
    <div class="legend-row"><span class="legend-dot" style="background:${seg.color}"></span>
    <span>${seg.label}</span><span style="margin-left:auto;font-weight:700;">${fmtNum(seg.value)}</span></div>`).join('');
  return `<div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;">
    <svg width="120" height="120" viewBox="0 0 120 120">
      <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--surface-container-high)" stroke-width="16"/>
      ${circles}
    </svg>
    <div style="flex:1;min-width:140px;display:flex;flex-direction:column;gap:6px;">${legend}</div>
  </div>`;
}



// ---- Modal daftar ASN (Dashboard & Peta Jabatan) — memakai tabel lokal bila sudah termuat ----
const MODAL_ASN_MAX_ROWS = 500;
function localAsnList(pd, uk, jab, status) {
  for (const g of ASN_GROUPS) if (!Store.asn[g]) return null;       // belum lengkap → pakai server
  const nPD = normKey(pd), nUK = normKey(uk), nJab = normKey(jab);
  const want = status ? statusBucket(status === 'PARUH' ? 'PPPK PARUH WAKTU' : status) : '';
  const out = [];
  ASN_GROUPS.forEach((g) => {
    const d = Store.asn[g], I = d.idx;
    d.rows.forEach((r) => {
      if (pd && normKey(r[I.PerangkatDaerah]) !== nPD) return;
      if (uk && normKey(r[I.UnitKerja]) !== nUK) return;
      if (jab && normKey(r[I.Jabatan]) !== nJab) return;
      if (want && statusBucket(r[I.StatusPegawai]) !== want) return;
      out.push({ NIP: r[I.NIP], Nama: r[I.Nama], StatusPegawai: r[I.StatusPegawai], Jabatan: r[I.Jabatan] });
    });
  });
  return out;
}
async function openAsnModal(title, perangkatDaerah, unitKerja, jabatan, status) {
  $('modalAsnTitle').textContent = 'Daftar ASN — ' + title;
  $('modalAsnSearch').value = '';
  openModal('modalAsn');
  let list = localAsnList(perangkatDaerah, unitKerja, jabatan, status);
  if (list === null) {
    $('modalAsnBody').innerHTML = '<tr><td colspan="4" class="table-empty">Memuat...</td></tr>';
    try { list = await api('asnList', { pd: perangkatDaerah || '', uk: unitKerja || '', jabatan: jabatan || '', status: status || '' }); }
    catch (e) { if (e.code !== 'AUTH') showToast(e.message, 'error'); list = []; }
  }
  AppState.modalAsnListFull = list;
  renderModalAsnList(list);
}
function renderModalAsnList(rows) {
  const body = $('modalAsnBody');
  if (!rows.length) { body.innerHTML = '<tr><td colspan="4" class="table-empty">Tidak ada data.</td></tr>'; return; }
  const shown = rows.slice(0, MODAL_ASN_MAX_ROWS);
  body.innerHTML = shown.map((r) => '<tr><td>' + escapeHtml(r.NIP) + '</td><td>' + escapeHtml(r.Nama) + '</td><td>' + escapeHtml(r.StatusPegawai) + '</td><td>' + escapeHtml(r.Jabatan) + '</td></tr>').join('') +
    (rows.length > shown.length ? '<tr><td colspan="4" class="table-empty">Menampilkan ' + shown.length + ' dari ' + fmtNum(rows.length) + ' ASN. Gunakan kolom cari untuk mempersempit.</td></tr>' : '');
}
const filterModalAsnList = debounce(function () {
  const term = $('modalAsnSearch').value.toLowerCase();
  renderModalAsnList(AppState.modalAsnListFull.filter((r) => String(r.NIP).toLowerCase().includes(term) || String(r.Nama).toLowerCase().includes(term)));
}, 120);

// ===========================================================================
// 7. PETA JABATAN — filter/halaman/unduh seluruhnya di browser
// ===========================================================================
function renderPetaJabatan() {
  $('contentRoot').innerHTML = petaJabatanShell();
  restorePetaInputs();
  refreshPetaView();
  loadPetaDiagnosa();
}

function loadPetaDiagnosa() {
  const box = $('petaDiagBanner');
  const d = Store.boot && Store.boot.diag;
  if (!box || !d) return;
  AppState.diagnosa = d;
  if (!d.tidakCocok && !d.petaDuplikat) { box.innerHTML = ''; return; }
  box.innerHTML = '<div class="warning-banner" style="align-items:center;">' +
    '<span class="material-symbols-outlined">warning</span><span style="flex:1;">' +
    (d.tidakCocok ? '<b>' + fmtNum(d.tidakCocok) + ' dari ' + fmtNum(d.totalAsn) + ' ASN</b> belum cocok dengan baris Peta Jabatan (Perangkat Daerah + Unit Kerja + Jabatan harus sama), sehingga tidak terhitung di rekap. ' : '') +
    (d.petaDuplikat ? fmtNum(d.petaDuplikat) + ' baris Peta Jabatan kembar (kombinasi sama); jumlah ASN hanya dihitung di baris pertama. ' : '') +
    '</span>' + (d.tidakCocok ? '<button type="button" class="btn-secondary btn-sm" onclick="openDiagModal()">Lihat detail</button>' : '') + '</div>';
}
/** Jarak edit (typo) antar dua teks pendek. */
function editDistance(x, y) {
  const m = x.length, n = y.length; if (!m) return n; if (!n) return m;
  let prev = []; for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x.charCodeAt(i - 1) === y.charCodeAt(j - 1) ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
/** Saran penulisan yang mirip dari daftar nama valid: yang mengandung teks, atau beda sedikit huruf. Hanya yang PALING mirip ditampilkan. */
function saranMirip(vNorm, names) {
  if (!vNorm || vNorm.length < 3) return [];
  const res = [];
  names.slice(0, 600).forEach((nm) => {
    const nn = normKey(nm); if (!nn || nn === vNorm) return;
    let skor = -1;
    if (nn.indexOf(vNorm) > -1 || (nn.length >= 4 && vNorm.indexOf(nn) > -1)) skor = 0;
    else if (Math.abs(nn.length - vNorm.length) <= 3) { const dist = editDistance(nn, vNorm); if (dist <= Math.max(2, Math.floor(vNorm.length * 0.15))) skor = dist; }
    if (skor >= 0) res.push({ nm: nm, skor: skor });
  });
  if (!res.length) return [];
  const best = Math.min.apply(null, res.map((x) => x.skor));
  return res.filter((x) => x.skor === best).sort((p, q) => String(p.nm).localeCompare(String(q.nm), 'id')).slice(0, 2).map((x) => x.nm);
}

const DIAG_LABEL = { PD: 'Perangkat Daerah', UK: 'Unit Kerja', JAB: 'Jabatan' };
const DIAG_PILL = { PD: 'status-vacant', UK: 'status-surplus', JAB: 'status-cpns' };

function buildPetaIndex() {
  const ix = { pd: {}, ukByPd: {}, jabByPdUk: {}, pdsOfUk: {}, ukOfJabInPd: {}, pdsOfJab: {} };
  const put = (o, k1, k2, v) => { (o[k1] || (o[k1] = {}))[k2] = v; };
  ((Store.boot && Store.boot.peta) || []).forEach((p) => {
    const pd = normKey(p.PerangkatDaerah), uk = normKey(p.UnitKerja), jb = normKey(p.NamaJabatan);
    ix.pd[pd] = p.PerangkatDaerah;
    put(ix.ukByPd, pd, uk, p.UnitKerja);
    put(ix.jabByPdUk, pd + '|' + uk, jb, p.NamaJabatan);
    put(ix.pdsOfUk, uk, pd, p.PerangkatDaerah);
    put(ix.ukOfJabInPd, pd + '|' + jb, uk, p.UnitKerja);
    put(ix.pdsOfJab, jb, pd, p.PerangkatDaerah);
  });
  return ix;
}

/**
 * Menentukan BAGIAN PERTAMA yang tidak cocok (urutan sama dengan pencocokan Peta: Perangkat Daerah → Unit Kerja → Jabatan)
 * dan menuliskan masalahnya + cara memperbaikinya.
 */
function diagnoseAsn(ix, pdRaw, ukRaw, jabRaw) {
  const pd = normKey(pdRaw), uk = normKey(ukRaw), jb = normKey(jabRaw);
  const vals = (o) => Object.keys(o || {}).map((k) => o[k]);
  const sebut = (arr) => arr.slice(0, 3).map((x) => '"' + x + '"').join(', ') + (arr.length > 3 ? ' dan ' + (arr.length - 3) + ' lainnya' : '');
  const mirip = (v, names) => { const s = saranMirip(v, names); return s.length ? ' Mungkin maksudnya: ' + sebut(s) + '.' : ''; };
  const P = String(pdRaw || '').trim(), U = String(ukRaw || '').trim(), J = String(jabRaw || '').trim();

  if (!pd || !ix.pd[pd]) {
    return { kode: 'PD', detail: (!pd ? 'Kolom Perangkat Daerah di Data ASN kosong.' : 'Perangkat Daerah "' + P + '" tidak ada di Peta Jabatan.') +
      mirip(pd, vals(ix.pd)) + ' Perbaiki penulisan Perangkat Daerah di Data ASN, atau tambahkan Perangkat Daerah ini di Peta Jabatan.' };
  }
  if (!uk || !(ix.ukByPd[pd] || {})[uk]) {
    const lain = vals(ix.pdsOfUk[uk]);
    if (!uk) return { kode: 'UK', detail: 'Kolom Unit Kerja di Data ASN kosong. Isi Unit Kerja sesuai Peta Jabatan.' };
    if (lain.length) return { kode: 'UK', detail: 'Unit Kerja "' + U + '" ada di Peta Jabatan, tetapi pada Perangkat Daerah lain: ' + sebut(lain) + '. ASN ini tercatat pada Perangkat Daerah "' + P + '". Periksa kolom Perangkat Daerah atau Unit Kerja di Data ASN.' };
    return { kode: 'UK', detail: 'Unit Kerja "' + U + '" tidak ada di Peta Jabatan pada Perangkat Daerah "' + P + '".' +
      mirip(uk, vals(ix.ukByPd[pd])) + ' Perbaiki penulisan Unit Kerja di Data ASN, atau tambahkan Unit Kerja ini di Peta Jabatan.' };
  }
  if (!jb) return { kode: 'JAB', detail: 'Kolom Jabatan di Data ASN kosong. Isi Jabatan sesuai Peta Jabatan.' };
  const sama = vals(ix.ukOfJabInPd[pd + '|' + jb]);
  if (sama.length) return { kode: 'JAB', detail: 'Jabatan "' + J + '" tidak ada di Unit Kerja "' + U + '", tetapi ada di Unit Kerja lain pada Perangkat Daerah yang sama: ' + sebut(sama) + '. Periksa kolom Unit Kerja atau Jabatan di Data ASN.' };
  const lainPd = vals(ix.pdsOfJab[jb]);
  if (lainPd.length) return { kode: 'JAB', detail: 'Jabatan "' + J + '" ada di Peta Jabatan, tetapi hanya pada Perangkat Daerah lain: ' + sebut(lainPd) + '. Periksa kolom Perangkat Daerah, Unit Kerja, atau Jabatan di Data ASN.' };
  return { kode: 'JAB', detail: 'Jabatan "' + J + '" tidak ada di Peta Jabatan pada Unit Kerja "' + U + '".' +
    mirip(jb, vals(ix.jabByPdUk[pd + '|' + uk])) + ' Perbaiki penulisan Jabatan di Data ASN, atau tambahkan baris jabatan ini di Peta Jabatan.' };
}

/** Daftar ASN (per orang) yang kombinasi Perangkat Daerah + Unit Kerja + Jabatan-nya tidak ada di Peta Jabatan, beserta masalahnya. */
function buildUnmatchedAsn() {
  const keys = {};
  ((Store.boot && Store.boot.peta) || []).forEach((p) => { keys[normKey(p.PerangkatDaerah) + '|' + normKey(p.UnitKerja) + '|' + normKey(p.NamaJabatan)] = 1; });
  const ix = buildPetaIndex(), memo = {};
  const out = [];
  ASN_GROUPS.forEach((g) => {
    const d = Store.asn[g]; if (!d) return; const I = d.idx;
    d.rows.forEach((r) => {
      const k = normKey(r[I.PerangkatDaerah]) + '|' + normKey(r[I.UnitKerja]) + '|' + normKey(r[I.Jabatan]);
      if (keys[k]) return;
      const dg = memo[k] || (memo[k] = diagnoseAsn(ix, r[I.PerangkatDaerah], r[I.UnitKerja], r[I.Jabatan]));
      out.push({ nama: r[I.Nama], nip: r[I.NIP], uk: r[I.UnitKerja], jab: r[I.Jabatan], sp: r[I.StatusPegawai], kode: dg.kode, detail: dg.detail });
    });
  });
  const cmp = (x, y) => String(x).localeCompare(String(y), 'id');
  return out.sort((x, y) => cmp(x.uk, y.uk) || cmp(x.jab, y.jab) || cmp(x.nama, y.nama));
}
const DIAG_MAX_ROWS = 500;
async function openDiagModal() {
  if (!AppState.diagnosa) return;
  $('modalDiagSearch').value = ''; $('modalDiagFilter').value = '';
  $('modalDiagBody').innerHTML = '<p style="font-size:12.5px;color:var(--on-surface-variant);">Memuat daftar ASN…</p>';
  $('modalDiagRows').innerHTML = '';
  openModal('modalDiag');
  try { await Promise.all(ASN_GROUPS.map(loadAsn)); }
  catch (e) { if (e.code !== 'AUTH') $('modalDiagBody').innerHTML = '<p style="color:var(--error);">' + escapeHtml(e.message) + '</p>'; return; }
  AppState.diagList = buildUnmatchedAsn();
  renderDiagList();
}
function renderDiagList() {
  const all = AppState.diagList || [];
  const term = ($('modalDiagSearch').value || '').toLowerCase().trim();
  const sel = $('modalDiagFilter'), kode = sel.value;
  const cnt = { PD: 0, UK: 0, JAB: 0 }; all.forEach((r) => { cnt[r.kode]++; });
  sel.innerHTML = '<option value="">Semua masalah (' + fmtNum(all.length) + ')</option>' +
    Object.keys(DIAG_LABEL).map((k) => '<option value="' + k + '">' + DIAG_LABEL[k] + ' tidak cocok (' + fmtNum(cnt[k]) + ')</option>').join('');
  sel.value = kode;
  const list = all.filter((r) => (!kode || r.kode === kode) &&
    (!term || [r.nama, r.nip, r.uk, r.jab, r.sp, DIAG_LABEL[r.kode], r.detail].join(' ').toLowerCase().indexOf(term) !== -1));
  const shown = list.slice(0, DIAG_MAX_ROWS);
  const filtered = !!(term || kode);
  let info;
  if (!all.length) info = 'Semua ASN sudah cocok dengan Peta Jabatan.';
  else if (!list.length) info = 'Tidak ada ASN yang sesuai pencarian/filter.';
  else if (filtered) info = 'Ditemukan ' + fmtNum(list.length) + ' dari ' + fmtNum(all.length) + ' ASN yang belum cocok' + (list.length > shown.length ? ' (menampilkan ' + fmtNum(shown.length) + ' pertama)' : '') + '.';
  else info = 'Menampilkan ' + fmtNum(shown.length) + ' dari ' + fmtNum(all.length) + ' ASN yang belum cocok' + (list.length > shown.length ? '. Gunakan kolom cari atau filter untuk mempersempit' : '') + '.';
  const ringkas = all.length ? '<p style="font-size:12.5px;margin:0 0 8px;"><b>Ringkasan masalah:</b> ' +
    Object.keys(DIAG_LABEL).map((k) => DIAG_LABEL[k] + ' tidak cocok: <b>' + fmtNum(cnt[k]) + '</b>').join(' · ') + '</p>' : '';
  $('modalDiagBody').innerHTML = ringkas + '<p style="font-size:12.5px;color:var(--on-surface-variant);margin:0 0 8px;">' + info + '</p>';
  $('modalDiagRows').innerHTML = shown.map((r) => '<tr><td>' + escapeHtml(r.nama) + '</td><td>' + escapeHtml(r.nip) + '</td><td>' + escapeHtml(r.uk) + '</td><td>' + escapeHtml(r.jab) + '</td><td>' + escapeHtml(r.sp) + '</td>' +
    '<td class="diag-cell"><span class="status-pill ' + DIAG_PILL[r.kode] + '">' + DIAG_LABEL[r.kode] + '</span><div class="diag-detail">' + escapeHtml(r.detail) + '</div></td></tr>').join('');
}
const filterDiagList = debounce(renderDiagList, 120);

function petaJabatanShell() {
  const adm = isAdmin();
  return `
    <div class="page-header">
      <h2>Peta Jabatan</h2>
      <span class="badge-count" id="petaTotalBadge">Total: 0 Jabatan</span>
      <div class="page-header-actions">
        <button class="btn-secondary" onclick="openAddPeta()"><span class="material-symbols-outlined">add</span> Tambah Baris</button>
        ${adm ? `<button class="btn-secondary" onclick="openUploadModal('peta')"><span class="material-symbols-outlined">upload_file</span> Unggah Excel</button>
        <button class="btn-secondary" onclick="downloadTemplate('peta-jabatan')"><span class="material-symbols-outlined">description</span> Format Excel</button>` : ''}
        <button class="btn-primary" onclick="exportPeta()"><span class="material-symbols-outlined">download</span> Unduh Excel</button>
      </div>
    </div>

    <div id="petaDiagBanner"></div>
    <div class="filter-shelf">
      <div class="filter-row">
        <input type="text" class="field-input" id="fPetaPD" list="dlPetaPD" placeholder="Perangkat Daerah Teratas" aria-label="Perangkat Daerah Teratas" title="Ketik untuk mencari, atau pilih dari daftar" autocomplete="off" oninput="onPetaPDInput()">
        <datalist id="dlPetaPD">${dlOptions(R().perangkatDaerah.map((x) => x.Nama))}</datalist>
        <input type="text" class="field-input" id="fPetaUK" list="dlPetaUK" placeholder="Unit Kerja" aria-label="Unit Kerja" title="Ketik untuk mencari, atau pilih dari daftar" autocomplete="off" oninput="applyPetaFiltersDebounced()">
        <datalist id="dlPetaUK"></datalist>
        <input type="text" class="field-input" id="fPetaJUK" list="dlPetaJUK" placeholder="Jenis Unit Kerja" aria-label="Jenis Unit Kerja" title="Ketik untuk mencari, atau pilih dari daftar" autocomplete="off" oninput="applyPetaFiltersDebounced()">
        <datalist id="dlPetaJUK">${dlOptions(R().jenisUnitKerja.map((x) => x.Nama))}</datalist>
        <input type="text" class="field-input" id="fPetaNama" list="dlPetaJabatan" placeholder="Cari / pilih Nama Jabatan..." aria-label="Cari atau pilih Nama Jabatan" autocomplete="off" oninput="applyPetaFiltersDebounced()">
        <datalist id="dlPetaJabatan">${petaJabatanOptions()}</datalist>
        <select class="field-input" id="fPetaEselon" onchange="applyPetaFilters()">${selectOptions(['I', 'II', 'III', 'IV', 'V'].map((x) => ({ v: x })), 'v', 'v', '', 'Eselon')}</select>
        <input type="text" class="field-input" id="fPetaJenis" list="dlPetaJenis" placeholder="Jenis Jabatan" aria-label="Jenis Jabatan" title="Ketik untuk mencari, atau pilih dari daftar" autocomplete="off" oninput="applyPetaFiltersDebounced()">
        <datalist id="dlPetaJenis">${dlOptions(R().jenisJabatan.map((x) => x.Nama))}</datalist>
        <input type="text" class="field-input" id="fPetaKlas" list="dlPetaKlas" placeholder="Klasifikasi" aria-label="Klasifikasi" title="Ketik untuk mencari, atau pilih dari daftar" autocomplete="off" oninput="applyPetaFiltersDebounced()">
        <datalist id="dlPetaKlas">${dlOptions(R().klasifikasi.map((x) => x.Nama))}</datalist>
        <input type="text" class="field-input" id="fPetaRumpun" list="dlPetaRumpun" placeholder="Rumpun Jabatan" aria-label="Rumpun Jabatan" title="Ketik untuk mencari, atau pilih dari daftar" autocomplete="off" oninput="applyPetaFiltersDebounced()">
        <datalist id="dlPetaRumpun">${dlOptions(R().rumpun.map((x) => x.Nama))}</datalist>
        <button class="btn-secondary btn-sm" onclick="resetPetaFilters()">Reset</button>
      </div>
      <div class="filter-chips" id="petaChips"></div>
    </div>

    <div class="kpi-grid peta-summary" id="petaSummary" aria-live="polite"></div>

    <div class="table-scroll" style="max-height:62vh;">
      <table class="data-table" id="petaTable">
        <thead><tr>
          <th>Perangkat Daerah</th><th>Unit Kerja</th>
          <th>Jenis Unit Kerja</th><th>Nama Jabatan</th><th>Eselon</th><th>Jenis Jabatan</th>
          <th>Klasifikasi</th><th>Rumpun</th><th>Kelas</th>
          <th class="col-num">Formasi</th>
          <th class="col-num col-calc">CPNS</th><th class="col-num col-calc">PNS</th>
          <th class="col-num col-calc">PPPK</th><th class="col-num col-calc">PPPK PW</th>
          <th class="col-num col-calc">Total ASN</th><th class="col-calc">Selisih</th>
          <th>Aksi</th>
        </tr></thead>
        <tbody id="petaBody"></tbody>
      </table>
    </div>
    <div class="calc-banner">Σ Kolom CPNS–Selisih: Dihitung Otomatis dari Data ASN</div>
    <div class="pagination-bar">
      <span style="font-size:12.5px;color:var(--on-surface-variant);" id="petaPageInfo"></span>
      <div class="pagination-controls">
        <button class="icon-btn icon-btn-sm" aria-label="Halaman sebelumnya" onclick="changePetaPage(-1)"><span class="material-symbols-outlined">chevron_left</span></button>
        <button class="icon-btn icon-btn-sm" aria-label="Halaman berikutnya" onclick="changePetaPage(1)"><span class="material-symbols-outlined">chevron_right</span></button>
      </div>
    </div>`;
}

const PETA_FIELD_INPUT = { PerangkatDaerah: 'fPetaPD', UnitKerja: 'fPetaUK', JenisUnitKerja: 'fPetaJUK', NamaJabatan: 'fPetaNama',
  Eselon: 'fPetaEselon', JenisJabatan: 'fPetaJenis', KlasifikasiJabatan: 'fPetaKlas', RumpunJabatan: 'fPetaRumpun' };

function dlOptions(names) {
  const seen = {}; const out = [];
  names.forEach((n) => { const v = String(n || '').trim(); if (v && !seen[v]) { seen[v] = 1; out.push(v); } });
  return out.sort((x, y) => x.localeCompare(y, 'id')).map((v) => '<option value="' + escapeHtml(v) + '"></option>').join('');
}

/** Filter teks: bila teks PERSIS sama dengan salah satu pilihan daftar → cocok persis; selain itu → mengandung teks (tanpa peduli huruf besar/kecil). */
const PETA_TEXT_SOURCES = {
  PerangkatDaerah: () => R().perangkatDaerah.map((x) => x.Nama), UnitKerja: () => R().unitKerja.map((x) => x.NamaUnitKerja),
  JenisUnitKerja: () => R().jenisUnitKerja.map((x) => x.Nama), JenisJabatan: () => R().jenisJabatan.map((x) => x.Nama),
  KlasifikasiJabatan: () => R().klasifikasi.map((x) => x.Nama), RumpunJabatan: () => R().rumpun.map((x) => x.Nama)
};
function petaTextMatcher(field, value) {
  const q = normKey(value); if (!q) return null;
  const exact = PETA_TEXT_SOURCES[field]().some((n) => normKey(n) === q);
  return exact ? (v) => normKey(v) === q : (v) => normKey(v).indexOf(q) !== -1;
}
/** Saran Unit Kerja mengikuti isian Perangkat Daerah (persis atau sebagian). */
function refreshPetaUkList() {
  const m = petaTextMatcher('PerangkatDaerah', $('fPetaPD').value);
  $('dlPetaUK').innerHTML = dlOptions(R().unitKerja.filter((u) => !m || m(u.PerangkatDaerah)).map((u) => u.NamaUnitKerja));
}

function restorePetaInputs() {
  const f = AppState.petaFilters;
  Object.keys(PETA_FIELD_INPUT).forEach((k) => { $(PETA_FIELD_INPUT[k]).value = f[k] || ''; });
  refreshPetaUkList();
}
function onPetaPDChange() { refreshPetaUkList(); applyPetaFilters(); }
const onPetaPDInput = debounce(onPetaPDChange, 140);
function petaJabatanOptions() {
  const names = {};
  (R().jabatan || []).forEach((x) => { if (x.NamaJabatan) names[x.NamaJabatan] = 1; });
  ((Store.boot && Store.boot.peta) || []).forEach((x) => { if (x.NamaJabatan) names[x.NamaJabatan] = 1; });
  return Object.keys(names).sort((a, b) => a.localeCompare(b, 'id')).map((n) => '<option value="' + escapeHtml(n) + '"></option>').join('');
}

function filteredPeta() {
  const f = AppState.petaFilters;
  const q = normKey(f.NamaJabatan);
  const keys = Object.keys(f).filter((k) => k !== 'NamaJabatan' && f[k]);
  const tests = keys.map((k) => PETA_TEXT_SOURCES[k]
    ? { k: k, fn: petaTextMatcher(k, f[k]) }
    : { k: k, fn: (v) => String(v) === String(f[k]) });          // Eselon: tetap persis
  return ((Store.boot && Store.boot.peta) || []).filter((r) => {
    for (let i = 0; i < tests.length; i++) if (!tests[i].fn(r[tests[i].k])) return false;
    return !q || normKey(r.NamaJabatan).indexOf(q) !== -1;
  });
}
function refreshPetaView() {
  if (!$('petaBody')) return;
  AppState.petaView = filteredPeta();
  const tp = Math.max(1, Math.ceil(AppState.petaView.length / AppState.petaPageSize));
  if (AppState.petaPage > tp) AppState.petaPage = tp;
  $('petaTotalBadge').textContent = 'Total: ' + fmtNum(AppState.petaView.length) + ' Jabatan Terdaftar';
  renderPetaSummary();
  const dl = $('dlPetaJabatan'); if (dl) dl.innerHTML = petaJabatanOptions();
  renderPetaChips();
  renderPetaTable();
}
/** Jumlah PNS / PPPK / PPPK PW dari SELURUH baris yang lolos filter aktif (bukan hanya halaman yang tampil). */
function renderPetaSummary() {
  const box = $('petaSummary'); if (!box) return;
  let cpns = 0, pns = 0, pppk = 0, pw = 0;
  const rows = AppState.petaView;
  for (let i = 0; i < rows.length; i++) { const r = rows[i]; cpns += r.JumlahCPNS || 0; pns += r.JumlahPNS || 0; pppk += r.JumlahPPPK || 0; pw += r.JumlahPPPKPW || 0; }
  const n = fmtNum(rows.length) + ' jabatan';
  box.innerHTML =
    '<div class="kpi-card"><div class="kpi-top"><span class="kpi-label">PNS</span><span class="status-pill status-fulfilled">PNS</span></div><div class="kpi-value">' + fmtNum(pns) + '</div><span class="kpi-sub">CPNS: ' + fmtNum(cpns) + ' · ' + n + '</span></div>' +
    '<div class="kpi-card"><div class="kpi-top"><span class="kpi-label">PPPK</span><span class="status-pill status-pppk">PPPK</span></div><div class="kpi-value">' + fmtNum(pppk) + '</div><span class="kpi-sub">' + n + '</span></div>' +
    '<div class="kpi-card"><div class="kpi-top"><span class="kpi-label">PPPK Paruh Waktu</span><span class="status-pill status-pppkpw">PPPK PW</span></div><div class="kpi-value">' + fmtNum(pw) + '</div><span class="kpi-sub">' + n + '</span></div>';
}
function renderPetaChips() {
  const f = AppState.petaFilters;
  $('petaChips').innerHTML = Object.keys(f).filter((k) => f[k]).map((k) =>
    '<span class="chip">' + escapeHtml(f[k]) + '<button data-act="peta-chip" data-k="' + k + '" aria-label="Hapus filter"><span class="material-symbols-outlined" style="font-size:13px;">close</span></button></span>').join('');
}
ACTIONS['peta-chip'] = (d) => { delete AppState.petaFilters[d.k]; AppState.petaPage = 1; restorePetaInputs(); refreshPetaView(); };

function applyPetaFilters() {
  const f = {};
  Object.keys(PETA_FIELD_INPUT).forEach((k) => { const v = $(PETA_FIELD_INPUT[k]).value; if (v) f[k] = v; });
  AppState.petaFilters = f; AppState.petaPage = 1;
  refreshPetaView();
}
const applyPetaFiltersDebounced = debounce(applyPetaFilters, 140);
function resetPetaFilters() { AppState.petaFilters = {}; AppState.petaPage = 1; restorePetaInputs(); refreshPetaView(); }

function selisihPill(selisih) {
  if (selisih === 0) return '<span class="status-pill status-fulfilled">Terpenuhi</span>';
  if (selisih > 0) return '<span class="status-pill status-surplus">Lebih ' + selisih + '</span>';
  return '<span class="status-pill status-vacant">Kurang ' + Math.abs(selisih) + '</span>';
}

function renderPetaTable() {
  const adm = isAdmin();
  const cols = 17;
  const start = (AppState.petaPage - 1) * AppState.petaPageSize;
  const pageRows = AppState.petaView.slice(start, start + AppState.petaPageSize);
  const body = $('petaBody');
  if (!pageRows.length) { body.innerHTML = '<tr><td colspan="' + cols + '" class="table-empty">Tidak ada data Peta Jabatan.</td></tr>'; }
  else {
    const cnt = (i, st, v) => '<td class="col-num col-calc"><button class="btn-ghost btn-sm" data-act="peta-asn" data-i="' + i + '" data-st="' + st + '">' + fmtNum(v) + '</button></td>';
    body.innerHTML = pageRows.map((r, n) => {
      const i = start + n;
      return `<tr${r.id === AppState.petaHighlight ? ' class="row-new"' : ''}>
        <td>${escapeHtml(r.PerangkatDaerah)}</td>
        <td>${escapeHtml(r.UnitKerja)}</td>
        <td>${escapeHtml(r.JenisUnitKerja)}</td>
        <td>${escapeHtml(r.NamaJabatan)}${r.KunciKembar ? ' <span class="status-pill status-surplus" title="Baris kembar: jumlah ASN dihitung di baris pertama">kembar</span>' : ''}</td>
        <td>${escapeHtml(r.Eselon)}</td><td>${escapeHtml(r.JenisJabatan)}</td><td>${escapeHtml(r.KlasifikasiJabatan)}</td>
        <td>${escapeHtml(r.RumpunJabatan)}</td><td>${escapeHtml(r.KelasJabatan)}</td>
        <td class="col-num">${fmtNum(r.Formasi)}</td>
        ${cnt(i, 'CPNS', r.JumlahCPNS)}${cnt(i, 'PNS', r.JumlahPNS)}${cnt(i, 'PPPK', r.JumlahPPPK)}${cnt(i, 'PARUH', r.JumlahPPPKPW)}
        <td class="col-num col-calc">${fmtNum(r.TotalASN)}</td>
        <td class="col-calc">${selisihPill(r.SelisihASN)}</td>
        <td>${adm ? `<button class="icon-btn icon-btn-sm" title="Edit" aria-label="Edit Peta Jabatan" data-act="peta-edit" data-i="${i}"><span class="material-symbols-outlined">edit</span></button>` : ''}<button class="icon-btn icon-btn-sm" title="Hapus" aria-label="Hapus baris Peta Jabatan" data-act="peta-del" data-i="${i}"><span class="material-symbols-outlined" style="color:var(--error);">delete</span></button></td>
      </tr>`;
    }).join('');
  }
  const totalPages = Math.max(1, Math.ceil(AppState.petaView.length / AppState.petaPageSize));
  $('petaPageInfo').textContent = 'Halaman ' + AppState.petaPage + ' dari ' + totalPages + ' (' + fmtNum(AppState.petaView.length) + ' baris)';
}
function changePetaPage(delta) {
  const tp = Math.max(1, Math.ceil(AppState.petaView.length / AppState.petaPageSize));
  AppState.petaPage = Math.min(tp, Math.max(1, AppState.petaPage + delta));
  renderPetaTable();
}
const STATUS_LABEL = { CPNS: 'CPNS', PNS: 'PNS', PPPK: 'PPPK', PARUH: 'PPPK PW' };
ACTIONS['peta-asn'] = (d) => {
  const r = AppState.petaView[+d.i]; if (!r) return;
  openAsnModal(STATUS_LABEL[d.st] + ' — ' + r.NamaJabatan, r.PerangkatDaerah, r.UnitKerja, r.NamaJabatan, d.st);
};
ACTIONS['peta-edit'] = (d) => { const r = AppState.petaView[+d.i]; if (r) openDrawerEditPeta(r); };
ACTIONS['peta-del'] = (d) => { const r = AppState.petaView[+d.i]; if (r) confirmDeletePeta(r); };

/** Hapus baris Peta Jabatan (semua peran; Operator hanya pada Perangkat Daerah miliknya — ditegakkan di server). */
function confirmDeletePeta(row) {
  const asn = row.TotalASN || 0;
  $('modalConfirmText').textContent = 'Hapus baris "' + row.NamaJabatan + '" pada Unit Kerja "' + row.UnitKerja + '" (' + row.PerangkatDaerah + ')?' +
    (asn > 0 ? ' Baris ini memiliki ' + fmtNum(asn) + ' ASN. Data ASN tidak ikut terhapus, tetapi akan menjadi "belum cocok" dengan Peta Jabatan.' : '') +
    ' Tindakan ini tidak dapat dibatalkan.';
  $('modalConfirmBtn').onclick = () => { closeModal('modalConfirm'); deletePetaRow(row.id); };
  openModal('modalConfirm');
}
async function deletePetaRow(id) {
  const list = Store.boot.peta, idx = list.findIndex((r) => r.id === id);
  if (idx < 0) return;
  const removed = list[idx];
  list.splice(idx, 1); persistBoot(); refreshPetaView(); setSync('syncing');      // tampil langsung; server menyusul
  try {
    await api('deletePeta', { id: id });
    showToast('Baris Peta Jabatan dihapus.', 'success');
  } catch (e) {
    if (e.code !== 'AUTH') {
      const sudahTiada = /tidak ditemukan/.test(e.message);                          // dihapus pengguna lain: biarkan hilang
      if (!sudahTiada && !Store.boot.peta.some((r) => r.id === id)) { Store.boot.peta.splice(Math.min(idx, Store.boot.peta.length), 0, removed); persistBoot(); refreshPetaView(); }
      showToast(e.message, 'error');
    }
  }
  refreshBoot({ force: true });                                                       // hitungan ASN, selisih, dan diagnosa dihitung ulang
}

function openDrawerEditPeta(record) {
  $('drawerEditPetaBody').innerHTML = `
    <input type="hidden" id="editPetaId" value="${escapeHtml(record.id)}">
    <label class="field-label">Perangkat Daerah Teratas</label>
    <select class="field-input" id="editPetaPD" onchange="$('editPetaUK').innerHTML = selectOptions(unitKerjaForPD(this.value),'NamaUnitKerja','NamaUnitKerja','','Unit Kerja')">${selectOptions(R().perangkatDaerah, 'Nama', 'Nama', record.PerangkatDaerah, false)}</select>
    <label class="field-label">Unit Kerja</label>
    <select class="field-input" id="editPetaUK">${selectOptions(unitKerjaForPD(record.PerangkatDaerah), 'NamaUnitKerja', 'NamaUnitKerja', record.UnitKerja, false)}</select>
    <label class="field-label">Jenis Unit Kerja</label>
    <select class="field-input" id="editPetaJUK">${selectOptions(R().jenisUnitKerja, 'Nama', 'Nama', record.JenisUnitKerja, false)}</select>
    <label class="field-label">Nama Jabatan</label>
    <input class="field-input" id="editPetaNama" value="${escapeHtml(record.NamaJabatan)}">
    <label class="field-label">Eselon</label>
    <input class="field-input" id="editPetaEselon" value="${escapeHtml(record.Eselon)}">
    <label class="field-label">Jenis Jabatan</label>
    <select class="field-input" id="editPetaJenis">${selectOptions(R().jenisJabatan, 'Nama', 'Nama', record.JenisJabatan, false)}</select>
    <label class="field-label">Klasifikasi Jabatan</label>
    <select class="field-input" id="editPetaKlas">${selectOptions(R().klasifikasi, 'Nama', 'Nama', record.KlasifikasiJabatan, false)}</select>
    <label class="field-label">Rumpun Jabatan</label>
    <select class="field-input" id="editPetaRumpun">${selectOptions(R().rumpun, 'Nama', 'Nama', record.RumpunJabatan, false)}</select>
    <label class="field-label">Kelas Jabatan</label>
    <input class="field-input" id="editPetaKelas" value="${escapeHtml(record.KelasJabatan)}">
    <label class="field-label">Formasi</label>
    <input type="number" min="0" class="field-input" id="editPetaFormasi" value="${escapeHtml(record.Formasi)}">`;
  openModal('drawerEditPeta');
}

async function savePetaFromDrawer() {
  const record = {
    id: $('editPetaId').value, PerangkatDaerah: $('editPetaPD').value, UnitKerja: $('editPetaUK').value,
    JenisUnitKerja: $('editPetaJUK').value, NamaJabatan: $('editPetaNama').value.trim(), Eselon: $('editPetaEselon').value,
    JenisJabatan: $('editPetaJenis').value, KlasifikasiJabatan: $('editPetaKlas').value, RumpunJabatan: $('editPetaRumpun').value,
    KelasJabatan: $('editPetaKelas').value, Formasi: Number($('editPetaFormasi').value) || 0
  };
  if (!record.NamaJabatan) { showToast('Nama Jabatan wajib diisi.', 'error'); return; }
  // Optimistic UI: tutup & perbarui tampilan lebih dulu; sinkron ke server di belakang
  closeModal('drawerEditPeta');
  const src = Store.boot.peta.find((r) => r.id === record.id);
  const backup = src ? Object.assign({}, src) : null;
  if (src) { Object.assign(src, record); refreshPetaView(); }
  setSync('syncing');
  try {
    await api('savePeta', { record: record });
    showToast('Perubahan Peta Jabatan tersimpan.', 'success');
  } catch (e) {
    if (src && backup) { Object.assign(src, backup); refreshPetaView(); }   // batalkan bila server menolak
    if (e.code !== 'AUTH') showToast(e.message, 'error');
  }
  refreshBoot({ force: true });                                            // hitungan ASN/diagnosa dihitung ulang di server
}


// ---------------------------------------------------------------------------
// Tambah baris Peta Jabatan (semua peran). Setiap kolom memilih dari Master Data; server memvalidasi ulang.
// ---------------------------------------------------------------------------
function masterRow(list, field, val) {
  const q = normKey(val); if (!q) return null;
  for (let i = 0; i < list.length; i++) if (normKey(list[i][field]) === q) return list[i];
  return null;
}
/** Perangkat Daerah yang boleh dipilih: Admin semua; Operator hanya miliknya (sesuai hak akses). */
function addPetaAllowedPD() {
  const names = R().perangkatDaerah.map((x) => x.Nama);
  if (isAdmin()) return names;
  const izin = ((AppState.me && AppState.me.allowedPD) || []).map(normKey);
  return names.filter((n) => izin.indexOf(normKey(n)) !== -1);
}
/** Posisi sisip baris baru (sama dengan aturan server): di bawah baris Unit Kerja yang sama → bila belum ada, di bawah blok Perangkat Daerah → bila belum ada, di akhir. */
function petaInsertPlan(pd, uk) {
  const peta = (Store.boot && Store.boot.peta) || [];
  const npd = normKey(pd), nuk = normKey(uk);
  let lastUnit = -1, lastPd = -1, n = 0;
  peta.forEach((r, i) => {
    if (normKey(r.PerangkatDaerah) !== npd) return;
    lastPd = i;
    if (normKey(r.UnitKerja) !== nuk) return;
    lastUnit = i; n++;
  });
  if (lastUnit > -1) return { mode: 'unit', idx: lastUnit + 1, n: n };
  if (lastPd > -1) return { mode: 'pd', idx: lastPd + 1, n: 0 };
  return { mode: 'akhir', idx: peta.length, n: 0 };
}

function openAddPeta() {
  if (!Store.boot) return;
  const pds = addPetaAllowedPD();
  if (!pds.length) { showToast('Anda belum memiliki akses ke Perangkat Daerah mana pun. Hubungi Admin.', 'error'); return; }
  const eselon = ['-', 'I', 'II', 'III', 'IV', 'V'];
  R().jabatan.forEach((j) => { const e = String(j.Eselon || '').trim(); if (e && eselon.indexOf(e) === -1) eselon.push(e); });
  const kelas = {}; ((Store.boot.peta) || []).forEach((r) => { if (r.KelasJabatan) kelas[r.KelasJabatan] = 1; });
  $('drawerAddPetaBody').innerHTML = `
    <div id="addPetaError" class="login-error hidden" style="margin-bottom:12px;"></div>
    <p style="margin:0 0 12px;font-size:12.5px;color:var(--on-surface-variant);">Setiap isian dipilih dari <b>Master Data</b>. Ketik untuk mencari, lalu pilih dari daftar.</p>
    <label class="field-label" for="addPetaPD">Perangkat Daerah Teratas *</label>
    <input class="field-input" id="addPetaPD" list="dlAddPD" autocomplete="off" placeholder="Pilih Perangkat Daerah" oninput="onAddPetaPD()">
    <datalist id="dlAddPD">${dlOptions(pds)}</datalist>
    <label class="field-label" for="addPetaUK">Unit Kerja *</label>
    <input class="field-input" id="addPetaUK" list="dlAddUK" autocomplete="off" placeholder="Pilih Unit Kerja" oninput="onAddPetaUK()">
    <datalist id="dlAddUK"></datalist>
    <div id="addPetaPos" class="info-banner" style="margin:10px 0 0;"><span class="material-symbols-outlined">low_priority</span><span id="addPetaPosText"></span></div>
    <label class="field-label" for="addPetaJUK">Jenis Unit Kerja *</label>
    <select class="field-input" id="addPetaJUK">${selectOptions(R().jenisUnitKerja, 'Nama', 'Nama', '', '— pilih —')}</select>
    <label class="field-label" for="addPetaNama">Nama Jabatan *</label>
    <input class="field-input" id="addPetaNama" list="dlAddNama" autocomplete="off" placeholder="Pilih dari Master Jabatan" oninput="onAddPetaNama()">
    <datalist id="dlAddNama">${dlOptions(R().jabatan.map((x) => x.NamaJabatan))}</datalist>
    <p id="addPetaHint" style="margin:6px 0 0;font-size:12px;color:var(--on-surface-variant);">Eselon, Jenis Jabatan, Klasifikasi, dan Rumpun terisi otomatis dari Master Jabatan.</p>
    <label class="field-label" for="addPetaEselon">Eselon</label>
    <select class="field-input" id="addPetaEselon">${selectOptions(eselon.map((v) => ({ v: v })), 'v', 'v', '', '— tidak diisi —')}</select>
    <label class="field-label" for="addPetaJenis">Jenis Jabatan *</label>
    <select class="field-input" id="addPetaJenis">${selectOptions(R().jenisJabatan, 'Nama', 'Nama', '', '— pilih —')}</select>
    <label class="field-label" for="addPetaKlas">Klasifikasi Jabatan</label>
    <select class="field-input" id="addPetaKlas">${selectOptions(R().klasifikasi, 'Nama', 'Nama', '', '— tidak diisi —')}</select>
    <label class="field-label" for="addPetaRumpun">Rumpun Jabatan</label>
    <select class="field-input" id="addPetaRumpun">${selectOptions(R().rumpun, 'Nama', 'Nama', '', '— tidak diisi —')}</select>
    <label class="field-label" for="addPetaKelas">Kelas Jabatan</label>
    <input class="field-input" id="addPetaKelas" list="dlAddKelas" autocomplete="off" maxlength="100" placeholder="Mis. Kelas 9">
    <datalist id="dlAddKelas">${dlOptions(Object.keys(kelas))}</datalist>
    <label class="field-label" for="addPetaFormasi">Formasi *</label>
    <input type="number" min="0" step="1" class="field-input" id="addPetaFormasi" value="1">`;
  if (pds.length === 1) $('addPetaPD').value = pds[0];
  refreshAddPetaUK(); updateAddPetaPos();
  $('addPetaSaveBtn').disabled = false;
  openModal('drawerAddPeta');
}

function addPetaUkList() {
  const pd = masterRow(R().perangkatDaerah, 'Nama', $('addPetaPD').value);
  return pd ? R().unitKerja.filter((u) => normKey(u.PerangkatDaerah) === normKey(pd.Nama)) : [];
}
function refreshAddPetaUK() { $('dlAddUK').innerHTML = dlOptions(addPetaUkList().map((u) => u.NamaUnitKerja)); }
function onAddPetaPD() {
  refreshAddPetaUK();
  if ($('addPetaUK').value && !masterRow(addPetaUkList(), 'NamaUnitKerja', $('addPetaUK').value)) $('addPetaUK').value = '';  // unit lama bukan milik PD baru
  updateAddPetaPos();
}
function onAddPetaUK() {
  const uk = masterRow(addPetaUkList(), 'NamaUnitKerja', $('addPetaUK').value);
  if (uk && uk.JenisUnitKerja) { const j = masterRow(R().jenisUnitKerja, 'Nama', uk.JenisUnitKerja); if (j) $('addPetaJUK').value = j.Nama; }
  updateAddPetaPos();
}
function onAddPetaNama() {
  const jab = masterRow(R().jabatan, 'NamaJabatan', $('addPetaNama').value), hint = $('addPetaHint');
  if (!jab) { hint.textContent = 'Pilih nama jabatan dari daftar Master Jabatan.'; return; }
  const set = (id, val, list) => { const m = val ? masterRow(list, 'Nama', val) : null; $(id).value = m ? m.Nama : ''; };
  set('addPetaJenis', normJenis(jab.JenisJabatan), R().jenisJabatan);
  set('addPetaKlas', jab.KlasifikasiJabatan, R().klasifikasi);
  set('addPetaRumpun', jab.RumpunJabatan, R().rumpun);
  const es = String(jab.Eselon || '').trim(); const opt = [...$('addPetaEselon').options].find((o) => o.value === es); $('addPetaEselon').value = opt ? es : '';
  const sama = ((Store.boot && Store.boot.peta) || []).find((r) => normKey(r.NamaJabatan) === normKey(jab.NamaJabatan) && r.KelasJabatan);
  if (sama && !$('addPetaKelas').value) $('addPetaKelas').value = sama.KelasJabatan;
  hint.textContent = 'Terisi otomatis dari Master Jabatan; boleh diubah dengan pilihan Master Data.';
}
function updateAddPetaPos() {
  const pd = masterRow(R().perangkatDaerah, 'Nama', $('addPetaPD').value), uk = masterRow(addPetaUkList(), 'NamaUnitKerja', $('addPetaUK').value);
  const el = $('addPetaPosText');
  if (!pd || !uk) { el.textContent = 'Pilih Perangkat Daerah dan Unit Kerja untuk melihat posisi baris baru.'; return; }
  const p = petaInsertPlan(pd.Nama, uk.NamaUnitKerja);
  el.textContent = p.mode === 'unit' ? 'Baris baru ditempatkan otomatis di bawah ' + p.n + ' baris Unit Kerja ini (urutan ke-' + (p.n + 1) + ').'
    : p.mode === 'pd' ? 'Unit Kerja ini belum punya baris. Baris baru ditempatkan di akhir blok Perangkat Daerah "' + pd.Nama + '".'
    : 'Perangkat Daerah ini belum punya baris. Baris baru ditempatkan di akhir tabel.';
}

async function savePetaNew() {
  const err = $('addPetaError'), btn = $('addPetaSaveBtn');
  const fail = (m) => { err.textContent = m; err.classList.remove('hidden'); err.scrollIntoView && err.scrollIntoView({ block: 'nearest' }); };
  err.classList.add('hidden');
  const pd = masterRow(R().perangkatDaerah, 'Nama', $('addPetaPD').value);
  if (!pd) return fail('Pilih Perangkat Daerah dari daftar Master Data.');
  if (addPetaAllowedPD().map(normKey).indexOf(normKey(pd.Nama)) === -1) return fail('Anda tidak berwenang menambah baris pada Perangkat Daerah ini.');
  const uk = masterRow(addPetaUkList(), 'NamaUnitKerja', $('addPetaUK').value);
  if (!uk) return fail('Pilih Unit Kerja dari daftar Master Data pada Perangkat Daerah tersebut.');
  if (!$('addPetaJUK').value) return fail('Jenis Unit Kerja wajib dipilih.');
  const jab = masterRow(R().jabatan, 'NamaJabatan', $('addPetaNama').value);
  if (!jab) return fail('Pilih Nama Jabatan dari daftar Master Jabatan.');
  if (!$('addPetaJenis').value) return fail('Jenis Jabatan wajib dipilih.');
  const formasiTxt = String($('addPetaFormasi').value).trim(), formasi = Number(formasiTxt);
  if (formasiTxt === '' || !isFinite(formasi) || formasi < 0 || Math.floor(formasi) !== formasi) return fail('Formasi harus bilangan bulat 0 atau lebih.');
  const dupe = ((Store.boot && Store.boot.peta) || []).some((r) => normKey(r.PerangkatDaerah) === normKey(pd.Nama) && normKey(r.UnitKerja) === normKey(uk.NamaUnitKerja) && normKey(r.NamaJabatan) === normKey(jab.NamaJabatan));
  if (dupe) return fail('Baris dengan Perangkat Daerah, Unit Kerja, dan Jabatan yang sama sudah ada. Ubah Formasi pada baris tersebut.');

  btn.disabled = true;
  try {
    const d = await api('addPeta', { record: {
      PerangkatDaerah: pd.Nama, UnitKerja: uk.NamaUnitKerja, JenisUnitKerja: $('addPetaJUK').value, NamaJabatan: jab.NamaJabatan,
      Eselon: $('addPetaEselon').value, JenisJabatan: $('addPetaJenis').value, KlasifikasiJabatan: $('addPetaKlas').value,
      RumpunJabatan: $('addPetaRumpun').value, KelasJabatan: $('addPetaKelas').value.trim(), Formasi: formasi } });
    // Tampilkan segera di posisi yang sama dengan server; hitungan ASN menyusul dari penyegaran di latar belakang
    const row = Object.assign({}, d.record, { JumlahCPNS: 0, JumlahPNS: 0, JumlahPPPK: 0, JumlahPPPKPW: 0, TotalASN: 0, SelisihASN: -d.record.Formasi, KunciKembar: false });
    const plan = petaInsertPlan(row.PerangkatDaerah, row.UnitKerja);
    Store.boot.peta.splice(plan.idx, 0, row); persistBoot();
    AppState.petaHighlight = row.id;
    closeModal('drawerAddPeta');
    refreshPetaView();
    const at = AppState.petaView.findIndex((r) => r.id === row.id);
    if (at > -1) { AppState.petaPage = Math.floor(at / AppState.petaPageSize) + 1; renderPetaTable(); showToast('Baris ditambahkan di Unit Kerja "' + row.UnitKerja + '" (urutan ke-' + d.urutan + ').', 'success'); }
    else showToast('Baris ditambahkan, tetapi tidak tampil karena filter aktif. Klik Reset untuk melihatnya.', 'success');
    setTimeout(() => { if (AppState.petaHighlight === row.id) { AppState.petaHighlight = null; const el = document.querySelector('tr.row-new'); if (el) el.classList.remove('row-new'); } }, 4000);
    refreshBoot({ force: true });
  } catch (e) {
    if (e.code !== 'AUTH') fail(e.message || 'Gagal menambahkan baris.');
  } finally { btn.disabled = false; }
}

function petaExportRows() {
  return AppState.petaView.map((r) => [r.PerangkatDaerah, r.UnitKerja, r.JenisUnitKerja, r.NamaJabatan, r.Eselon, r.JenisJabatan,
    r.KlasifikasiJabatan, r.RumpunJabatan, r.KelasJabatan, Number(r.Formasi) || 0, r.JumlahCPNS, r.JumlahPNS, r.JumlahPPPK, r.JumlahPPPKPW, r.TotalASN, r.SelisihASN]);
}
async function exportPeta() {
  try {
    const name = await Xlsx.download('Peta_Jabatan', ['Perangkat Daerah', 'Unit Kerja', 'Jenis Unit Kerja', 'Nama Jabatan', 'Eselon', 'Jenis Jabatan',
      'Klasifikasi', 'Rumpun', 'Kelas', 'Formasi', 'CPNS', 'PNS', 'PPPK', 'PPPK PW', 'Total ASN', 'Selisih'], petaExportRows());
    showToast('Berkas "' + name + '" berhasil diunduh.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

// ===========================================================================
// 8. DATA ASN — tabel dimuat sekali per versi, lalu cari/filter/halaman di browser
// ===========================================================================
function renderDataAsn() {
  $('contentRoot').innerHTML = dataAsnShell();
  restoreAsnInputs();
  showAsn();
}

function dataAsnShell() {
  const adm = isAdmin();
  return `
    <div class="page-header">
      <h2>Data ASN</h2>
      <div class="page-header-actions">
        <button class="btn-secondary" onclick="downloadAsnTemplate()"><span class="material-symbols-outlined">description</span> Contoh Template Excel</button>
        ${adm ? `<button class="btn-secondary" onclick="openUploadModal('data-asn')"><span class="material-symbols-outlined">upload_file</span> Unggah Data ASN</button>` : ''}
        <button class="btn-primary" onclick="exportAsn()"><span class="material-symbols-outlined">download</span> Unduh Data</button>
      </div>
    </div>
    <div class="info-banner">
      <span class="material-symbols-outlined">info</span>
      <span>Gunakan tombol <b>"Contoh Template Excel"</b> untuk mengunduh format kolom beserta contoh baris data sesuai kelompok yang sedang aktif (<b id="asnActiveKelompokLabel">${escapeHtml(ASN_KELOMPOK_LABEL[AppState.asnKelompokAktif])}</b>) sebelum mengunggah data ASN Anda sendiri.</span>
    </div>

    <div class="tab-nav">
      ${Object.keys(ASN_KELOMPOK_LABEL).map((k) => `<div class="tab-item ${AppState.asnKelompokAktif === k ? 'active' : ''}" role="button" tabindex="0" onclick="switchAsnKelompok('${k}')">${ASN_KELOMPOK_LABEL[k]}</div>`).join('')}
    </div>

    <div class="filter-shelf">
      <div class="filter-row">
        <input type="text" class="field-input" id="fAsnSearch" placeholder="Cari NIP atau Nama..." oninput="applyAsnFiltersDebounced()">
        <input type="text" class="field-input" id="fAsnJabatan" list="dlAsnJabatan" placeholder="Filter Nama Jabatan..." aria-label="Filter Nama Jabatan" autocomplete="off" oninput="applyAsnFiltersDebounced()">
        <datalist id="dlAsnJabatan"></datalist>
        <div class="pill-toggle" id="pillPensiunTahun" role="button" tabindex="0" onclick="togglePensiunPill('tahunIni')">Pensiun Tahun Ini</div>
        <div class="pill-toggle" id="pillPensiun12" role="button" tabindex="0" onclick="togglePensiunPill('bulan12')">Pensiun 12 Bulan</div>
        <div class="pill-toggle" id="pillEselonII" role="button" tabindex="0" onclick="toggleEselonPill('II')">Eselon II</div>
        <div class="pill-toggle" id="pillEselonIII" role="button" tabindex="0" onclick="toggleEselonPill('III')">Eselon III</div>
      </div>
      <details style="margin-top:10px;" id="asnAdvanced">
        <summary style="cursor:pointer;font-size:12.5px;font-weight:700;color:var(--primary);">Parameter Lengkap</summary>
        <div class="filter-grid">
          <select class="field-input" id="fAsnPD" onchange="onAsnPDChange()">${selectOptions(R().perangkatDaerah, 'Nama', 'Nama', '', 'Perangkat Daerah')}</select>
          <select class="field-input" id="fAsnUK" onchange="applyAsnFilters()">${selectOptions([], '', '', '', 'Unit Kerja')}</select>
          <select class="field-input" id="fAsnJenis" onchange="applyAsnFilters()">${selectOptions(R().jenisJabatan, 'Nama', 'Nama', '', 'Jenis Jabatan')}</select>
          <select class="field-input" id="fAsnEselon" onchange="onAsnEselonSelect()">${selectOptions(['I', 'II', 'III', 'IV', 'V'].map((x) => ({ v: x })), 'v', 'v', '', 'Eselon')}</select>
          <input type="number" class="field-input" id="fAsnTahunPensiun" placeholder="Tahun Proyeksi Pensiun" oninput="applyAsnFiltersDebounced()">
          <input type="month" class="field-input" id="fAsnBulanPensiun" aria-label="Bulan TMT Pensiun" onchange="applyAsnFilters()">
          <select class="field-input" id="fAsnRumpun" onchange="applyAsnFilters()">${selectOptions(R().rumpun, 'Nama', 'Nama', '', 'Rumpun Jabatan')}</select>
        </div>
        <div style="margin-top:10px;display:flex;gap:8px;"><button class="btn-secondary btn-sm" onclick="resetAsnFilters()">Reset Semua Filter</button></div>
      </details>
    </div>

    <div class="table-scroll" style="max-height:58vh;">
      <table class="data-table" id="asnTable">
        <thead><tr>
          <th>NIP</th><th>Nama</th><th>Status</th><th>JK</th><th>Kedudukan</th><th>Tgl Lahir</th>
          <th>Pangkat</th><th>Gol</th><th>Pendidikan</th><th>Jenis Jabatan</th><th>Jabatan</th>
          <th>TMT Jabatan</th><th>Kelas</th><th>Unit Kerja</th><th>Perangkat Daerah</th>
          <th class="col-calc">Klasifikasi</th><th class="col-calc">Usia Pensiun</th>
          <th class="col-calc">TMT Pensiun</th><th class="col-calc">Thn Terakhir</th><th class="col-calc">Rumpun</th><th class="col-calc">Eselon</th>
        </tr></thead>
        <tbody id="asnBody"></tbody>
      </table>
    </div>
    <div class="calc-banner">Σ Kolom 16-21: Dihitung Otomatis berdasarkan Master Data Jabatan</div>
    <div class="pagination-bar">
      <span style="font-size:12.5px;color:var(--on-surface-variant);" id="asnPageInfo"></span>
      <div class="pagination-controls">
        <button class="icon-btn icon-btn-sm" aria-label="Halaman sebelumnya" onclick="changeAsnPage(-1)"><span class="material-symbols-outlined">chevron_left</span></button>
        <button class="icon-btn icon-btn-sm" aria-label="Halaman berikutnya" onclick="changeAsnPage(1)"><span class="material-symbols-outlined">chevron_right</span></button>
      </div>
    </div>`;
}

function restoreAsnInputs() {
  const f = AppState.asnF;
  $('fAsnSearch').value = f.q;
  $('fAsnJabatan').value = f.jabatan || '';
  $('fAsnPD').value = f.pd;
  $('fAsnUK').innerHTML = selectOptions(unitKerjaForPD(f.pd), 'NamaUnitKerja', 'NamaUnitKerja', f.uk, 'Unit Kerja');
  $('fAsnJenis').value = f.jenis; $('fAsnEselon').value = f.eselon; $('fAsnTahunPensiun').value = f.tahun;
  $('fAsnBulanPensiun').value = f.bulan; $('fAsnRumpun').value = f.rumpun;
  $('pillPensiunTahun').classList.toggle('active', f.pTahunIni);
  $('pillPensiun12').classList.toggle('active', f.p12);
  $('pillEselonII').classList.toggle('active', f.eselon === 'II');
  $('pillEselonIII').classList.toggle('active', f.eselon === 'III');
  if (f.pd || f.uk || f.jenis || f.tahun || f.bulan || f.rumpun || (f.eselon && f.eselon !== 'II' && f.eselon !== 'III')) $('asnAdvanced').open = true;
}
function onAsnPDChange() {
  $('fAsnUK').innerHTML = selectOptions(unitKerjaForPD($('fAsnPD').value), 'NamaUnitKerja', 'NamaUnitKerja', '', 'Unit Kerja');
  applyAsnFilters();
}
function onAsnEselonSelect() {
  const v = $('fAsnEselon').value;
  $('pillEselonII').classList.toggle('active', v === 'II'); $('pillEselonIII').classList.toggle('active', v === 'III');
  applyAsnFilters();
}
function switchAsnKelompok(k) {
  AppState.asnKelompokAktif = k; AppState.asnPage = 1;
  const keys = Object.keys(ASN_KELOMPOK_LABEL);
  document.querySelectorAll('.tab-nav .tab-item').forEach((el, i) => el.classList.toggle('active', keys[i] === k));
  const lbl = $('asnActiveKelompokLabel'); if (lbl) lbl.textContent = ASN_KELOMPOK_LABEL[k];
  showAsn();
}
function togglePensiunPill(mode) {
  const f = AppState.asnF;
  if (mode === 'tahunIni') { f.pTahunIni = !f.pTahunIni; $('pillPensiunTahun').classList.toggle('active', f.pTahunIni); }
  else { f.p12 = !f.p12; $('pillPensiun12').classList.toggle('active', f.p12); }
  applyAsnFilters();
}
function toggleEselonPill(e) {
  const cur = $('fAsnEselon').value;
  $('fAsnEselon').value = cur === e ? '' : e;
  onAsnEselonSelect();
}
function readAsnInputs() {
  const f = AppState.asnF;
  f.q = $('fAsnSearch').value; f.jabatan = $('fAsnJabatan').value; f.pd = $('fAsnPD').value; f.uk = $('fAsnUK').value; f.jenis = $('fAsnJenis').value;
  f.eselon = $('fAsnEselon').value; f.tahun = $('fAsnTahunPensiun').value; f.bulan = $('fAsnBulanPensiun').value; f.rumpun = $('fAsnRumpun').value;
}
function applyAsnFilters() {
  readAsnInputs();
  AppState.asnPage = 1;
  recomputeAsnView();
}
const applyAsnFiltersDebounced = debounce(applyAsnFilters, 140);
function resetAsnFilters() {
  AppState.asnF = { q: '', jabatan: '', pd: '', uk: '', jenis: '', eselon: '', tahun: '', bulan: '', rumpun: '', pTahunIni: false, p12: false };
  restoreAsnInputs(); AppState.asnPage = 1; recomputeAsnView();
}

async function showAsn() {
  const kel = AppState.asnKelompokAktif, body = $('asnBody');
  if (!body) return;
  if (!Store.asn[kel]) body.innerHTML = '<tr><td colspan="21" class="table-empty">Memuat data ASN…</td></tr>';
  try {
    const data = await loadAsn(kel);
    if (AppState.asnKelompokAktif !== kel || AppState.currentPage !== 'data-asn') return;
    AppState.asnData = data;
    fillAsnJabatanList(data);
    recomputeAsnView();
  } catch (e) {
    if (e.code !== 'AUTH' && $('asnBody')) $('asnBody').innerHTML = '<tr><td colspan="21" class="table-empty">' + escapeHtml(e.message) + '</td></tr>';
  }
}

function fillAsnJabatanList(data) {
  const dl = $('dlAsnJabatan'); if (!dl) return;
  if (!data.jabList) {
    const seen = {}; const col = data.idx.Jabatan;
    data.rows.forEach((r) => { const v = String(r[col] || '').trim(); if (v) seen[v] = 1; });
    data.jabList = Object.keys(seen).sort((x, y) => x.localeCompare(y, 'id'));
  }
  dl.innerHTML = data.jabList.map((n) => '<option value="' + escapeHtml(n) + '"></option>').join('');
}

function recomputeAsnView() {
  const d = AppState.asnData; if (!d || !$('asnBody')) return;
  const f = AppState.asnF, I = d.idx;
  const q = f.q.trim().toLowerCase();
  const jabN = normKey(f.jabatan);
  const now = new Date(), in12 = new Date(now); in12.setMonth(in12.getMonth() + 12);
  const yr = String(now.getFullYear());
  const ym = f.bulan ? (f.bulan.slice(5, 7) + '-' + f.bulan.slice(0, 4)) : '';   // 'yyyy-mm' → 'mm-yyyy'
  const out = [];
  for (let i = 0; i < d.rows.length; i++) {
    const r = d.rows[i];
    if (q && d.hay[i].indexOf(q) === -1) continue;
    if (jabN && normKey(r[I.Jabatan]).indexOf(jabN) === -1) continue;
    if (f.pd && r[I.PerangkatDaerah] !== f.pd) continue;
    if (f.uk && r[I.UnitKerja] !== f.uk) continue;
    if (f.jenis && r[I.JenisJabatan] !== f.jenis) continue;
    if (f.eselon && String(r[I.Eselon]) !== f.eselon) continue;
    if (f.rumpun && r[I.RumpunJabatan] !== f.rumpun) continue;
    if (f.tahun && String(r[I.TahunTerakhirBekerja]) !== String(f.tahun)) continue;
    if (f.pTahunIni && String(r[I.TahunTerakhirBekerja]) !== yr) continue;
    if (ym && String(r[I.TMTPensiun]).slice(3) !== ym) continue;
    if (f.p12) { const t = parseDdMmYyyyClient(r[I.TMTPensiun]); if (!t || t < now || t > in12) continue; }
    out.push(r);
  }
  AppState.asnView = out;
  renderAsnTable();
}

function renderAsnTable() {
  const d = AppState.asnData, I = d.idx;
  const tp = Math.max(1, Math.ceil(AppState.asnView.length / AppState.asnPageSize));
  if (AppState.asnPage > tp) AppState.asnPage = tp;
  const start = (AppState.asnPage - 1) * AppState.asnPageSize;
  const pageRows = AppState.asnView.slice(start, start + AppState.asnPageSize);
  const body = $('asnBody');
  if (!pageRows.length) body.innerHTML = '<tr><td colspan="21" class="table-empty">Tidak ada data ASN pada kelompok ini.</td></tr>';
  else {
    const now = new Date(), in12 = new Date(now); in12.setMonth(in12.getMonth() + 12);
    const e = (r, n) => escapeHtml(r[I[n]]);
    body.innerHTML = pageRows.map((r) => {
      const t = parseDdMmYyyyClient(r[I.TMTPensiun]);
      const soon = t && t >= now && t <= in12;
      return '<tr class="' + (soon ? 'row-amber' : '') + '">' +
        '<td>' + e(r, 'NIP') + '</td><td>' + e(r, 'Nama') + '</td><td>' + e(r, 'StatusPegawai') + '</td><td>' + e(r, 'JenisKelamin') + '</td><td>' + e(r, 'KedudukanPegawai') + '</td>' +
        '<td>' + (r[I.TanggalLahir] ? e(r, 'TanggalLahir') : '-') + '</td><td>' + e(r, 'Pangkat') + '</td><td>' + e(r, 'Golongan') + '</td><td>' + e(r, 'PendidikanTerakhir') + '</td>' +
        '<td>' + e(r, 'JenisJabatan') + '</td><td>' + e(r, 'Jabatan') + '</td><td>' + (r[I.TMTJabatan] ? e(r, 'TMTJabatan') : '-') + '</td><td>' + e(r, 'KelasJabatan') + '</td>' +
        '<td>' + e(r, 'UnitKerja') + '</td><td>' + e(r, 'PerangkatDaerah') + '</td>' +
        '<td class="col-calc">' + e(r, 'KlasifikasiJabatan') + '</td><td class="col-calc">' + e(r, 'UsiaPensiun') + '</td><td class="col-calc">' + e(r, 'TMTPensiun') + '</td>' +
        '<td class="col-calc">' + e(r, 'TahunTerakhirBekerja') + '</td><td class="col-calc">' + e(r, 'RumpunJabatan') + '</td><td class="col-calc">' + e(r, 'Eselon') + '</td></tr>';
    }).join('');
  }
  $('asnPageInfo').textContent = 'Halaman ' + AppState.asnPage + ' dari ' + tp + ' (' + fmtNum(AppState.asnView.length) + ' baris)';
}
function changeAsnPage(delta) {
  const tp = Math.max(1, Math.ceil(AppState.asnView.length / AppState.asnPageSize));
  AppState.asnPage = Math.min(tp, Math.max(1, AppState.asnPage + delta));
  renderAsnTable();
}

async function exportAsn() {
  const d = AppState.asnData; if (!d) { showToast('Data ASN belum dimuat.', 'error'); return; }
  try {
    const name = await Xlsx.download('Data_ASN_' + AppState.asnKelompokAktif, d.cols, AppState.asnView);
    showToast('Berkas "' + name + '" berhasil diunduh.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

// ===========================================================================
// 9. LAPORAN — data per jenis dimuat sekali per versi (memori → IndexedDB → server), render lokal
// ===========================================================================
const LAPORAN_TABS = [
  { key: 'klasifikasi', label: 'Rekap Klasifikasi Jabatan' },
  { key: 'pelaksana', get label() { return 'Ketersediaan Jabatan ' + jenisName('PELAKSANA'); } },
  { key: 'fungsional', get label() { return 'Ketersediaan Jabatan ' + jenisName('FUNGSIONAL'); } },
  { key: 'pensiun', label: 'Proyeksi Pensiun' },
  { key: 'lowong-manajerial', label: 'Proyeksi Lowong Manajerial' },
  { key: 'lowong-non-manajerial', label: 'Proyeksi Lowong Non-Manajerial' }
];
const BULAN_ID = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];

// Registri tabel laporan: id -> { label, cols, rows (semua), view (terfilter), sortKey, sortDir }
const RT = {};
function rtRegister(id, label, cols, rows) { RT[id] = { id: id, label: label, cols: cols, rows: rows, view: rows, sortKey: null, sortDir: 'asc' }; }

function rtSortValue(col, v) {
  if (col.t === 'num') { const n = Number(v); return isNaN(n) ? -Infinity : n; }
  if (col.t === 'date') { const d = parseDdMmYyyyClient(v); return d ? d.getTime() : -Infinity; }
  return String(v === null || v === undefined ? '' : v).toLowerCase();
}
function rtSorted(t) {
  if (!t.sortKey) return t.view;
  const col = t.cols.find(c => c.k === t.sortKey);
  const dir = t.sortDir === 'asc' ? 1 : -1;
  return t.view.slice().sort((a, b) => {
    const x = rtSortValue(col, a[col.k]), y = rtSortValue(col, b[col.k]);
    if (typeof x === 'string') return x.localeCompare(y, 'id', { numeric: true }) * dir;
    return x < y ? -dir : (x > y ? dir : 0);
  });
}
function rtTableHtml(id) {
  const t = RT[id];
  return '<div class="table-scroll" style="max-height:60vh;"><table class="data-table"><thead><tr>' +
    t.cols.map(c => '<th class="' + (c.t === 'num' ? 'col-num' : '') + '" data-k="' + c.k + '" aria-sort="none">' +
      '<button type="button" class="sort-btn" onclick="rtSort(\'' + id + '\',\'' + c.k + '\')" title="Urutkan berdasarkan ' + escapeHtml(c.l) + '">' +
      escapeHtml(c.l) + '<span class="material-symbols-outlined sort-ic">unfold_more</span></button></th>').join('') +
    '</tr></thead><tbody id="rt-body-' + id + '"></tbody></table></div><div class="rt-count" id="rt-count-' + id + '"></div>';
}
function rtRender(id) {
  const t = RT[id]; const body = document.getElementById('rt-body-' + id);
  if (!t || !body) return;
  const rows = rtSorted(t);
  body.innerHTML = rows.length ? rows.map(r => '<tr>' + t.cols.map(c =>
    '<td class="' + (c.t === 'num' ? 'col-num' : '') + '">' + (c.t === 'num' ? fmtNum(r[c.k]) : escapeHtml(r[c.k])) + '</td>').join('') + '</tr>').join('')
    : '<tr><td colspan="' + t.cols.length + '" class="table-empty">Tidak ada data.</td></tr>';
  body.closest('table').querySelectorAll('th').forEach(th => {
    const ic = th.querySelector('.sort-ic'); const on = th.dataset.k === t.sortKey;
    th.setAttribute('aria-sort', on ? (t.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
    ic.textContent = on ? (t.sortDir === 'asc' ? 'arrow_upward' : 'arrow_downward') : 'unfold_more';
    th.classList.toggle('sorted', on);
  });
  const cnt = document.getElementById('rt-count-' + id);
  if (cnt) cnt.textContent = fmtNum(rows.length) + ' baris' + (t.view.length !== t.rows.length ? ' (difilter dari ' + fmtNum(t.rows.length) + ')' : '');
}
function rtSort(id, key) {
  const t = RT[id];
  if (t.sortKey === key) t.sortDir = t.sortDir === 'asc' ? 'desc' : 'asc'; else { t.sortKey = key; t.sortDir = 'asc'; }
  rtRender(id);
}
function panelHead(title, id) {
  return '<div class="panel-head"><h3 class="panel-title">' + title + '</h3>' +
    '<button type="button" class="btn-secondary btn-sm" onclick="rtDownload(\'' + id + '\')"><span class="material-symbols-outlined" style="font-size:16px;">download</span> Unduh Excel</button></div>';
}

function applyLowongFilter() {
  const t = RT['low-akan']; if (!t) return;
  const q = (document.getElementById('fLowSearch').value || '').toLowerCase().trim();
  const thn = document.getElementById('fLowTahun').value;
  const bln = document.getElementById('fLowBulan').value;
  const pd = document.getElementById('fLowPD').value;
  const jn = document.getElementById('fLowJenis').value;
  t.view = t.rows.filter(r => {
    const d = parseDdMmYyyyClient(r.tmtPensiun);
    if (thn && (!d || String(d.getFullYear()) !== thn)) return false;
    if (bln && (!d || String(d.getMonth() + 1) !== bln)) return false;
    if (pd && r.perangkatDaerah !== pd) return false;
    if (jn && r.jenisJabatan !== jn) return false;
    if (q && [r.nip, r.nama, r.jabatan, r.unitKerja, r.perangkatDaerah, r.tmtPensiun].join(' ').toLowerCase().indexOf(q) === -1) return false;
    return true;
  });
  rtRender('low-akan');
}
const applyLowongFilterDebounced = debounce(applyLowongFilter, 250);
function applyTelahFilter() {
  const t = RT['low-telah']; if (!t) return;
  const jn = document.getElementById('fTelahJenis').value;
  t.view = t.rows.filter(r => !jn || r.jenisJabatan === jn);
  rtRender('low-telah');
}
function resetTelahFilter() { document.getElementById('fTelahJenis').value = ''; applyTelahFilter(); }
function resetLowongFilter() {
  ['fLowSearch', 'fLowTahun', 'fLowBulan', 'fLowPD', 'fLowJenis'].forEach(id => { document.getElementById(id).value = ''; });
  applyLowongFilter();
}

function akanLowongChart(rekap) {
  const y0 = new Date().getFullYear();
  const years = [0, 1, 2, 3, 4].map(i => y0 + i);
  if (rekap && rekap[y0 + 5]) years.push(y0 + 5);
  const jenis = manajerialNames();
  return groupedBarChart(years.map(String), jenis.map((jn, i) => ({ name: jn, color: SERIES_COLORS[i], values: years.map(y => ((rekap || {})[y] || {})[jn] || 0) })));
}

function barRows(obj, color) {
  const keys = Object.keys(obj || {});
  if (!keys.length) return emptyState('Tidak ada data.');
  const max = Math.max(1, ...keys.map(k => obj[k]));
  return keys.map(k => '<div class="bar-row"><span class="bar-label">' + escapeHtml(k) + '</span><div class="bar-track"><div class="bar-segment" style="width:' + Math.round(obj[k] / max * 100) + '%;background:' + color + ';"></div></div><span style="width:34px;text-align:right;">' + fmtNum(obj[k]) + '</span></div>').join('');
}



async function rtDownload(id) {
  const t = RT[id]; if (!t) return;
  try {
    const name = await Xlsx.download(t.label, t.cols.map((c) => c.l), rtSorted(t).map((r) => t.cols.map((c) => r[c.k])));
    showToast('Berkas "' + name + '" berhasil diunduh.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

function renderLaporan() {
  $('contentRoot').innerHTML = '<div class="page-header"><h2>Laporan</h2>' +
    '<div class="page-header-actions"><button class="btn-secondary" onclick="window.print()"><span class="material-symbols-outlined">print</span> Cetak Laporan</button></div></div>' +
    '<div class="tab-nav" id="laporanTabs">' + LAPORAN_TABS.map((t) => '<div class="tab-item ' + (AppState.laporanTabAktif === t.key ? 'active' : '') + '" role="button" tabindex="0" data-act="lap-tab" data-k="' + t.key + '">' + t.label + '</div>').join('') + '</div>' +
    '<div id="laporanBody"></div>';
  loadLaporanContent();
}
ACTIONS['lap-tab'] = (d) => {
  AppState.laporanTabAktif = d.k;
  document.querySelectorAll('#laporanTabs .tab-item').forEach((el) => el.classList.toggle('active', el.dataset.k === d.k));
  loadLaporanContent();
};

async function loadLaporanContent() {
  const box = document.getElementById('laporanBody');
  if (!box) return;
  const tab = AppState.laporanTabAktif;
  let data = Store.lap[tab];
  if (!data) {
    box.innerHTML = skeletonPage();
    try { data = await loadLaporanData(tab); }
    catch (e) { if (e.code !== 'AUTH' && document.getElementById('laporanBody')) document.getElementById('laporanBody').innerHTML = emptyState(e.message || 'Gagal memuat laporan.'); return; }
    if (tab !== AppState.laporanTabAktif || !document.getElementById('laporanBody')) return;   // pengguna sudah pindah tab
  }
  // Muat laporan lain di latar belakang agar perpindahan tab berikutnya instan
  prefetchLaporan().catch(() => { });
  const tabLabel = (LAPORAN_TABS.find(t => t.key === tab) || {}).label || tab;
  const ids = [];

  if (tab === 'klasifikasi') {
    rtRegister('klas', 'Rekap_Klasifikasi_Jabatan', [{ k: 'unitKerja', l: 'Unit Kerja' }, { k: 'klasifikasi', l: 'Klasifikasi' }, { k: 'jumlah', l: 'Jumlah', t: 'num' }], data);
    box.innerHTML = '<div class="panel">' + panelHead('Rekapitulasi Klasifikasi Jabatan per Unit Kerja', 'klas') + rtTableHtml('klas') + '</div>';
    ids.push('klas');
  } else if (tab === 'pelaksana' || tab === 'fungsional') {
    const label = tab === 'pelaksana' ? jenisName('PELAKSANA') : jenisName('FUNGSIONAL');
    rtRegister('ket', 'Ketersediaan_Jabatan_' + label, [
      { k: 'perangkatDaerah', l: 'Perangkat Daerah Teratas' }, { k: 'unitKerja', l: 'Unit Kerja' }, { k: 'formasi', l: 'Formasi', t: 'num' },
      { k: 'cpnsPns', l: 'CPNS dan PNS', t: 'num' }, { k: 'pppk', l: 'PPPK', t: 'num' }, { k: 'pppkPw', l: 'PPPK Paruh Waktu', t: 'num' }], data);
    box.innerHTML = '<div class="panel">' + panelHead('Ketersediaan Pegawai Jabatan ' + escapeHtml(label), 'ket') + rtTableHtml('ket') + '</div>';
    ids.push('ket');
  } else if (tab === 'pensiun') {
    rtRegister('pen', 'Proyeksi_Pensiun', [
      { k: 'tahun', l: 'Tahun Terakhir Bekerja', t: 'num' }, { k: 'unitKerja', l: 'Unit Kerja' }, { k: 'perangkatDaerah', l: 'Perangkat Daerah Teratas' },
      { k: 'cpnsPns', l: 'CPNS dan PNS', t: 'num' }, { k: 'pppk', l: 'PPPK', t: 'num' }, { k: 'pppkPw', l: 'PPPK Paruh Waktu', t: 'num' },
      { k: 'pelaksana', l: jenisName('PELAKSANA'), t: 'num' }, { k: 'fungsional', l: jenisName('FUNGSIONAL'), t: 'num' }, { k: 'pengawas', l: jenisName('PENGAWAS'), t: 'num' },
      { k: 'administrator', l: jenisName('ADMINISTRATOR'), t: 'num' }, { k: 'jptPratama', l: jenisName('JPT_PRATAMA'), t: 'num' }], data);
    box.innerHTML = '<div class="panel">' + panelHead('Proyeksi Pensiun berdasarkan Tahun Terakhir Bekerja', 'pen') + rtTableHtml('pen') + '</div>';
    ids.push('pen');
  } else if (tab === 'lowong-manajerial') {
    const telah = data.telahLowong || [], akan = data.akanLowong || [];
    const thisYear = new Date().getFullYear();
    const akanThisYear = data.rekapAkan && data.rekapAkan[thisYear] ? Object.values(data.rekapAkan[thisYear]).reduce((a, b) => a + b, 0) : 0;
    const years = Array.from(new Set(akan.map(r => { const d = parseDdMmYyyyClient(r.tmtPensiun); return d ? d.getFullYear() : null; }).filter(Boolean))).sort();
    const pds = Array.from(new Set(akan.map(r => r.perangkatDaerah).filter(Boolean))).sort();
    const jenisList = jenisOptionsFrom(akan);
    const jenisTelahList = jenisOptionsFrom(telah);
    const rekapAkanTotal = {}; Object.keys(data.rekapAkan || {}).sort().forEach(y => { rekapAkanTotal[y] = Object.values(data.rekapAkan[y]).reduce((a, b) => a + b, 0); });
    rtRegister('low-telah', 'Jabatan_Manajerial_Telah_Lowong', [
      { k: 'jabatan', l: 'Jabatan' }, { k: 'jenisJabatan', l: 'Jenis Jabatan' }, { k: 'unitKerja', l: 'Unit Kerja' }, { k: 'perangkatDaerah', l: 'Perangkat Daerah Teratas' },
      { k: 'formasi', l: 'Formasi', t: 'num' }, { k: 'terisi', l: 'Terisi', t: 'num' }, { k: 'kurang', l: 'Kurang', t: 'num' }], telah);
    rtRegister('low-akan', 'Jabatan_Manajerial_Akan_Lowong', [
      { k: 'nip', l: 'NIP' }, { k: 'nama', l: 'Nama Pegawai' }, { k: 'jabatan', l: 'Jabatan' }, { k: 'jenisJabatan', l: 'Jenis Jabatan' },
      { k: 'unitKerja', l: 'Unit Kerja' }, { k: 'perangkatDaerah', l: 'Perangkat Daerah Teratas' }, { k: 'tmtPensiun', l: 'TMT Pensiun', t: 'date' }], akan);
    box.innerHTML =
      '<div class="kpi-grid">' +
        '<div class="kpi-card"><span class="kpi-label">Jabatan Telah Lowong</span><div class="kpi-value">' + fmtNum(telah.length) + '</div></div>' +
        '<div class="kpi-card"><span class="kpi-label">Akan Lowong ' + thisYear + '</span><div class="kpi-value">' + fmtNum(akanThisYear) + '</div></div>' +
        '<div class="kpi-card"><span class="kpi-label">Akan Lowong 5 Tahun</span><div class="kpi-value">' + fmtNum(akan.length) + '</div></div>' +
      '</div>' +
      '<div class="panel">' + panelHead('Jabatan Manajerial yang Telah Lowong', 'low-telah') +
        '<div class="filter-row" style="margin-bottom:12px;">' +
          '<select class="field-input" id="fTelahJenis" onchange="applyTelahFilter()" aria-label="Jenis Jabatan (Telah Lowong)"><option value="">Semua Jenis Jabatan</option>' + jenisTelahList.map(j => '<option value="' + escapeHtml(j) + '">' + escapeHtml(j) + '</option>').join('') + '</select>' +
          '<button type="button" class="btn-secondary btn-sm" onclick="resetTelahFilter()">Reset</button>' +
        '</div>' + rtTableHtml('low-telah') +
        '<h3 class="panel-title" style="margin-top:18px;">Rekap Kekurangan (Lowong) berdasarkan Jenis Jabatan</h3>' + barRows(data.rekapTelah, 'var(--primary)') + '</div>' +
      '<div class="panel">' + panelHead('Jabatan Manajerial yang Akan Lowong (5 Tahun)', 'low-akan') +
        '<div class="filter-row" style="margin-bottom:12px;">' +
          '<input type="text" class="field-input" id="fLowSearch" placeholder="Cari NIP, nama, jabatan, unit kerja, TMT Pensiun..." oninput="applyLowongFilterDebounced()">' +
          '<select class="field-input" id="fLowTahun" onchange="applyLowongFilter()" aria-label="Tahun TMT Pensiun"><option value="">Semua Tahun TMT Pensiun</option>' + years.map(y => '<option value="' + y + '">' + y + '</option>').join('') + '</select>' +
          '<select class="field-input" id="fLowBulan" onchange="applyLowongFilter()" aria-label="Bulan TMT Pensiun"><option value="">Semua Bulan TMT Pensiun</option>' + BULAN_ID.map((b, i) => '<option value="' + (i + 1) + '">' + b + '</option>').join('') + '</select>' +
          '<select class="field-input" id="fLowPD" onchange="applyLowongFilter()" aria-label="Perangkat Daerah"><option value="">Semua Perangkat Daerah</option>' + pds.map(p => '<option value="' + escapeHtml(p) + '">' + escapeHtml(p) + '</option>').join('') + '</select>' +
          '<select class="field-input" id="fLowJenis" onchange="applyLowongFilter()" aria-label="Jenis Jabatan"><option value="">Semua Jenis Jabatan</option>' + jenisList.map(j => '<option value="' + escapeHtml(j) + '">' + escapeHtml(j) + '</option>').join('') + '</select>' +
          '<button type="button" class="btn-secondary btn-sm" onclick="resetLowongFilter()">Reset</button>' +
        '</div>' + rtTableHtml('low-akan') +
        '<h3 class="panel-title" style="margin-top:18px;">Rekap Akan Lowong per Tahun berdasarkan Jenis Jabatan Manajerial (5 Tahun)</h3>' + akanLowongChart(data.rekapAkan) + '</div>';
    ids.push('low-telah', 'low-akan');
  } else {
    rtRegister('nonman', 'Jabatan_NonManajerial_Telah_Lowong', [{ k: 'jabatan', l: 'Jabatan' }, { k: 'unitKerja', l: 'Unit Kerja' }, { k: 'perangkatDaerah', l: 'Perangkat Daerah Teratas' },
      { k: 'formasi', l: 'Formasi', t: 'num' }, { k: 'terisi', l: 'Terisi', t: 'num' }, { k: 'kurang', l: 'Kurang', t: 'num' }], data.telahLowong || []);
    box.innerHTML = '<div class="panel">' + panelHead('Jabatan ' + escapeHtml(jenisName('PELAKSANA')) + ' &amp; ' + escapeHtml(jenisName('FUNGSIONAL')) + ' yang Telah Lowong', 'nonman') + rtTableHtml('nonman') + '</div>';
    ids.push('nonman');
  }
  ids.forEach(rtRender);
}



// ===========================================================================
// 10. MASTER DATA (Admin) — daftar diambil dari data boot
// ===========================================================================
const MASTER_TYPES = [
  { key: 'perangkat-daerah', label: 'Perangkat Daerah', fields: [{k:'Nama',l:'Nama Perangkat Daerah'}] },
  { key: 'unit-kerja', label: 'Unit Kerja', fields: [{k:'PerangkatDaerah',l:'Perangkat Daerah',type:'select-pd'},{k:'NamaUnitKerja',l:'Nama Unit Kerja'},{k:'JenisUnitKerja',l:'Jenis Unit Kerja',type:'select-juk'}] },
  { key: 'jenis-unit-kerja', label: 'Jenis Unit Kerja', fields: [{k:'Nama',l:'Nama Jenis Unit Kerja'}] },
  { key: 'jenis-jabatan', label: 'Jenis Jabatan', fields: [{k:'Nama',l:'Nama Jenis Jabatan'}] },
  { key: 'jabatan', label: 'Jabatan', fields: [
      {k:'NamaJabatan',l:'Nama Jabatan'},
      {k:'JenisJabatan',l:'Jenis Jabatan',type:'select-jenis'},
      {k:'RumpunJabatan',l:'Rumpun Jabatan',type:'select-rumpun'},
      {k:'UsiaPensiun',l:'Usia Pensiun',type:'number'},
      {k:'KlasifikasiJabatan',l:'Klasifikasi Jabatan',type:'select-klas'},
      {k:'Eselon',l:'Eselon'}
  ] },
  { key: 'klasifikasi', label: 'Klasifikasi Jabatan', fields: [{k:'Nama',l:'Nama Klasifikasi'}] },
  { key: 'rumpun', label: 'Rumpun Jabatan', fields: [{k:'Nama',l:'Nama Rumpun'}] }
];

function currentMasterCfg() { return MASTER_TYPES.find(t => t.key === AppState.masterTipeAktif); }

function masterFieldInput(f, record) {
  const val = record ? record[f.k] : '';
  if (f.type === 'number') return `<input type="number" class="field-input" id="mf_${f.k}" value="${escapeHtml(val)}">`;
  if (f.type === 'select-pd') return `<select class="field-input" id="mf_${f.k}">${selectOptions(R().perangkatDaerah, 'Nama', 'Nama', val, false)}</select>`;
  if (f.type === 'select-juk') return `<select class="field-input" id="mf_${f.k}">${selectOptions(R().jenisUnitKerja, 'Nama', 'Nama', val, false)}</select>`;
  if (f.type === 'select-rumpun') return `<select class="field-input" id="mf_${f.k}">${selectOptions(R().rumpun, 'Nama', 'Nama', val, false)}</select>`;
  if (f.type === 'select-klas') return `<select class="field-input" id="mf_${f.k}">${selectOptions(R().klasifikasi, 'Nama', 'Nama', val, false)}</select>`;
  if (f.type === 'select-jenis') return `<select class="field-input" id="mf_${f.k}">${selectOptions(R().jenisJabatan, 'Nama', 'Nama', val, false)}</select>`;
  return `<input class="field-input" id="mf_${f.k}" value="${escapeHtml(val)}">`;
}

function openMasterForm(record) {
  const cfg = currentMasterCfg();
  document.getElementById('drawerMasterTitle').textContent = (record ? 'Edit ' : 'Tambah ') + cfg.label;
  document.getElementById('drawerMasterBody').innerHTML =
    `<input type="hidden" id="mf_id" value="${record ? escapeHtml(record.id) : ''}">` +
    cfg.fields.map(f => `<label class="field-label">${f.l}</label>${masterFieldInput(f, record)}`).join('');
  openModal('drawerMaster');
}


const REF_KEY = { 'perangkat-daerah': 'perangkatDaerah', 'unit-kerja': 'unitKerja', 'jenis-unit-kerja': 'jenisUnitKerja', 'jabatan': 'jabatan',
  'jenis-jabatan': 'jenisJabatan', 'klasifikasi': 'klasifikasi', 'rumpun': 'rumpun' };

function persistBoot() { if (Store.boot && SessionStore.data) Idb.set('boot:' + SessionStore.data.email, { ver: Store.ver, data: Store.boot }); }

function renderMasterData() {
  $('contentRoot').innerHTML = `
    <div class="page-header"><h2>Master Data</h2></div>
    <div class="tab-nav" id="masterTabs">${MASTER_TYPES.map((t) => `<div class="tab-item ${AppState.masterTipeAktif === t.key ? 'active' : ''}" role="button" tabindex="0" data-act="master-tab" data-k="${t.key}">${t.label}</div>`).join('')}</div>
    <div class="page-header-actions" style="margin-bottom:12px;">
      <button class="btn-primary" onclick="openMasterForm()"><span class="material-symbols-outlined">add</span> Tambah Data</button>
    </div>
    <div id="masterBody"></div>`;
  loadMasterContent();
}
ACTIONS['master-tab'] = (d) => {
  AppState.masterTipeAktif = d.k;
  document.querySelectorAll('#masterTabs .tab-item').forEach((el) => el.classList.toggle('active', el.dataset.k === d.k));
  loadMasterContent();
};

function loadMasterContent() {
  const box = $('masterBody'); if (!box) return;
  const cfg = currentMasterCfg();
  const data = R()[REF_KEY[cfg.key]] || [];
  AppState.masterView = data;
  box.innerHTML = '<div class="table-scroll"><table class="data-table"><thead><tr>' + cfg.fields.map((f) => '<th>' + f.l + '</th>').join('') + '<th>Aksi</th></tr></thead><tbody>' +
    (data.length ? data.map((r, i) => '<tr>' + cfg.fields.map((f) => '<td>' + escapeHtml(r[f.k]) + '</td>').join('') +
      '<td><button class="icon-btn icon-btn-sm" aria-label="Edit data master" data-act="master-edit" data-i="' + i + '"><span class="material-symbols-outlined">edit</span></button>' +
      '<button class="icon-btn icon-btn-sm" aria-label="Hapus data master" data-act="master-del" data-i="' + i + '"><span class="material-symbols-outlined" style="color:var(--error);">delete</span></button></td></tr>').join('')
      : '<tr><td colspan="' + (cfg.fields.length + 1) + '" class="table-empty">Belum ada data.</td></tr>') + '</tbody></table></div>';
}
ACTIONS['master-edit'] = (d) => openMasterForm(AppState.masterView[+d.i]);
ACTIONS['master-del'] = (d) => confirmDeleteMaster(AppState.masterView[+d.i].id);

async function saveMasterFromDrawer() {
  const cfg = currentMasterCfg();
  const record = { id: $('mf_id').value || undefined };
  cfg.fields.forEach((f) => { record[f.k] = $('mf_' + f.k).value; });
  const res = await sv('saveMaster', { tipe: cfg.key, record: record });
  if (res) {
    const list = R()[REF_KEY[cfg.key]];
    const i = list.findIndex((x) => x.id === res.id);
    if (i > -1) list[i] = res; else list.push(res);
    persistBoot();
    showToast('Master data tersimpan.', 'success');
    closeModal('drawerMaster');
    loadMasterContent();
    refreshBoot({ force: true });
  }
}
function confirmDeleteMaster(id) {
  $('modalConfirmText').textContent = 'Yakin ingin menghapus data master ini? Tindakan ini tidak dapat dibatalkan.';
  $('modalConfirmBtn').onclick = async () => {
    closeModal('modalConfirm');
    const cfg = currentMasterCfg();
    const res = await sv('deleteMaster', { tipe: cfg.key, id: id });
    if (res) {
      const key = REF_KEY[cfg.key];
      Store.boot.refs[key] = R()[key].filter((x) => x.id !== id);
      persistBoot();
      showToast('Data dihapus.', 'success');
      loadMasterContent();
      refreshBoot({ force: true });
    }
  };
  openModal('modalConfirm');
}

// ===========================================================================
// 11. PENGGUNA & HAK AKSES (Admin)
// ===========================================================================
function renderPengguna() {
  $('contentRoot').innerHTML = `
    <div class="page-header"><h2>Pengguna &amp; Hak Akses</h2>
      <div class="page-header-actions"><button class="btn-primary" onclick="openUserForm()"><span class="material-symbols-outlined">person_add</span> Tambah Pengguna</button></div>
    </div>
    <div id="userBody"></div>`;
  loadUserContent();
}
function loadUserContent() {
  const box = $('userBody'); if (!box) return;
  const data = (Store.boot && Store.boot.users) || [];
  box.innerHTML = '<div class="table-scroll"><table class="data-table"><thead><tr><th>Username</th><th>Nama</th><th>Email</th><th>Peran</th><th>Status</th><th>Akses PD</th><th>Aksi</th></tr></thead><tbody>' +
    (data.length ? data.map((u, i) => `<tr>
      <td>${escapeHtml(u.Username)}</td><td>${escapeHtml(u.Nama)}</td><td>${escapeHtml(u.Email)}${u.WajibGantiPin ? ' <span class="status-pill status-surplus" title="Belum mengganti PIN awal">PIN awal</span>' : ''}</td>
      <td><span class="status-pill ${u.Peran === 'Admin' ? 'status-fulfilled' : 'status-cpns'}">${escapeHtml(u.Peran)}</span></td>
      <td>${escapeHtml(u.StatusAktif)}</td><td>${escapeHtml((u.allowedPD || []).join(', ') || '-')}</td>
      <td>
        <button class="icon-btn icon-btn-sm" title="Edit" aria-label="Edit pengguna" data-act="user-edit" data-i="${i}"><span class="material-symbols-outlined">edit</span></button>
        <button class="icon-btn icon-btn-sm" title="Reset PIN" aria-label="Reset PIN pengguna" data-act="user-reset" data-i="${i}"><span class="material-symbols-outlined">key</span></button>
        <button class="icon-btn icon-btn-sm" title="Hapus" aria-label="Hapus pengguna" data-act="user-del" data-i="${i}"><span class="material-symbols-outlined" style="color:var(--error);">delete</span></button>
      </td></tr>`).join('') : '<tr><td colspan="7" class="table-empty">Belum ada pengguna.</td></tr>') + '</tbody></table></div>';
}
ACTIONS['user-edit'] = (d) => openUserForm(Store.boot.users[+d.i]);
ACTIONS['user-reset'] = (d) => {
  const u = Store.boot.users[+d.i]; AppState.resetPinId = u.id;
  $('resetPinWho').textContent = 'Pengguna: ' + u.Nama + ' (' + u.Email + ')';
  $('resetPinInput').value = ''; $('resetPinError').classList.add('hidden');
  openModal('modalResetPin'); setTimeout(() => $('resetPinInput').focus(), 50);
};
ACTIONS['user-del'] = (d) => confirmDeleteUser(Store.boot.users[+d.i].id);

async function reloadUsers() {
  try { Store.boot.users = await api('getUsers'); persistBoot(); } catch (e) { /* daftar lama tetap tampil */ }
  loadUserContent();
}

function openUserForm(user) {
  document.getElementById('drawerUserTitle').textContent = user ? 'Edit Pengguna' : 'Tambah Pengguna';
  document.getElementById('drawerUserBody').innerHTML = `
    <input type="hidden" id="uf_id" value="${user ? escapeHtml(user.id) : ''}">
    <input type="hidden" id="uf_username" value="${user ? escapeHtml(user.Username) : ''}">
    <label class="field-label">Nama Lengkap</label><input class="field-input" id="uf_nama" value="${user ? escapeHtml(user.Nama) : ''}">
    <label class="field-label">Email (untuk login)</label><input type="email" class="field-input" id="uf_email" value="${user ? escapeHtml(user.Email) : ''}">
    <label class="field-label">Peran</label>
    <select class="field-input" id="uf_peran" onchange="toggleOperatorAccessBox()">
      <option value="Admin" ${user && user.Peran==='Admin'?'selected':''}>Admin</option>
      <option value="Operator" ${user && user.Peran==='Operator'?'selected':''}>Operator</option>
    </select>
    <label class="field-label">Status</label>
    <select class="field-input" id="uf_status">
      <option value="Aktif" ${!user || user.StatusAktif==='Aktif'?'selected':''}>Aktif</option>
      <option value="Nonaktif" ${user && user.StatusAktif==='Nonaktif'?'selected':''}>Nonaktif</option>
    </select>
    ${!user ? `<label class="field-label">PIN Awal (6 digit angka)</label><input type="password" class="field-input" id="uf_password" inputmode="numeric" maxlength="6" autocomplete="new-password"><p style="margin:6px 0 0;font-size:12px;color:var(--on-surface-variant);">Kosongkan bila pengguna hanya akan masuk dengan <b>Google</b>. Email di atas harus sama dengan email akun Google-nya.</p>` : ''}
    <div id="uf_accessBox" style="${(!user || user.Peran==='Operator') ? '' : 'display:none;'}">
      <label class="field-label">Akses Perangkat Daerah (Operator)</label>
      <div style="max-height:160px;overflow-y:auto;border:1px solid var(--outline-variant);border-radius:8px;padding:8px;">
        ${R().perangkatDaerah.map(pd => `<label style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:12.5px;">
          <input type="checkbox" class="uf_pd_chk" value="${escapeHtml(pd.Nama)}" ${(user && user.allowedPD||[]).indexOf(pd.Nama) > -1 ? 'checked' : ''}> ${escapeHtml(pd.Nama)}</label>`).join('')}
      </div>
    </div>
  `;
  openModal('drawerUser');
}
function toggleOperatorAccessBox() {
  document.getElementById('uf_accessBox').style.display = document.getElementById('uf_peran').value === 'Operator' ? '' : 'none';
}



async function saveUserFromDrawer() {
  const id = $('uf_id').value;
  const userData = {
    id: id || undefined, username: $('uf_username').value.trim(), nama: $('uf_nama').value.trim(),
    email: $('uf_email').value.trim(), peran: $('uf_peran').value, statusAktif: $('uf_status').value
  };
  if (!id) {
    userData.pin = $('uf_password').value;
    if (userData.pin && !/^\d{6}$/.test(userData.pin)) { showToast('PIN awal harus 6 digit angka, atau kosongkan untuk login Google saja.', 'error'); return; }
  }
  if (!userData.nama) { showToast('Nama wajib diisi.', 'error'); return; }
  if (!userData.email) { showToast('Email wajib diisi.', 'error'); return; }
  if (userData.peran === 'Operator') userData.allowedPD = Array.from(document.querySelectorAll('.uf_pd_chk:checked')).map((el) => el.value);
  const res = await sv('saveUser', { user: userData });
  if (res) { showToast('Pengguna tersimpan.', 'success'); closeModal('drawerUser'); await reloadUsers(); refreshBoot({ force: true }); }
}
function confirmDeleteUser(id) {
  $('modalConfirmText').textContent = 'Yakin ingin menghapus pengguna ini?';
  $('modalConfirmBtn').onclick = async () => {
    closeModal('modalConfirm');
    const res = await sv('deleteUser', { id: id });
    if (res) { showToast('Pengguna dihapus.', 'success'); await reloadUsers(); }
  };
  openModal('modalConfirm');
}
async function submitResetPin() {
  const pin = $('resetPinInput').value, err = $('resetPinError');
  if (!/^\d{6}$/.test(pin)) { err.textContent = 'PIN harus 6 digit angka.'; err.classList.remove('hidden'); return; }
  const btn = $('resetPinBtn'); btn.disabled = true;
  const res = await sv('resetUserPin', { id: AppState.resetPinId, pin: pin });
  btn.disabled = false; $('resetPinInput').value = '';
  if (res) { closeModal('modalResetPin'); showToast('PIN berhasil direset.', 'success'); reloadUsers(); }
}

// ===========================================================================
// 12. UNGGAH & TEMPLATE EXCEL — Excel diurai di browser, dikirim bertahap (dengan penjaga duplikasi)
// ===========================================================================
function openUploadModal(kind) {
  AppState.pendingUploadKind = kind; AppState.pendingUploadFile = null;
  $('uploadFileName').textContent = ''; $('uploadFileInput').value = '';
  $('uploadProgress').classList.add('hidden'); $('uploadProgressFill').style.width = '0'; $('uploadStatus').textContent = '';
  $('uploadConfirmBtn').disabled = false;
  const groupWrap = $('modalUploadGroupWrap'), warning = $('modalUploadWarning');
  if (kind === 'peta') {
    $('modalUploadTitle').textContent = 'Unggah Excel Peta Jabatan';
    groupWrap.classList.add('hidden');
    warning.textContent = 'Setiap unggahan akan MENIMPA SELURUH data Peta Jabatan yang ada saat ini.';
  } else {
    $('modalUploadTitle').textContent = 'Unggah Data ASN';
    groupWrap.classList.remove('hidden');
    warning.textContent = 'Unggahan akan menimpa data pada kelompok yang dipilih saja. Dua kelompok lainnya tidak terpengaruh.';
  }
  openModal('modalUpload');
}
function handleFileSelected(ev) {
  const file = ev.target.files[0]; if (!file) return;
  AppState.pendingUploadFile = file; $('uploadFileName').textContent = file.name;
}

const UPLOAD_CHUNK = 1500;
async function sendChunk(action, payload) {
  let last;
  for (let i = 0; i < 3; i++) {                            // aman diulang: server mengabaikan potongan yang sudah masuk
    try { return await api(action, payload, { timeout: 120000 }); }
    catch (e) {
      last = e;
      if (!(e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'BAD_RESPONSE')) throw e;
      await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
    }
  }
  throw last;
}

async function confirmUpload() {
  const file = AppState.pendingUploadFile;
  if (!file) { showToast('Pilih berkas Excel terlebih dahulu.', 'error'); return; }
  const kind = AppState.pendingUploadKind, kelompok = $('modalUploadGroup').value;
  const btn = $('uploadConfirmBtn'), prog = $('uploadProgress'), fill = $('uploadProgressFill'), st = $('uploadStatus');
  btn.disabled = true; prog.classList.remove('hidden'); fill.style.width = '4%'; st.textContent = 'Membaca berkas Excel…';
  try {
    const all = await Xlsx.readRows(file);
    const need = kind === 'peta' ? 10 : 15;
    if (!all.length || all[0].length < need) {
      throw new Error('Format kolom tidak sesuai: ditemukan ' + (all.length ? all[0].length : 0) + ' kolom, seharusnya minimal ' + need + '. Unduh format contohnya lalu isi sesuai urutan kolom.');
    }
    const rows = all.slice(1).filter((r) => r.some((v) => v !== '' && v !== null && v !== undefined)).map((r) => {
      const x = r.slice(0, need); while (x.length < need) x.push('');
      if (kind !== 'peta' && typeof x[0] === 'number') x[0] = String(Math.round(x[0]));
      return x;
    });
    if (!rows.length) throw new Error('Berkas kosong: tidak ada baris data setelah baris judul kolom.');

    const uploadId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const parts = Math.ceil(rows.length / UPLOAD_CHUNK);
    let total = 0;
    for (let i = 0; i < parts; i++) {
      const slice = rows.slice(i * UPLOAD_CHUNK, (i + 1) * UPLOAD_CHUNK);
      st.textContent = 'Mengunggah ' + fmtNum(Math.min((i + 1) * UPLOAD_CHUNK, rows.length)) + ' / ' + fmtNum(rows.length) + ' baris…';
      fill.style.width = Math.round(8 + (i / parts) * 84) + '%';
      const payload = { rows: slice, mode: i === 0 ? 'replace' : 'append', uploadId: uploadId, part: i };
      let r;
      if (kind === 'peta') r = await sendChunk('importPeta', payload);
      else r = await sendChunk('importAsn', Object.assign({ kelompok: kelompok }, payload));
      total += (r && r.count) || 0;
    }
    fill.style.width = '96%'; st.textContent = 'Menghitung ulang ringkasan…';
    await refreshBoot({ force: true });
    fill.style.width = '100%';
    closeModal('modalUpload');
    showToast(fmtNum(total) + ' baris ' + (kind === 'peta' ? 'Peta Jabatan' : 'Data ASN (' + ASN_KELOMPOK_LABEL[kelompok] + ')') + ' berhasil diunggah.', 'success');
    if (kind !== 'peta' && AppState.currentPage === 'data-asn') showAsn();
  } catch (e) {
    if (e.code !== 'AUTH') {
      st.textContent = '';
      showToast(e.message + (e.code === 'NETWORK' || e.code === 'TIMEOUT' ? ' Unggahan bisa diulang dari awal dengan aman.' : ''), 'error');
    }
  } finally {
    btn.disabled = false; prog.classList.add('hidden');
  }
}

// --- Template (dibuat di browser: instan) ---
const TEMPLATE_PETA_HEAD = ['Perangkat Daerah Teratas', 'Unit Kerja', 'Jenis Unit Kerja', 'Nama Jabatan', 'Eselon', 'Jenis Jabatan', 'Klasifikasi Jabatan', 'Rumpun Jabatan', 'Kelas Jabatan', 'Formasi'];
const TEMPLATE_PETA_ROWS = [
  ['Dinas Pendidikan', 'Bidang Pembinaan SMA', 'Dinas', 'Analis Kebijakan', '-', 'Fungsional', 'Ahli Muda', 'Pertanian', 'Jabatan Fungsional Ahli Muda', 8],
  ['Dinas Kesehatan', 'Seksi Kesehatan Masyarakat', 'Dinas', 'Kepala Seksi Kesehatan Masyarakat', 'IV', 'Pengawas', 'Staf', 'Kesehatan', 'Jabatan Pengawas', 1]
];
const TEMPLATE_ASN_HEAD = ['NIP', 'Nama', 'Status Pegawai', 'Jenis Kelamin', 'Kedudukan Pegawai', 'Tanggal Lahir (dd-mm-yyyy)', 'Pangkat', 'Golongan', 'Pendidikan Terakhir',
  'Jenis Jabatan', 'Jabatan', 'TMT Jabatan (dd-mm-yyyy)', 'Kelas Jabatan', 'Unit Kerja', 'Perangkat Daerah Teratas'];
const TEMPLATE_ASN_ROWS = {
  'CPNS_PNS': [
    ['198501152010011001', 'Budi Santoso', 'PNS', 'Laki-laki', 'Aktif', '15-01-1985', 'Penata Muda', 'III/a', 'S1', 'Pelaksana', 'Pengadministrasi Umum', '01-02-2015', 'Jabatan Pelaksana', 'Bagian Umum', 'Sekretariat Daerah'],
    ['199803102022022001', 'Siti Aminah', 'CPNS', 'Perempuan', 'Aktif', '10-03-1998', 'Penata Muda', 'III/a', 'S1', 'Fungsional', 'Analis Kebijakan', '01-02-2022', 'Jabatan Fungsional Ahli Pertama', 'Bidang Pembinaan SMA', 'Dinas Pendidikan']],
  'PPPK': [['199005202021031001', 'Agus Wijaya', 'PPPK', 'Laki-laki', 'Aktif', '20-05-1990', '-', '-', 'S1', 'Pelaksana', 'Pengelola Data', '01-03-2021', 'Jabatan Pelaksana', 'Seksi Kesehatan Masyarakat', 'Dinas Kesehatan']],
  'PPPK_PW': [['199212052023041001', 'Rina Marlina', 'PPPK Paruh Waktu', 'Perempuan', 'Aktif', '05-12-1992', '-', '-', 'SMA', 'Pelaksana', 'Petugas Kebersihan', '01-04-2023', 'Jabatan Pelaksana', 'Bagian Umum', 'Sekretariat Daerah']]
};
async function downloadTemplate(jenis) {
  try { const n = await Xlsx.download('Template_Peta_Jabatan', TEMPLATE_PETA_HEAD, TEMPLATE_PETA_ROWS.map((r) => { const x = r.slice(); x[5] = normJenis(x[5]); return x; })); showToast('Berkas "' + n + '" berhasil diunduh.', 'success'); }
  catch (e) { showToast(e.message, 'error'); }
}
async function downloadAsnTemplate(kelompokOverride) {
  const k = kelompokOverride || AppState.asnKelompokAktif;
  try { const n = await Xlsx.download('Template_Data_ASN_' + k, TEMPLATE_ASN_HEAD, (TEMPLATE_ASN_ROWS[k] || TEMPLATE_ASN_ROWS.CPNS_PNS).map((r) => { const x = r.slice(); x[9] = normJenis(x[9]); return x; })); showToast('Berkas "' + n + '" berhasil diunduh.', 'success'); }
  catch (e) { showToast(e.message, 'error'); }
}
function downloadAsnTemplateFromModal() { downloadAsnTemplate($('modalUploadGroup').value); }

// ===========================================================================
// 13. PWA — service worker, pembaruan versi, tombol "Pasang Aplikasi"
// ===========================================================================
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  let punyaKendali = !!navigator.serviceWorker.controller;         // false = kunjungan pertama (jangan muat ulang saat SW pertama kali mengambil alih)
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      // PWA yang dibiarkan terbuka tetap mendapat pembaruan: periksa saat kembali ke aplikasi
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => { }); });
    }).catch(() => { /* aplikasi tetap berjalan tanpa mode PWA */ });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!punyaKendali) { punyaKendali = true; return; }           // pengambilalihan pertama → tidak ada yang perlu dimuat ulang
      if (reloaded) return;
      reloaded = true;
      const ae = document.activeElement || {};
      const sibuk = [...document.querySelectorAll('.modal-overlay')].some((m) => !m.classList.contains('hidden')) ||
        ((ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA') && String(ae.value || '') !== '');
      if (sibuk) showToast('Versi baru aplikasi siap dipakai.', 'info', { sticky: true, actionText: 'Muat ulang', onAction: () => location.reload() });
      else location.reload();                                        // versi baru langsung dipakai
    });
  });
}

let _installEvt = null;
const IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IS_STANDALONE = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
function setupInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); _installEvt = e;
    $('btnInstallApp').classList.remove('hidden');
    maybeShowInstallBanner();
  });
  window.addEventListener('appinstalled', () => {
    _installEvt = null; $('btnInstallApp').classList.add('hidden'); $('installBanner').classList.add('hidden');
    showToast('E-JABATAN terpasang di perangkat Anda.', 'success');
  });
  if (IS_IOS && !IS_STANDALONE()) $('btnInstallApp').classList.remove('hidden'); // iOS: tampilkan petunjuk manual
}
async function promptInstall() {
  if (_installEvt) {
    _installEvt.prompt();
    const r = await _installEvt.userChoice.catch(() => ({}));
    if (r.outcome === 'accepted') { _installEvt = null; $('btnInstallApp').classList.add('hidden'); }
    $('installBanner').classList.add('hidden');
  } else if (IS_IOS) {
    showToast('Di iPhone/iPad: ketuk ikon Bagikan (kotak berpanah) lalu pilih "Tambah ke Layar Utama".', 'info', { sticky: true, actionText: 'Mengerti' });
    $('installBanner').classList.add('hidden');
  } else {
    showToast('Buka menu browser (⋮) lalu pilih "Instal aplikasi" / "Tambahkan ke layar utama".', 'info');
  }
}
function dismissInstallBanner() {
  $('installBanner').classList.add('hidden');
  try { localStorage.setItem('ejabatan_install_dismissed', String(Date.now())); } catch (e) { }
}
function maybeShowInstallBanner() {
  if (IS_STANDALONE() || $('appRoot').classList.contains('hidden')) return;
  let dismissed = 0; try { dismissed = Number(localStorage.getItem('ejabatan_install_dismissed') || 0); } catch (e) { }
  if (Date.now() - dismissed < 14 * 86400e3) return;                       // jangan mengganggu: tampil lagi setelah 14 hari
  if (!_installEvt && !IS_IOS) return;
  $('installBannerText').textContent = IS_IOS ? 'Ketuk Bagikan lalu "Tambah ke Layar Utama".' : 'Buka lebih cepat dari layar utama, layar penuh.';
  $('installBannerBtn').textContent = IS_IOS ? 'Caranya' : 'Pasang';
  setTimeout(() => { if (!$('appRoot').classList.contains('hidden')) $('installBanner').classList.remove('hidden'); }, 4000);
}
