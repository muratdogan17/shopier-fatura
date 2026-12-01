# shopier-fatura

Shopier siparişlerinden **Paraşüt**'te müşteri ve **taslak satış faturası** oluşturan küçük bir Cloudflare Worker. Araya entegratör firma girmez; Shopier API'si ile Paraşüt API v4 doğrudan konuşur.

> Bu proje Shopier ya da Paraşüt ile bağlantılı değildir. Faturalar **taslak** olarak oluşturulur; resmileştirme (e-Arşiv / e-Fatura) her zaman sizde kalır.

## Neler yapar

- **Müşteri aktarımı (Faz 1a):** Ödenmiş Shopier siparişinin müşterisini Paraşüt'te e-postayla bulur, yoksa oluşturur. Aynı müşteri iki kez açılmaz; e-posta tutmayıp ad soyad tutarsa kayıt açmadan panelde onayınızı ister.
- **Taslak fatura (Faz 1b):** Faturası olmayan siparişler için KDV dahil Shopier fiyatlarından taslak satış faturası oluşturur; kargo ayrı satır. Shopier ürünlerini `SHOPIER-<ürün ID>` koduyla Paraşüt ürünlerine eşler, yoksa oluşturur.
- **Fatura durumu:** Her siparişin Paraşüt'te faturası var mı, resmileşti mi gösterir (elle kesilmiş faturaları da Sipariş No ya da müşteri + tutarla eşleştirir) Eşleşmeyenleri Paraşüt fatura ID'siyle elle "faturalı" işaretleyebilirsiniz.
- **Eksik müşteri bilgileri:** Boş TCKN/VKN ve il/ilçe alanlarını ayarlanabilir varsayılanlarla doldurur; dolu alanlara dokunmaz.
- **Günlük güvenlik ağı:** Her sabah 08:00'de (TR) son 7 günün faturası olmayan ödenmiş siparişleri için müşteri + taslak fatura oluşturur.
- **Admin paneli:** TailAdmin görünümlü, JavaScript'siz, giriş sayfası ve 7 günlük oturum çereziyle korumalı (`/admin/login`, sağ üstte **Çıkış**). Her yazma işlemi önce **deneme modunda** açılır, önce tek kayıtla denenebilir.

## Güvenlik ve gizlilik

- Resmileştirme uçları (`e_archives`, `e_invoices`, `e_smms`) kodda bir **izin listesiyle** kapalıdır; Worker yalnızca listedeki Paraşüt uçlarını çağırabilir.
- Kişisel veri (ad, e-posta, telefon, adres, TCKN) loglanmaz. Panelde yalnızca müşterinin ad soyadı gösterilir (canlı okunur, saklanmaz).
- Idempotency: her sipariş için KV kaydı + Paraşüt'ün `external_reference_key` alanı. Aynı siparişe ikinci fatura açılmaz.
- Paraşüt token'ları tek bir Durable Object'te tutulur (rotasyonlu refresh token için tek yazıcı).
- Tüm gizli değerler `wrangler secret` ile tanımlanır; repoda secret yoktur.

## Kurulum

### 1. Gereksinimler
- Cloudflare hesabı ve [Wrangler](https://developers.cloudflare.com/workers/wrangler/)
- Shopier'de bir uygulama ve **Kişisel Erişim Anahtarı (PAT)** (yalnızca okuma izinleri yeterli)
- Paraşüt hesabı ve [Paraşüt DevHub](https://devhub.parasut.com/api-basvuru) üzerinden API erişimi ("Paraşüt Kullanıcısıyım", Temel paket ücretsiz)

### 2. Projeyi hazırla
```bash
git clone <bu repo>
cd shopier-fatura
npm ci
```

`wrangler.jsonc` içinde kendi KV namespace'inizi kullanın:
```bash
npx wrangler kv namespace create TOKENS
```
Çıkan `id` değerini `wrangler.jsonc` → `kv_namespaces[0].id` alanına yazın. Worker adını (`name`) değiştirirseniz adresiniz de değişir.

### 3. Paraşüt başvurusu
Başvuruda **redirect URI** olarak Worker adresinizi girin. Bu adres sonradan değiştirilemez:
```
https://<worker-adı>.<hesap-alt-alan-adınız>.workers.dev/parasut/oauth/callback
```
Onaylanınca Client ID ve Client Secret, DevHub'da "API Bilgilerim" sayfasında görünür.

### 4. Secret'lar
```bash
npx wrangler secret put PARASUT_CLIENT_ID
npx wrangler secret put PARASUT_CLIENT_SECRET
npx wrangler secret put PARASUT_COMPANY_ID     # Paraşüt firma (kayıt) numarası
npx wrangler secret put SHOPIER_PAT
npx wrangler secret put SHOPIER_WEBHOOK_TOKEN
npx wrangler secret put ADMIN_PASSWORD         # panel şifresi; ör. openssl rand -base64 32 | pbcopy (değiştirmek tüm oturumları kapatır)
```

### 5. Ayarlar (`wrangler.jsonc` → `vars`)
| Ayar | Anlamı |
|---|---|
| `VAT_RATE` | Ürün ve kargo satırlarının KDV oranı (%). Shopier fiyatları KDV dahil kabul edilir. |
| `DEFAULT_TAX_NUMBER` | Shopier'den TCKN/VKN gelmezse yeni müşteriye yazılan değer. |
| `DEFAULT_CITY`, `DEFAULT_DISTRICT` | İl ve ilçe ikisi de boşsa yeni müşteriye yazılan değerler. |

KDV oranı ve varsayılan TCKN gibi değerler muhasebe kararıdır; mali müşavirinizle teyit edin.

### 6. Deploy ve Paraşüt bağlantısı
```bash
npm run deploy
```
Tarayıcıda `https://<worker>/parasut/oauth/start` adresini açın (giriş sayfası açılırsa `ADMIN_PASSWORD` ile giriş yapın), Paraşüt'e giriş yapıp onay verin. Durum: `https://<worker>/admin`.

## Kullanım

| Sayfa | Ne işe yarar |
|---|---|
| `/admin` | Paraşüt bağlantısı ve işlenen sipariş sayısı |
| `/admin/backfill` | Seçilen tarihten itibaren siparişlerin müşterilerini aktarır |
| `/admin/invoices` | Siparişlerin fatura durumu (faturası yok / resmileşmedi / resmileşti) |
| `/admin/invoices/create` | Faturası olmayan siparişler için taslak fatura oluşturur |
| `/admin/contacts/review` | Ad soyadı Paraşüt'teki bir müşteriyle tutan ama e-postası tutmayan siparişler: mevcut müşteriye bağla ya da yeni oluştur |
| `/admin/contacts/defaults` | Mevcut müşterilerde eksik TCKN ve il/ilçeyi tamamlar |

Önerilen sıra: müşteri aktarımı → fatura durumu → taslak fatura (önce tek siparişle deneyin, Paraşüt'te kontrol edin) → Paraşüt'te resmileştirme.

## Sınırlamalar

- **Webhook henüz işlem yapmıyor:** `/shopier/webhook` şimdilik yalnızca imza biçimini ve payload şeklini teşhis eder (kişisel veri loglanmaz). Yeni siparişler panelden ya da günlük cron'la işlenir.
- İndirimli siparişlere ve TL dışı siparişlere fatura açılmaz (elle kesilmesi için listelenir).
- Tahsilat (ödeme) kaydı oluşturulmaz; faturalar Paraşüt'te "ödenmemiş" görünür.
- Paraşüt faturası alıcı bilgilerini kendi üzerinde kopya olarak tutar: müşteri kartını sonradan güncellemek mevcut faturaları değiştirmez.
- Workers Free planında istek başına 50 dış alt istek sınırı vardır; panel işlemleri bu yüzden partiler halinde çalışır.

## Geliştirme

```bash
npm test               # vitest (Workers runtime içinde)
npm run build:css      # admin arayüzü CSS'i
npx wrangler types     # wrangler.jsonc değişince
```
Kod ve tasarım kararları için `CLAUDE.md`.

## Lisans

[MIT](LICENSE). Admin arayüzü stilleri [TailAdmin Free](https://github.com/TailAdmin/tailadmin-free-tailwind-dashboard-template)'den (MIT) uyarlanmıştır.
