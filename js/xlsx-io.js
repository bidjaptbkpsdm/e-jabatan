/* ============================================================================
   E-JABATAN PRO — xlsx-io.js
   Baca & tulis Excel LANGSUNG di browser (SheetJS, dimuat hanya saat dibutuhkan).
   Hasilnya: unduhan instan tanpa panggilan server, dan unggahan dikirim sebagai JSON.
   ============================================================================ */
const Xlsx = {
  URL: 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  _p: null,
  load() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (this._p) return this._p;
    this._p = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = this.URL; s.async = true;
      s.onload = () => resolve(window.XLSX);
      s.onerror = () => { this._p = null; reject(new Error('Pustaka Excel gagal dimuat. Periksa koneksi internet lalu coba lagi.')); };
      document.head.appendChild(s);
    });
    return this._p;
  },
  /** Muat di latar belakang saat browser menganggur, agar klik "Unduh" terasa instan. */
  preload() { const go = () => this.load().catch(() => { }); (window.requestIdleCallback || setTimeout)(go, 4000); },

  _ddmmyyyy(d) {
    const x = new Date(d.getTime() + 12 * 3600e3); // +12 jam: kebal selisih zona waktu/detik historis
    return String(x.getDate()).padStart(2, '0') + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + x.getFullYear();
  },

  /** Baca sheet pertama → array of array (baris 1 = header). Tanggal → 'dd-MM-yyyy'. */
  async readRows(file) {
    const X = await this.load();
    const buf = await file.arrayBuffer();
    const wb = X.read(buf, { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    if (!ws) return [];
    const rows = X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: false });
    return rows.map((r) => r.map((v) => (Object.prototype.toString.call(v) === '[object Date]' ? this._ddmmyyyy(v) : (typeof v === 'string' ? v.trim() : v))));
  },

  /** Tulis & unduh .xlsx. Teks tetap teks (NIP/tanggal tidak berubah jadi angka/tanggal). */
  async download(label, headers, rows) {
    const X = await this.load();
    const aoa = [headers].concat(rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : v))));
    const ws = X.utils.aoa_to_sheet(aoa, { cellDates: false });
    // Paksa seluruh nilai string menjadi sel bertipe teks
    Object.keys(ws).forEach((addr) => { if (addr[0] !== '!' && ws[addr].t === 'n' && typeof aoa[X.utils.decode_cell(addr).r][X.utils.decode_cell(addr).c] === 'string') ws[addr].t = 's'; });
    ws['!cols'] = headers.map((h, c) => {
      let w = String(h).length;
      for (let i = 1; i < Math.min(aoa.length, 200); i++) { const l = String(aoa[i][c] === undefined ? '' : aoa[i][c]).length; if (l > w) w = l; }
      return { wch: Math.min(48, Math.max(8, w + 2)) };
    });
    ws['!freeze'] = { xSplit: 0, ySplit: 1 };
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, String(label).slice(0, 31).replace(/[\\\/?*\[\]:]/g, '_') || 'Data');
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    const name = String(label).replace(/[^\w\-]+/g, '_').slice(0, 60) + '_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + '.xlsx';
    X.writeFile(wb, name);
    return name;
  }
};
