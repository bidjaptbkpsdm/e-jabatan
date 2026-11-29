/* ============================================================================
   E-JABATAN PRO — api.js
   Semua komunikasi ke backend Google Apps Script + penyimpanan lokal.
   - POST selalu 'text/plain;charset=utf-8' (menghindari preflight CORS yang ditolak GAS)
   - Token dikirim lewat BODY, tidak pernah lewat URL
   - Permintaan baca kembar digabung (in-flight dedupe); tulis menaikkan "epoch"
   ============================================================================ */

class ApiError extends Error {
  constructor(message, code) { super(message); this.name = 'ApiError'; this.code = code || ''; }
}

// ---------------------------------------------------------------------------
// Sesi (localStorage kecil: hanya token + profil ringkas)
// ---------------------------------------------------------------------------
const SessionStore = {
  KEY: 'ejabatan_sess_v3',
  data: null,
  load() { try { this.data = JSON.parse(localStorage.getItem(this.KEY) || 'null'); } catch (e) { this.data = null; } return this.data; },
  save(d) { this.data = d; try { localStorage.setItem(this.KEY, JSON.stringify(d)); } catch (e) { /* penyimpanan penuh/diblokir */ } },
  patch(p) { if (this.data) this.save(Object.assign({}, this.data, p)); },
  clear() { this.data = null; try { localStorage.removeItem(this.KEY); } catch (e) { } },
  get token() { return this.data ? this.data.token : null; }
};

// ---------------------------------------------------------------------------
// IndexedDB key-value kecil (data besar: boot, tabel ASN, laporan)
// ---------------------------------------------------------------------------
const Idb = {
  _db: null,
  open() {
    if (this._db) return this._db;
    this._db = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB tidak tersedia'));
      const rq = indexedDB.open('ejabatan_v3', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
    this._db.catch(() => { this._db = null; });
    return this._db;
  },
  async get(key) {
    try {
      const db = await this.open();
      return await new Promise((res) => { const r = db.transaction('kv').objectStore('kv').get(key); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); });
    } catch (e) { return null; }
  },
  async set(key, val) {
    try {
      const db = await this.open();
      await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key); tx.oncomplete = res; tx.onerror = res; tx.onabort = res; });
    } catch (e) { /* kuota penuh / mode privat: aplikasi tetap jalan tanpa cache disk */ }
  },
  async del(key) {
    try { const db = await this.open(); await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(key); tx.oncomplete = res; tx.onerror = res; }); } catch (e) { }
  },
  async clear() {
    try { const db = await this.open(); await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').clear(); tx.oncomplete = res; tx.onerror = res; }); } catch (e) { }
  }
};

// ---------------------------------------------------------------------------
// Pemanggil REST
// ---------------------------------------------------------------------------
const Api = {
  onAuthLost: null,       // diisi app.js
  _inflight: {},
  _epoch: 0,
  READ: /^(boot|asnGroup|asnList|laporan|ping|getUsers)$/,

  _post(payload, timeoutMs) {
    if (!GAS_URL || /GANTI_DENGAN/.test(GAS_URL)) {
      return Promise.reject(new ApiError('GAS_URL belum diisi. Edit file js/config.js lalu push ulang ke GitHub.', 'CONFIG'));
    }
    if (navigator.onLine === false) return Promise.reject(new ApiError('Tidak ada koneksi internet.', 'OFFLINE'));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || 60000);
    return fetch(GAS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // WAJIB text/plain
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: ctl.signal
    }).then(async (res) => {
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); }
      catch (e) {
        throw new ApiError('Server tidak menjawab dengan benar. Pastikan Web App di-deploy dengan akses "Anyone" dan URL /exec sudah benar.', 'BAD_RESPONSE');
      }
      return json;
    }).catch((err) => {
      if (err instanceof ApiError) throw err;
      if (err && err.name === 'AbortError') throw new ApiError('Server terlalu lama menjawab. Coba lagi.', 'TIMEOUT');
      throw new ApiError('Gagal terhubung ke server. Periksa koneksi internet.', 'NETWORK');
    }).finally(() => clearTimeout(timer));
  },

  _handle(json) {
    if (json && json.success) return json;
    const code = (json && json.code) || '';
    const msg = (json && json.message) || 'Terjadi kesalahan pada server.';
    if (code === 'AUTH' && typeof this.onAuthLost === 'function') this.onAuthLost(msg);
    throw new ApiError(msg, code);
  },

  async _run(action, data, opts, isRead) {
    const tries = isRead ? 3 : 1;
    let lastErr;
    for (let i = 0; i < tries; i++) {
      try {
        const json = await this._post({ action: action, token: SessionStore.token, data: data || {} }, opts && opts.timeout);
        return this._handle(json);
      } catch (e) {
        lastErr = e;
        const transient = e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'BAD_RESPONSE';
        if (!isRead || !transient || i === tries - 1) break;
        await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
    throw lastErr;
  },

  /** Panggil satu aksi. Mengembalikan res.data atau melempar ApiError. */
  call(action, data, opts) {
    if (!this.READ.test(action)) {
      this._epoch++;                                    // tulis → hentikan berbagi hasil baca lama
      return this._run(action, data, opts, false).then((r) => r.data);
    }
    const k = this._epoch + '|' + action + '|' + JSON.stringify(data || {});
    if (this._inflight[k]) return this._inflight[k];   // permintaan kembar menumpang promise yang sama
    const p = this._run(action, data, opts, true).then((r) => r.data);
    this._inflight[k] = p;
    const clear = () => { delete this._inflight[k]; };
    p.then(clear, clear);
    return p;
  },

  /** Beberapa aksi baca dalam SATU request (satu eksekusi server). Mengembalikan array {success,data,message}. */
  async batchCalls(calls) {
    const json = await this._post({ action: 'batch', token: SessionStore.token, calls: calls });
    return this._handle(json).data;
  }
};

const api = (action, data, opts) => Api.call(action, data, opts);
