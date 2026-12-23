# Evaluasi Rust vs Sharp — 2026-12-22

## Ringkasan

Benchmark pada VPS ARM64 memakai sepuluh foto JPEG publik dari Wikimedia Commons, total 142.738.316 byte. Sepuluh file diproses berurutan pada setiap run; dua run diulang secara serial untuk mengurangi kontensi. Setiap engine berjalan sendiri dalam container terisolasi, `--cpus=1`, `--memory=3g`, tanpa jaringan saat pengukuran. Worker produksi tidak direcreate atau dipakai untuk menjalankan benchmark.

| Engine | Run 1 | Run 2 | Rata-rata | Peak RSS rata-rata | Total byte JPEG output |
|---|---:|---:|---:|---:|---:|
| Sharp 0.35.6 / libvips 8.18.8 | 6.126 ms | 5.952 ms | 6.039 ms | 337.356.800 | 4.588.811 |
| Rust `image` 0.25.10 | 10.966 ms | 11.044 ms | 11.005 ms | 258.392.064 | 5.602.452 |

Kedua implementasi membaca file JPEG yang sama, mengubah ukuran dengan fit-inside ke batas 2000×2000 menggunakan Lanczos3, lalu mengodekan JPEG quality 80. Sharp disetel `concurrency=1`, cache 100 MiB; Rust dibangun release dengan fitur `jpeg`, `png`, `webp` saja, tanpa Rayon. Peak RSS berasal dari high-water mark proses (`process.resourceUsage().maxRSS` pada Node dan `VmHWM` pada Rust), bukan peak cgroup worker.

Pada batch ini Rust mengurangi peak RSS sekitar 23,4%, tetapi membutuhkan sekitar 82,2% waktu lebih lama dan output gabungan 22,1% lebih besar. Ukuran output bukan ukuran mutu visual; pengujian perceptual/PSNR tidak dilakukan. Hasil tidak menunjukkan keuntungan bersih yang signifikan untuk mengganti Sharp.

## Lingkungan dan metode

- VPS Oracle ARM64 (`aarch64`), 2 vCPU; build dan benchmark berjalan pada host yang sama.
- Sharp dijalankan di container image worker yang ada sebagai proses sementara terpisah, bukan di container worker production. Versi runtime benchmark: Node 26.15.1, Sharp 0.35.6, libvips 8.18.8; `sharp.concurrency(1)`, cache maksimum 100 MiB.
- Rust dibangun native ARM64 dalam `rust:1.100-bookworm` (toolchain Rust 1.100.1); crate `image=0.25.10`, fitur `jpeg`, `png`, `webp`; executable release dijalankan di container sementara terpisah.
- Kedua container benchmark memiliki batas 1 CPU, 3 GiB RAM, network mode `none` saat mengukur, dan `--pids-limit=512` untuk container Rust. Direktori sementara dipasang sebagai bind mount biasa; runner hanya membaca input dan tidak menulis output benchmark. Tidak ada service production, volume aplikasi, image worker, atau data DB yang diubah.
- Dua pasangan run dicatat berurutan Sharp → Rust → Sharp → Rust. Angka dari percobaan awal yang berjalan berbarengan tidak dipakai.
- Waktu mencakup membaca, decode, resize, dan encode semua 10 file; tidak mencakup startup container atau compile. Proses tidak memakai parallelism Rayon.
- Total input 142.738.316 byte, semua gambar 4.032×3.024 atau lebih. Run Sharp dan Rust memproses nama file yang sama secara urut.

## Uji dukungan codec

JPEG, PNG, dan WebP diuji sebagai input decode pada kedua engine menggunakan foto publik 6.720×3.360 (PNG dan WebP dibuat dari foto yang sama dengan Sharp). Kedua engine juga mengodekan input JPEG ke JPEG, PNG, dan WebP, lalu membaca metadata hasil encode kembali; dimensi hasil round-trip cocok. Ini smoke test tiap codec, bukan matriks seluruh kombinasi input/output. Untuk crate `image` ini, encoder WebP hanya mendukung mode lossless. Karena itu kandidat tidak setara dengan jalur Sharp WebP lossy yang dipakai untuk kompresi; benchmark waktu/RAM di atas sengaja membandingkan operasi JPEG yang dapat dibuat setara. Konfigurasi fitur Rust yang diuji tidak mencakup HEIC/HEIF, AVIF, GIF, atau format lain. Dukungan yang belum diuji tidak diklaim.

Dokumentasi codec image-rs: <https://docs.rs/image/0.25.10/image/codecs/index.html> (MIT OR Apache-2.0; WebP lossless-only) dan metadata rilis: <https://crates.io/api/v1/crates/image/0.25.10>.

## Foto dan provenance

Semua file diambil dari Wikimedia Commons pada 2026-12-22, bukan fixture repository, dan dibuang dari VPS sesudah pengukuran. Lisensi dan atribusi ditampilkan pada halaman sumber masing-masing. Ukuran byte dan SHA-256 di bawah adalah file yang benar-benar dipakai.

| File sementara | Dimensi | Byte | Pembuat | Lisensi | SHA-256 | Sumber |
|---|---:|---:|---|---|---|---|
| `01-uluru.jpg` | 6720×3360 | 16.042.995 | Michal Klajban | CC BY-SA 4.0 | `bc0619400a82b2d17e46db808389a82f5253d8dad502bb7cc67e53292a434429` | [Commons](https://commons.wikimedia.org/wiki/File:Petermann_Ranges_(AU),_Uluru-Kata_Tjuta_National_Park,_Uluru_--_2019_--_3595.jpg) |
| `02-lake-benmore.jpg` | 11904×3370 | 14.925.257 | Michal Klajban | CC BY-SA 4.0 | `8000545393ec2ab5f1a22ffbf6aeb1c39f9155ec642548f2640fe4e675b37b69` | [Commons](https://commons.wikimedia.org/wiki/File:Lake_Benmore_with_surrounding_hills,_New_Zealand_02.jpg) |
| `03-reykjadalur.jpg` | 4928×3264 | 13.312.746 | Jakub Fryš | CC BY-SA 4.0 | `e579a8a8f7a860c31c824104125efc49cff477beaf46b631638769f5101bd0f6` | [Commons](https://commons.wikimedia.org/wiki/File:Reykjadalur_Valley_-_Iceland.jpg) |
| `04-luang-prabang.jpg` | 6666×4166 | 10.608.001 | Basile Morin | CC BY-SA 4.0 | `7a043de50a5a319c8fa8ade6648b9ca0e9fb5c461b9a228b5985dd84819b6130` | [Commons](https://commons.wikimedia.org/wiki/File:Landscape_with_rainbow_and_the_Old_Bridge_over_the_Nam_Khan_river_in_Luang_Prabang_Laos.jpg) |
| `05-mexico.jpg` | 6000×3406 | 2.106.756 | Tomascastelazo | CC BY-SA 4.0 | `abfc94f6ca12cc0a376df68ecce0c91a0746136c9cfb2ff3caac484803bc77d9` | [Commons](https://commons.wikimedia.org/wiki/File:Large_cloud_over_Mexican_landscape.jpg) |
| `06-sete.jpg` | 7178×4486 | 28.078.923 | Christian Ferrer | CC BY 4.0 | `5453f9e73c747c1982f949c028e296928935cbe2c9fe9e0a003ac4bd0f918594` | [Commons](https://commons.wikimedia.org/wiki/File:Canal_de_la_Peyrade_toward_S%C3%A8te.jpg) |
| `07-shimla.jpg` | 6048×3748 | 15.012.659 | Navneet Sharma | CC BY-SA 4.0 | `329f5a89e5e443dcf277268f35d6c2e38a2b1270e56afdef1deeafad5313b034` | [Commons](https://commons.wikimedia.org/wiki/File:Cityscape_of_Shimla.jpg) |
| `08-synevyr.jpg` | 6000×4000 | 16.305.447 | Rbrechko | CC BY-SA 4.0 | `1c860622ccbfe8414bd8eb153365b910d82d6afb4afa6dea331d1f59437380eb` | [Commons](https://commons.wikimedia.org/wiki/File:21-224-5054_NNP_Synevyr_RB_18.jpg) |
| `09-beech-forest.jpg` | 4032×3024 | 6.762.078 | Vitaly Repin | CC BY-SA 4.0 | `71d36b0803fd6464e102eedd30f36bd06c06a2d0d3185c9ea8de105aa72c7c04` | [Commons](https://commons.wikimedia.org/wiki/File:Beech_forest_Molla,_Sweden_-_2021.jpg) |
| `10-iceland.jpg` | 5898×3443 | 19.583.454 | Martin Falbisoner | CC BY-SA 4.0 | `eb0167418e8399a3e61f55b36392265cc881977d918a9340349040eb2b9bd0e1` | [Commons](https://commons.wikimedia.org/wiki/File:Icelandic_Landscape_near_Neskaupsta%C3%B0ur_July_2014.JPG) |

## Keputusan

Pertahankan Sharp sebagai engine produksi. Perbedaan throughput dan ukuran JPEG tidak mendukung migrasi; pengurangan RSS Rust saja tidak cukup untuk mengimbangi waktu proses, output lebih besar, serta celah WebP lossy. Jangan lanjutkan implementasi Rust untuk gambar berdasarkan hasil ini. Benchmark ini snapshot untuk VPS, versi engine, dan workload tersebut; ulangi hanya bila workload atau engine berubah secara material.
