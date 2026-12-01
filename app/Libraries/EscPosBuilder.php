<?php

namespace App\Libraries;

use Config\PosConfig;
use Exception;

// rakit perintah biner esc/pos untuk printer thermal 58mm/80mm dan kirim ke target lokal/jaringan
class EscPosBuilder
{
    private const ESC = "\x1B";
    private const GS  = "\x1D";

    private string $buffer = '';
    private int $lineWidth;

    public function __construct(int $paperWidthMm = 58)
    {
        // 58mm umumnya 32 karakter (Font A), 80mm umumnya 48 karakter (Font A)
        $this->lineWidth = $paperWidthMm >= 80 ? 48 : 32;
        $this->buffer .= self::ESC . '@'; // Initialize printer
    }

    public function alignCenter(): self
    {
        $this->buffer .= self::ESC . 'a' . "\x01";
        return $this;
    }

    public function alignLeft(): self
    {
        $this->buffer .= self::ESC . 'a' . "\x00";
        return $this;
    }

    public function bold(bool $on = true): self
    {
        $this->buffer .= self::ESC . 'E' . ($on ? "\x01" : "\x00");
        return $this;
    }

    public function doubleSize(bool $on = true): self
    {
        $this->buffer .= self::GS . '!' . ($on ? "\x11" : "\x00");
        return $this;
    }

    public function textLine(string $text = ''): self
    {
        $clean = $this->sanitizeAscii($text);
        $this->buffer .= $clean . "\n";
        return $this;
    }

    public function separator(string $char = '-'): self
    {
        $this->buffer .= str_repeat($char, $this->lineWidth) . "\n";
        return $this;
    }

    public function columns(string $left, string $right): self
    {
        $l = $this->sanitizeAscii($left);
        $r = $this->sanitizeAscii($right);
        $maxLeft = max(1, $this->lineWidth - strlen($r) - 1);
        if (strlen($l) > $maxLeft) {
            $l = substr($l, 0, $maxLeft);
        }
        $spaces = max(1, $this->lineWidth - strlen($l) - strlen($r));
        $this->buffer .= $l . str_repeat(' ', $spaces) . $r . "\n";
        return $this;
    }

    public function feed(int $lines = 3): self
    {
        $this->buffer .= self::ESC . 'd' . chr(max(0, min(255, $lines)));
        return $this;
    }

    public function cut(bool $partial = true): self
    {
        $this->buffer .= self::GS . 'V' . ($partial ? "\x42\x00" : "\x41\x00");
        return $this;
    }

    public function openDrawer(): self
    {
        $this->buffer .= self::ESC . 'p' . "\x00\x19\xFA";
        return $this;
    }

    public function getBytes(): string
    {
        return $this->buffer;
    }

    private function sanitizeAscii(string $text): string
    {
        $ascii = @iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $text);
        if ($ascii === false) {
            $ascii = preg_replace('/[^\x20-\x7E]/', '', $text) ?? '';
        }
        return preg_replace('/[\r\n]+/', ' ', $ascii) ?? '';
    }

    // bangun payload esc/pos lengkap dari data transaksi struk
    public static function buildReceipt(array $txn, int $paperWidthMm = 58, bool $cutPaper = true, bool $kickDrawer = false): string
    {
        $cfg = new PosConfig();
        $b   = new self($paperWidthMm);

        $b->alignCenter()
            ->bold(true)
            ->textLine(strtoupper($cfg->storeName))
            ->bold(false)
            ->textLine($cfg->storeAddress)
            ->textLine('Telp: ' . $cfg->storePhone)
            ->separator('-');

        $b->alignLeft()
            ->textLine('No   : ' . ($txn['no_struk'] ?? '-'))
            ->textLine('Tgl  : ' . ($txn['tanggal_transaksi'] ?? date('Y-m-d H:i:s')))
            ->textLine('Kasir: ' . ($txn['nama_kasir'] ?? 'Kasir') . ' (' . ($txn['shift_kasir'] ?? '-') . ')')
            ->separator('-');

        foreach (($txn['items'] ?? []) as $item) {
            $name = (string) ($item['nama_barang_snapshot'] ?? $item['nama_barang'] ?? 'Item');
            $qty  = (int) ($item['jumlah'] ?? 1);
            $unit = (float) ($item['harga_satuan'] ?? 0);
            $disc = (float) ($item['diskon_item'] ?? 0);
            $sub  = (float) ($item['subtotal'] ?? ($qty * $unit - $disc));

            $b->textLine($name);
            $leftDetail = "  {$qty} x " . number_format($unit, 0, ',', '.');
            if ($disc > 0) {
                $leftDetail .= ' (-' . number_format($disc, 0, ',', '.') . ')';
            }
            $b->columns($leftDetail, 'Rp ' . number_format($sub, 0, ',', '.'));
        }

        $b->separator('-');
        $b->columns('Subtotal Awal', 'Rp ' . number_format((float) ($txn['subtotal_awal'] ?? 0), 0, ',', '.'));
        $b->columns('Total Diskon', '-Rp ' . number_format((float) ($txn['total_diskon'] ?? 0), 0, ',', '.'));
        $b->bold(true)
            ->columns('TOTAL AKHIR', 'Rp ' . number_format((float) ($txn['total_harga'] ?? 0), 0, ',', '.'))
            ->bold(false);
        $b->columns('Metode (' . ($txn['metode_pembayaran'] ?? 'Cash') . ')', 'Rp ' . number_format((float) ($txn['jumlah_bayar'] ?? 0), 0, ',', '.'));
        $b->columns('Tunai / Non-Tunai', number_format((float) ($txn['bayar_tunai'] ?? 0), 0, ',', '.') . ' / ' . number_format((float) ($txn['bayar_non_tunai'] ?? 0), 0, ',', '.'));
        $b->bold(true)
            ->columns('KEMBALIAN', 'Rp ' . number_format((float) ($txn['kembalian'] ?? 0), 0, ',', '.'))
            ->bold(false);

        $b->separator('-')
            ->alignCenter()
            ->textLine('Total Item: ' . (int) ($txn['total_item'] ?? 0))
            ->textLine('Terima kasih telah berbelanja!')
            ->textLine($cfg->storeTagline)
            ->feed(4);

        if ($cutPaper) {
            $b->cut(true);
        }
        if ($kickDrawer) {
            $b->openDrawer();
        }

        return $b->getBytes();
    }

    // kirim byte mentah esc/pos ke printer jaringan (tcp:9100), share windows, atau port lokal (com/lpt)
    public static function sendRaw(string $bytes, string $targetType, string $targetAddress): void
    {
        $targetAddress = trim($targetAddress);
        if ($targetAddress === '') {
            throw new Exception('Alamat target printer belum diisi');
        }

        if ($targetType === 'network') {
            $host = $targetAddress;
            $port = 9100;
            if (str_contains($targetAddress, ':')) {
                [$hostPart, $portPart] = explode(':', $targetAddress, 2);
                $host = trim($hostPart);
                $port = max(1, (int) trim($portPart));
            }
            $errno  = 0;
            $errstr = '';
            $fp     = @fsockopen($host, $port, $errno, $errstr, 4.0);
            if (!$fp) {
                throw new Exception("Gagal terhubung ke printer jaringan {$host}:{$port} ({$errstr})");
            }
            stream_set_timeout($fp, 4);
            $written = @fwrite($fp, $bytes);
            @fclose($fp);
            if ($written === false || $written === 0) {
                throw new Exception("Gagal mengirim data cetak ke {$host}:{$port}");
            }
            return;
        }

        if ($targetType === 'share' || $targetType === 'port') {
            if ($targetType === 'port' && preg_match('/^COM\d+$/i', $targetAddress)) {
                // Pastikan format Windows device path untuk COM port >= COM10 juga valid
                $devicePath = '\\\\.\\' . strtoupper($targetAddress);
                $fp         = @fopen($devicePath, 'wb');
                if (!$fp) {
                    throw new Exception("Gagal membuka port {$targetAddress}. Pastikan tidak sedang dipakai aplikasi lain.");
                }
                $written = @fwrite($fp, $bytes);
                @fclose($fp);
                if ($written === false || $written === 0) {
                    throw new Exception("Gagal menulis ke port {$targetAddress}");
                }
                return;
            }

            // Windows shared printer (\\localhost\POS58) atau LPT1
            $fp = @fopen($targetAddress, 'wb');
            if (!$fp) {
                throw new Exception("Gagal membuka target printer '{$targetAddress}'. Pastikan printer sudah di-share atau aktif.");
            }
            $written = @fwrite($fp, $bytes);
            @fclose($fp);
            if ($written === false || $written === 0) {
                throw new Exception("Gagal mengirim data ESC/POS ke '{$targetAddress}'");
            }
            return;
        }

        throw new Exception("Tipe target printer '{$targetType}' tidak dikenali");
    }
}
