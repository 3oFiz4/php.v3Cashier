// mesin cetak struk thermal: mendukung iframe thermal (58/80mm), web serial, webusb, dan esc/pos backend
const ThermalPrinter = {
  STORAGE_KEY: "ramstore_printer_settings",
  serialPort: null,
  usbDevice: null,
  usbEndpointOut: null,

  defaults: {
    mode: "browser", // 'browser' | 'webserial' | 'webusb' | 'backend'
    paperWidth: 58,  // 58 | 80
    autoPrint: false,
    cutPaper: true,
    kickDrawer: false,
    baudRate: 9600,
    backendType: "network", // 'network' | 'share' | 'port'
    backendAddress: "",
  },

  getSettings() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      return raw ? { ...this.defaults, ...JSON.parse(raw) } : { ...this.defaults };
    } catch {
      return { ...this.defaults };
    }
  },

  saveSettings(partial) {
    const next = { ...this.getSettings(), ...partial };
    localStorage.setItem(this.STORAGE_KEY, JSON.stringify(next));
    this.updateStatusBadge();
    return next;
  },

  updateStatusBadge() {
    const badge = document.getElementById("hwStatusBadge");
    if (!badge) return;
    const s = this.getSettings();
    const modeLabels = {
      browser: `Print ${s.paperWidth}mm`,
      webserial: this.serialPort ? "Serial Terhubung" : "Web Serial",
      webusb: this.usbDevice ? "USB Terhubung" : "WebUSB",
      backend: "ESC/POS Lokal",
    };
    badge.textContent = modeLabels[s.mode] || "Printer";
  },

  formatRp(num) {
    return Number(num || 0).toLocaleString("id-ID", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
  },

  sanitizeAscii(text) {
    return String(text || "")
      .normalize("NFKD")
      .replace(/[^\x20-\x7E]/g, "")
      .replace(/[\r\n]+/g, " ");
  },

  // bangun payload biner esc/pos untuk web serial & webusb
  buildEscPosBytes(txn) {
    const s = this.getSettings();
    const width = s.paperWidth >= 80 ? 48 : 32;
    const store = window.POS_STORE_CONFIG || {
      name: "RAMSTORE MINIMARKET",
      address: "Jl. Raya Denpasar No. 88, Bali",
      phone: "0361-889900",
      tagline: "Belanja Hemat & Cepat Setiap Hari",
    };

    const bytes = [];
    const pushStr = (str) => {
      const clean = this.sanitizeAscii(str);
      for (let i = 0; i < clean.length; i++) {
        bytes.push(clean.charCodeAt(i));
      }
    };
    const pushCmd = (...arr) => bytes.push(...arr);
    const line = (str = "") => {
      pushStr(str);
      bytes.push(0x0a);
    };
    const sep = (ch = "-") => line(ch.repeat(width));
    const cols = (left, right) => {
      let l = this.sanitizeAscii(left);
      const r = this.sanitizeAscii(right);
      const maxL = Math.max(1, width - r.length - 1);
      if (l.length > maxL) l = l.slice(0, maxL);
      const spaces = Math.max(1, width - l.length - r.length);
      line(l + " ".repeat(spaces) + r);
    };

    // Init
    pushCmd(0x1b, 0x40);
    // Center + Bold store header
    pushCmd(0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01);
    line(String(store.name || "RAMSTORE MINIMARKET").toUpperCase());
    pushCmd(0x1b, 0x45, 0x00);
    if (store.address) line(store.address);
    if (store.phone) line("Telp: " + store.phone);
    sep("-");

    // Left align metadata
    pushCmd(0x1b, 0x61, 0x00);
    line("No   : " + (txn.no_struk || "-"));
    line("Tgl  : " + (txn.tanggal_transaksi || new Date().toLocaleString("id-ID")));
    line("Kasir: " + (txn.nama_kasir || "Kasir") + " (" + (txn.shift_kasir || "-") + ")");
    sep("-");

    (txn.items || []).forEach((item) => {
      const name = item.nama_barang_snapshot || item.nama_barang || "Item";
      const qty = Number(item.jumlah || 1);
      const unit = Number(item.harga_satuan || 0);
      const disc = Number(item.diskon_item || 0);
      const sub = Number(item.subtotal ?? qty * unit - disc);
      line(name);
      let detail = `  ${qty} x ${this.formatRp(unit)}`;
      if (disc > 0) detail += ` (-${this.formatRp(disc)})`;
      cols(detail, "Rp " + this.formatRp(sub));
    });

    sep("-");
    cols("Subtotal Awal", "Rp " + this.formatRp(txn.subtotal_awal));
    cols("Total Diskon", "-Rp " + this.formatRp(txn.total_diskon));
    pushCmd(0x1b, 0x45, 0x01);
    cols("TOTAL AKHIR", "Rp " + this.formatRp(txn.total_harga));
    pushCmd(0x1b, 0x45, 0x00);
    cols(`Metode (${txn.metode_pembayaran || "Cash"})`, "Rp " + this.formatRp(txn.jumlah_bayar));
    cols("Tunai / Non-Tunai", `${this.formatRp(txn.bayar_tunai)} / ${this.formatRp(txn.bayar_non_tunai)}`);
    pushCmd(0x1b, 0x45, 0x01);
    cols("KEMBALIAN", "Rp " + this.formatRp(txn.kembalian));
    pushCmd(0x1b, 0x45, 0x00);

    sep("-");
    pushCmd(0x1b, 0x61, 0x01);
    line("Total Item: " + (txn.total_item || 0));
    line("Terima kasih telah berbelanja!");
    if (store.tagline) line(store.tagline);
    // Feed 4 lines
    pushCmd(0x1b, 0x64, 0x04);

    if (s.cutPaper) {
      pushCmd(0x1d, 0x56, 0x42, 0x00);
    }
    if (s.kickDrawer) {
      pushCmd(0x1b, 0x70, 0x00, 0x19, 0xfa);
    }

    return new Uint8Array(bytes);
  },

  async connectWebSerial() {
    if (!("serial" in navigator)) {
      throw new Error("Browser ini belum mendukung Web Serial. Gunakan Chrome atau Edge.");
    }
    const s = this.getSettings();
    const port = await navigator.serial.requestPort();
    if (!port.readable && !port.writable) {
      await port.open({ baudRate: Number(s.baudRate) || 9600 });
    }
    this.serialPort = port;
    this.saveSettings({ mode: "webserial" });
    return port;
  },

  async printViaWebSerial(txn) {
    if (!("serial" in navigator)) {
      throw new Error("Web Serial tidak didukung di browser ini.");
    }
    const s = this.getSettings();
    if (!this.serialPort) {
      const ports = await navigator.serial.getPorts();
      if (ports.length > 0) {
        this.serialPort = ports[0];
      } else {
        await this.connectWebSerial();
      }
    }
    if (!this.serialPort.writable) {
      await this.serialPort.open({ baudRate: Number(s.baudRate) || 9600 });
    }
    const writer = this.serialPort.writable.getWriter();
    try {
      const data = this.buildEscPosBytes(txn);
      await writer.write(data);
    } finally {
      writer.releaseLock();
    }
  },

  async connectWebUsb() {
    if (!("usb" in navigator)) {
      throw new Error("Browser ini belum mendukung WebUSB. Gunakan Chrome atau Edge.");
    }
    const device = await navigator.usb.requestDevice({ filters: [] });
    await device.open();
    if (device.configuration === null) {
      await device.selectConfiguration(1);
    }
    let ifaceNum = null;
    let epOut = null;
    for (const iface of device.configuration.interfaces) {
      for (const alt of iface.alternates) {
        const out = alt.endpoints.find((e) => e.direction === "out");
        if (out) {
          ifaceNum = iface.interfaceNumber;
          epOut = out.endpointNumber;
          break;
        }
      }
      if (epOut !== null) break;
    }
    if (ifaceNum === null || epOut === null) {
      throw new Error("Endpoint output USB printer tidak ditemukan.");
    }
    await device.claimInterface(ifaceNum);
    this.usbDevice = device;
    this.usbEndpointOut = epOut;
    this.saveSettings({ mode: "webusb" });
    return device;
  },

  async printViaWebUsb(txn) {
    if (!this.usbDevice || this.usbEndpointOut === null) {
      await this.connectWebUsb();
    }
    const data = this.buildEscPosBytes(txn);
    await this.usbDevice.transferOut(this.usbEndpointOut, data);
  },

  async printViaBackend(txn) {
    const s = this.getSettings();
    if (!s.backendAddress) {
      throw new Error("Alamat printer lokal/jaringan belum diatur di Pengaturan Printer.");
    }
    const res = await fetch("/api/pos/print-receipt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transaction: txn,
        target_type: s.backendType,
        target_address: s.backendAddress,
        paper_width: s.paperWidth,
        cut_paper: s.cutPaper,
        kick_drawer: s.kickDrawer,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || "Gagal mencetak via server ESC/POS");
    }
  },

  // cetak html bersih dalam iframe terisolasi khusus ukuran kertas thermal 58mm / 80mm
  printViaIframe(txn) {
    const s = this.getSettings();
    const widthMm = s.paperWidth >= 80 ? 80 : 58;
    const contentWidthMm = widthMm === 80 ? 72 : 48;
    const store = window.POS_STORE_CONFIG || {
      name: "RAMSTORE MINIMARKET",
      address: "Jl. Raya Denpasar No. 88, Bali",
      phone: "0361-889900",
      tagline: "Belanja Hemat & Cepat Setiap Hari",
    };

    const esc = (v) =>
      String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const itemsHtml = (txn.items || [])
      .map((item) => {
        const name = esc(item.nama_barang_snapshot || item.nama_barang || "Item");
        const qty = Number(item.jumlah || 1);
        const unit = this.formatRp(item.harga_satuan);
        const disc = Number(item.diskon_item || 0);
        const sub = this.formatRp(item.subtotal ?? qty * Number(item.harga_satuan || 0) - disc);
        return `
          <div class="item-name">${name}</div>
          <div class="row">
            <span>&nbsp;&nbsp;${qty} x ${unit}${disc > 0 ? ` (-${this.formatRp(disc)})` : ""}</span>
            <span>Rp ${sub}</span>
          </div>
        `;
      })
      .join("");

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Struk ${esc(txn.no_struk)}</title>
  <style>
    @page {
      size: ${widthMm}mm auto;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      width: ${widthMm}mm;
      background: #fff;
      color: #000;
      font-family: "Courier New", Consolas, monospace;
      font-size: ${widthMm === 80 ? "12px" : "11px"};
      line-height: 1.35;
      -webkit-print-color-adjust: exact;
    }
    .ticket {
      width: ${contentWidthMm}mm;
      margin: 0 auto;
      padding: 3mm 1mm 6mm;
    }
    .center { text-align: center; }
    .bold { font-weight: 700; }
    .title { font-size: ${widthMm === 80 ? "14px" : "13px"}; font-weight: 700; }
    .sep { border-top: 1px dashed #000; margin: 4px 0; }
    .row { display: flex; justify-content: space-between; gap: 4px; }
    .item-name { font-weight: 600; margin-top: 2px; word-break: break-word; }
    .total-row { font-size: ${widthMm === 80 ? "13px" : "12px"}; font-weight: 700; }
  </style>
</head>
<body>
  <div class="ticket">
    <div class="center">
      <div class="title">${esc(String(store.name || "RAMSTORE MINIMARKET").toUpperCase())}</div>
      <div>${esc(store.address)}</div>
      ${store.phone ? `<div>Telp: ${esc(store.phone)}</div>` : ""}
    </div>
    <div class="sep"></div>
    <div>No   : <b>${esc(txn.no_struk)}</b></div>
    <div>Tgl  : ${esc(txn.tanggal_transaksi)}</div>
    <div>Kasir: ${esc(txn.nama_kasir || "Kasir")} (${esc(txn.shift_kasir || "-")})</div>
    <div class="sep"></div>
    ${itemsHtml}
    <div class="sep"></div>
    <div class="row"><span>Subtotal Awal</span><span>Rp ${this.formatRp(txn.subtotal_awal)}</span></div>
    <div class="row"><span>Total Diskon</span><span>-Rp ${this.formatRp(txn.total_diskon)}</span></div>
    <div class="row total-row"><span>TOTAL AKHIR</span><span>Rp ${this.formatRp(txn.total_harga)}</span></div>
    <div class="row"><span>Metode (${esc(txn.metode_pembayaran || "Cash")})</span><span>Rp ${this.formatRp(txn.jumlah_bayar)}</span></div>
    <div class="row"><span>Tunai / Non-Tunai</span><span>${this.formatRp(txn.bayar_tunai)} / ${this.formatRp(txn.bayar_non_tunai)}</span></div>
    <div class="row bold"><span>KEMBALIAN</span><span>Rp ${this.formatRp(txn.kembalian)}</span></div>
    <div class="sep"></div>
    <div class="center">
      <div>Total Item: ${esc(txn.total_item || 0)}</div>
      <div style="margin-top:3px;">Terima kasih telah berbelanja!</div>
      ${store.tagline ? `<div>${esc(store.tagline)}</div>` : ""}
    </div>
  </div>
</body>
</html>`;

    const oldFrame = document.getElementById("thermalPrintFrame");
    if (oldFrame) oldFrame.remove();

    const iframe = document.createElement("iframe");
    iframe.id = "thermalPrintFrame";
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();

    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (e) {
        window.print();
      }
      setTimeout(() => iframe.remove(), 3000);
    }, 150);
  },

  async print(txn) {
    if (!txn) {
      if (typeof showToast === "function") showToast("Tidak ada data struk untuk dicetak", "error");
      return;
    }
    const s = this.getSettings();
    try {
      if (s.mode === "webserial") {
        await this.printViaWebSerial(txn);
        if (typeof showToast === "function") showToast("Struk dikirim ke printer Web Serial", "success");
      } else if (s.mode === "webusb") {
        await this.printViaWebUsb(txn);
        if (typeof showToast === "function") showToast("Struk dikirim ke printer WebUSB", "success");
      } else if (s.mode === "backend") {
        await this.printViaBackend(txn);
        if (typeof showToast === "function") showToast("Struk dikirim ke printer ESC/POS", "success");
      } else {
        this.printViaIframe(txn);
      }
    } catch (err) {
      if (typeof showToast === "function") {
        showToast((err && err.message) || "Gagal mencetak struk", "error");
      }
    }
  },

  async testPrint() {
    const sampleTxn = {
      no_struk: "TEST-" + new Date().toISOString().slice(11, 19).replace(/:/g, ""),
      tanggal_transaksi: new Date().toLocaleString("id-ID"),
      nama_kasir: "Test Kasir",
      shift_kasir: "Test",
      items: [
        { nama_barang_snapshot: "Kopi Susu Kaleng 250ml", jumlah: 2, harga_satuan: 8500, diskon_item: 1000, subtotal: 16000 },
        { nama_barang_snapshot: "Roti Tawar Gandum", jumlah: 1, harga_satuan: 15000, diskon_item: 0, subtotal: 15000 },
      ],
      subtotal_awal: 32000,
      total_diskon: 1000,
      total_harga: 31000,
      metode_pembayaran: "Cash",
      jumlah_bayar: 50000,
      bayar_tunai: 50000,
      bayar_non_tunai: 0,
      kembalian: 19000,
      total_item: 3,
    };
    await this.print(sampleTxn);
  },
};

document.addEventListener("DOMContentLoaded", () => ThermalPrinter.updateStatusBadge());
