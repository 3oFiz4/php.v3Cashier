// deteksi input cepat pemindai barcode usb/wireless (termasuk x series -102) dan pintasan tombol fungsi kasir
function openCashierShortcutsModal() {
  const m = document.getElementById("cashierShortcutsModal");
  if (m) m.classList.add("active");
}

function closeCashierShortcutsModal() {
  const m = document.getElementById("cashierShortcutsModal");
  if (m) m.classList.remove("active");
}

const BarcodeAndShortcuts = {
  STORAGE_KEY: "ramstore_scanner_settings",
  buffer: "",
  lastKeyTime: 0,
  burstIntervals: [],
  searchBuffer: "",
  searchLastKeyTime: 0,
  searchBurstIntervals: [],

  defaults: {
    thresholdMs: 120,
    minLength: 3,
    beepOnScan: true,
    acceptTabSuffix: true,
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
    return next;
  },

  playBeep(success = true) {
    if (!this.getSettings().beepOnScan) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = success ? "sine" : "square";
      osc.frequency.value = success ? 1480 : 320;
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (success ? 0.09 : 0.22));
      osc.start();
      osc.stop(ctx.currentTime + (success ? 0.09 : 0.22));
      setTimeout(() => ctx.close().catch(() => {}), 300);
    } catch {
      // Abaikan jika browser memblokir audio sebelum interaksi
    }
  },

  // pasang pendengar event keydown global (capture phase agar enter scanner tidak memicu tombol terfokus)
  init() {
    window.addEventListener("keydown", (e) => this.handleKeyDown(e), true);
  },

  isTerminatorKey(e) {
    if (e.key === "Enter" || e.code === "NumpadEnter") return true;
    if (this.getSettings().acceptTabSuffix && e.key === "Tab") return true;
    return false;
  },

  reportScannerDiagnostic(code, intervals) {
    const out = document.getElementById("scannerTestOutput");
    if (!out) return;
    const avg = intervals.length
      ? Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length)
      : 0;
    out.textContent = `Terbaca: "${code}" (${code.length} karakter, rata-rata jeda ${avg} ms)`;
    out.style.color = "var(--success, #16a34a)";
  },

  // proses pintasan tombol f1-f10, esc, alt, enter serta tangkap burst karakter barcode
  handleKeyDown(e) {
    // F1: Tampilkan / sembunyikan bantuan pintasan keyboard kasir
    if (e.key === "F1") {
      e.preventDefault();
      const m = document.getElementById("cashierShortcutsModal");
      if (m && m.classList.contains("active")) {
        closeCashierShortcutsModal();
      } else {
        openCashierShortcutsModal();
      }
      return;
    }

    // F2: Ubah kuantitas item terakhir / terpilih langsung
    if (e.key === "F2") {
      e.preventDefault();
      Cart.promptDirectQty();
      return;
    }

    // F3: Fokus cepat ke kotak pencarian nama/barcode barang
    if (e.key === "F3") {
      e.preventDefault();
      const sInput = document.getElementById("searchInput");
      if (sInput) {
        sInput.focus();
        sInput.select();
      }
      return;
    }

    // F4: Parkir / tunda transaksi keranjang belanja
    if (e.key === "F4") {
      e.preventDefault();
      openParkCartModal();
      return;
    }

    // F6: Rekonsiliasi modal kas awal dan hitung fisik shift
    if (e.key === "F6") {
      e.preventDefault();
      openShiftModal();
      return;
    }

    // F7: Buka riwayat transaksi kasir yang selesai
    if (e.key === "F7") {
      e.preventDefault();
      openCashierHistoryModal();
      return;
    }

    // F8: Buka dialog pembayaran multi-metode & QRIS
    if (e.key === "F8") {
      e.preventDefault();
      openPaymentModal();
      return;
    }

    // F9: Minta otorisasi supervisor untuk void seluruh item
    if (e.key === "F9") {
      e.preventDefault();
      Cart.requestClearCart();
      return;
    }

    // F10: Panggil daftar transaksi tertunda (held carts)
    if (e.key === "F10") {
      e.preventDefault();
      openHeldListModal();
      return;
    }

    // Escape: Tutup modal apapun yang sedang aktif
    if (e.key === "Escape") {
      if (typeof closePaymentModal === "function") closePaymentModal();
      if (typeof closeSupervisorModal === "function") closeSupervisorModal();
      if (typeof closeHeldModal === "function") closeHeldModal();
      if (typeof closeShiftModal === "function") closeShiftModal();
      if (typeof closeHistoryModal === "function") closeHistoryModal();
      if (typeof closeReceiptModal === "function") closeReceiptModal();
      if (typeof closeHardwareModal === "function") closeHardwareModal();
      closeCashierShortcutsModal();
      return;
    }

    // Alt + D: Toggle mode gelap / terang
    if (e.altKey && (e.key === "d" || e.key === "D")) {
      e.preventDefault();
      if (typeof ThemeManager !== "undefined") ThemeManager.toggle();
      return;
    }

    // Alt + A: Buka Panel Admin jika pengguna memiliki izin
    if (e.altKey && (e.key === "a" || e.key === "A")) {
      const adminLink = document.querySelector('a[href="/admin"]');
      if (adminLink) {
        e.preventDefault();
        window.location.href = "/admin";
        return;
      }
    }

    // Alt + B: Fokus ke input emulasi scanner barcode
    if (e.altKey && (e.key === "b" || e.key === "B")) {
      e.preventDefault();
      const bInput = document.getElementById("barcodeScannerInput");
      if (bInput) {
        bInput.focus();
        bInput.select();
      }
      return;
    }

    // Pintasan khusus saat modal pembayaran sedang aktif
    const paymentModal = document.getElementById("paymentModal");
    if (paymentModal && paymentModal.classList.contains("active")) {
      const activeElem = document.activeElement;
      const isTypingAmount = activeElem && (activeElem.id === "cashAmountInput" || activeElem.id === "nonCashAmountInput");
      const methodSelect = document.getElementById("paymentMethodSelect");

      if (e.key === "Enter" && !isTypingAmount) {
        const confirmBtn = document.getElementById("confirmPayBtn");
        if (confirmBtn && !confirmBtn.disabled) {
          e.preventDefault();
          confirmPayment();
          return;
        }
      }

      const methodShortcuts = {
        "1": "Cash",
        "2": "QRIS",
        "3": "Split",
        "4": "Debit",
        "5": "E-Wallet",
      };

      if ((e.altKey && methodShortcuts[e.key]) || (!isTypingAmount && !e.altKey && !e.ctrlKey && methodShortcuts[e.key])) {
        e.preventDefault();
        if (methodSelect) {
          methodSelect.value = methodShortcuts[e.key];
          methodSelect.dispatchEvent(new Event("change"));
        }
        return;
      }
    }

    // Enter saat struk terbuka: cetak struk
    const receiptModal = document.getElementById("receiptModal");
    if (e.key === "Enter" && receiptModal && receiptModal.classList.contains("active")) {
      e.preventDefault();
      e.stopPropagation();
      printReceipt();
      return;
    }

    // Abaikan modifier-only keys agar tidak memutus buffer burst scanner
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "CapsLock" || e.key === "Meta") {
      return;
    }

    const cfg = this.getSettings();
    const activeEl = document.activeElement;
    const activeId = activeEl ? activeEl.id : "";
    const activeTag = activeEl ? activeEl.tagName : "";
    const now = Date.now();

    // Jika sedang di kotak tes scanner pada modal pengaturan hardware
    if (activeId === "scannerTestInput") {
      if (this.isTerminatorKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        const code = (activeEl.value || this.buffer).trim();
        this.reportScannerDiagnostic(code, this.burstIntervals);
        activeEl.value = "";
        this.buffer = "";
        this.burstIntervals = [];
      }
      return;
    }

    // Jika fokus berada di kotak pencarian (#searchInput), deteksi burst cepat scanner agar tetap bisa scan langsung
    if (activeId === "searchInput") {
      const delta = now - this.searchLastKeyTime;
      if (delta > cfg.thresholdMs) {
        this.searchBuffer = "";
        this.searchBurstIntervals = [];
      } else if (this.searchBuffer.length > 0) {
        this.searchBurstIntervals.push(delta);
      }
      this.searchLastKeyTime = now;

      if (this.isTerminatorKey(e) && this.searchBuffer.length >= cfg.minLength) {
        const avgDelta = this.searchBurstIntervals.length
          ? this.searchBurstIntervals.reduce((a, b) => a + b, 0) / this.searchBurstIntervals.length
          : 0;
        if (avgDelta <= cfg.thresholdMs) {
          e.preventDefault();
          e.stopPropagation();
          const scannedCode = this.searchBuffer.trim();
          this.searchBuffer = "";
          this.searchBurstIntervals = [];
          activeEl.value = "";
          if (typeof filterProducts === "function") filterProducts();
          triggerBarcodeLookup(scannedCode);
        }
        return;
      }

      if (e.key.length === 1 && /^[\x20-\x7E]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
        this.searchBuffer += e.key;
      }
      return;
    }

    // Biarkan input lain (seperti #barcodeScannerInput, nominal bayar, PIN) ditangani handler masing-masing
    if (activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT") {
      return;
    }

    // Tangkap burst karakter barcode global (ketika fokus tidak di input)
    const delta = now - this.lastKeyTime;
    if (delta > cfg.thresholdMs) {
      this.buffer = "";
      this.burstIntervals = [];
    } else if (this.buffer.length > 0) {
      this.burstIntervals.push(delta);
    }
    this.lastKeyTime = now;

    if (this.isTerminatorKey(e) && this.buffer.length >= cfg.minLength) {
      e.preventDefault();
      e.stopPropagation();
      const scannedCode = this.buffer.trim();
      this.buffer = "";
      this.burstIntervals = [];
      triggerBarcodeLookup(scannedCode);
    } else if (e.key.length === 1 && /^[\x20-\x7E]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) {
      this.buffer += e.key;
    }
  },
};

document.addEventListener("DOMContentLoaded", () => BarcodeAndShortcuts.init());
