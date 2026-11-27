# Exambro Server — backend + panel operator

Server kecil (Node.js) untuk:
- Mencatat sesi ujian tiap siswa
- Menerima heartbeat & laporan pelanggaran dari APK
- Panel **operator** (halaman web) untuk melihat status semua siswa
  secara real-time dan **membuka kunci dari jauh**

## Cara deploy TANPA laptop (lewat HP, pakai akun GitHub yang sudah ada)

Pakai **Back4app Containers** (gratis, **tidak minta kartu kredit sama
sekali**), yang build & jalankan server dari sebuah `Dockerfile` (sudah
disertakan di folder ini).

1. Upload semua isi folder `ExambroServer` ini (termasuk file
   `Dockerfile` dan `.dockerignore`) ke repo GitHub baru — sama seperti
   cara upload project APK kemarin: buat repo baru di GitHub, lalu
   upload file-filenya satu per satu lewat "Create new file" / "Upload
   files", BUKAN sebagai satu file zip (Back4app perlu membaca file
   `Dockerfile`-nya langsung dari repo, bukan di dalam zip).
2. Buka **back4app.com** di browser HP → **Sign Up** (bisa pakai akun
   GitHub Anda juga, lebih cepat).
3. Setelah masuk dashboard, pilih menu **Containers**.
4. Tap **"Connect to GitHub"**, izinkan akses ke repo yang berisi
   `ExambroServer` tadi.
5. Pilih repo tersebut, Back4app akan otomatis mendeteksi `Dockerfile`.
6. Di bagian **Environment Variables**, tambahkan:
   - `OPERATOR_PASSWORD` = password rahasia pilihan Anda (ini password
     untuk masuk ke panel operator — WAJIB diganti dari default)
   - `VIOLATION_BLOCK_THRESHOLD` = `3` (atau sesuai kebutuhan)
7. Tap **Deploy**. Tunggu beberapa menit sampai status jadi **"Running"**.
8. Back4app akan kasih URL publik (sesuatu seperti
   `https://exambro-server-xxxx.back4app.io`) — ini alamat server Anda.
   Buka URL itu di browser HP → otomatis masuk ke **panel operator**,
   login pakai `OPERATOR_PASSWORD` tadi.

> Catatan: paket gratis Back4app punya kuota jam aktif per bulan dan RAM
> terbatas (cukup untuk satu sekolah/kelas). Tidak ada "tidur" otomatis
> seperti Render, jadi server biasanya langsung responsif tanpa delay
> bangun tidur.

## Menghubungkan ke APK

Di proyek Android (`ExambroKetat`), buka `Config.kt`, ganti:
```kotlin
const val SERVER_BASE_URL = "https://exambro-server.onrender.com"
```
dengan URL Back4app Anda sendiri. Build ulang APK (lewat GitHub Actions
seperti sebelumnya), lalu semua laporan pelanggaran & status online/
offline siswa akan muncul di panel operator ini.

## Kode darurat (PIN) di HP siswa

Selain dari dashboard ini, ada juga cara buka kunci **langsung di HP
siswa** tanpa internet sama sekali: ketuk layar ujian 3 kali berturut-
turut, lalu masukkan PIN darurat (diatur di `Config.kt` sisi Android,
konstanta `EMERGENCY_PIN`). Ini untuk situasi di mana HP siswa benar-
benar tidak bisa konek ke server sama sekali.

## Variabel lingkungan (Environment Variables)

| Nama | Keterangan | Default |
|---|---|---|
| `PORT` | Port server (Back4app mengisi otomatis) | `3000` |
| `OPERATOR_PASSWORD` | Password masuk panel operator | `ganti-password-ini` ⚠️ wajib diganti |
| `VIOLATION_BLOCK_THRESHOLD` | Berapa kali pelanggaran sebelum HP otomatis terkunci | `3` |

## Keterbatasan jujur

- Penyimpanan data pakai file `data.json` biasa, cocok untuk skala satu
  sekolah/kelas. Kalau container di-redeploy/restart, file ini bisa
  ter-reset karena paket gratis tidak punya disk permanen — untuk
  ujian penting, pertimbangkan upgrade ke paket berbayar + database
  asli, atau terima bahwa histori lama bisa hilang setelah server
  restart.
- Password operator cuma satu untuk semua ("password bersama"), bukan
  akun per-guru. Cukup untuk satu operator/pengawas; kalau butuh
  banyak akun dengan hak akses beda, perlu dikembangkan lagi.
