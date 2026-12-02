# shopier-fatura: Proje Bağlamı (geliştirici / AI asistan notları)

Kullanım ve kurulum için `README.md`. Bu dosya kodu değiştirecek kişi (ya da AI asistanı) için: kurallar, API bulguları ve tasarım kararları.

## Amaç
Shopier satışlarını Paraşüt'e otomatik aktarmak. Araya üçüncü parti entegratör girmez: Shopier ile Paraşüt tek bir Cloudflare Worker üzerinden doğrudan bağlanır.

## Kapsam (Faz 1)
- **1a:** Shopier siparişinin müşterisini Paraşüt'te bul ya da oluştur. Varsa tekrar oluşturma, mevcut kaydı kullan.
- **1b:** Aynı sipariş için Paraşüt'te **taslak** satış faturası oluştur. Resmileştirme YOK.
- Resmileştirme (e-Arşiv/e-Fatura), gönderim ve fatura zamanlaması kullanıcıda kalır (Paraşüt arayüzünden).
- Kapsam dışı: e-Arşiv resmileştirme, internet satışı ek alanları, iade faturası, GİB portal entegrasyonu, tahsilat kaydı.

## Mimari
```
Shopier webhook (order.created)            [Aşama 1: yalnızca teşhis, bkz. Sıradaki adımlar]
  → Cloudflare Worker: https://<worker>.<hesap>.workers.dev/shopier/webhook
      1. HMAC imza doğrulama
      2. Idempotency kontrolü (KV: order:<id>)
      3. Siparişi Shopier API'den PAT ile yeniden teyit et
      4. Paraşüt: müşteri bul/oluştur (1a) → satış faturası taslağı oluştur (1b)

Admin paneli (giriş sayfası + oturum çerezi): geçmiş siparişler için aynı 1a/1b akışını önizleme + onayla çalıştırır.
```
Stack: Cloudflare Workers + TypeScript, KV namespace (binding `TOKENS`), Durable Object `ParasutTokenStore` (binding `PARASUT_TOKEN_STORE`), iki cron (haftalık token canlı tutma, günlük güvenlik ağı). Wrangler ile deploy.

## Mevcut durum
- Paraşüt OAuth (PKCE + Durable Object token deposu), 1a (müşteri), 1b (taslak fatura), fatura durumu ve admin paneli çalışıyor; gerçek siparişlerle doğrulandı.
- `/shopier/webhook` **Aşama 1 (teşhis)**: hiçbir işlem yapmaz, her zaman 200 döner. Loglar (`shopier.webhook.received`, `shopier.webhook.diagnosis`): header adları, gövde alan yolları, HMAC'in hangi anahtar biçimi/encoding kombinasyonuyla tuttuğu (`utf8/hex` gibi; değer yok), sipariş ID'si olabilecek alan yolları ve yalnızca imza tuttuysa `GET /orders/{id}` HTTP durumu (`src/shopier/webhook-diagnose.ts`). İmza doğrulama ve otomatik işleme (Aşama 2) gerçek bir olay görülünce yazılacak.
- Günlük güvenlik ağı cron'u (`0 5 * * *`, `src/automation/daily-sweep.ts`): son 7 günün KV'de faturası kayıtlı olmayan ödenmiş siparişleri için 1a + 1b'yi panelle aynı kodla çalıştırır; çalıştırma başına en fazla 8 sipariş (Free plan 50 alt istek), kalanlar ertesi gün. Sonuç `sweep.done` logunda.
- Shopier tarafı: "listelenmeyen uygulama", yalnızca okuma izinleri, webhook olayları `order.created`, `refund.requested`, `refund.updated`. Kimlik doğrulama Kişisel Erişim Anahtarı (PAT) ile; Shopier OAuth akışı kullanılmıyor.

## Shopier API: bildiklerimiz ve teyit edilmesi gerekenler
developer.shopier.com otomatik erişimi engelliyor. İlk bilgiler resmi olmayan SDK'lardan (AdisGroup/shopier-go, tugcebostan/woocommerce-shopier-integration) çıkarıldı; "teyit edildi" yazanlar gerçek API yanıtlarıyla doğrulandı, "dokümanda" yazanlar kullanıcının 2026-12-02'de paylaştığı resmi "List all orders" sayfasından.
- Auth: `Authorization: Bearer <PAT>` (teyit edildi).
- Base URL: `https://api.shopier.com/v1` (teyit edildi: `GET /orders` → HTTP 200).
- Sipariş listesi: `GET /orders?page=&limit=` (teyit edildi; `limit=50` çalışıyor). Yanıt doğrudan sipariş dizisi.
  - Dokümanda: `limit` 1–50 (varsayılan 10); `sort` `dateDesc` (varsayılan) / `dateAsc`; `dateStart` / `dateEnd` (`yyyy-MM-ddTHH:mm:ss+0300`); ayrıca `fulfillmentStatus`, `refundType`, `customerEmail`, `customerPhone`, `productId` filtreleri.
  - **Dokümanda: `dateStart`/`dateEnd` verilmezse yalnızca SON 60 GÜN döner.** Bu yüzden kod her listede `dateStart` gönderir (`listOrdersInRange`, TR günü 00:00:00+0300; `dateEnd` 23:59:59+0300) ve `sort=dateDesc`. `dateStart` gerçek API'de uygulanıyor (teyit edildi 2026-12-02: `+0300` biçimi kabul edildi; since 11-25 → 9, 11-18 → 20, 09-01 → 25 sipariş, aralık dışı 0). 60 günden eski `dateStart`'ın 60 gün sınırını aştığı henüz gözlenemedi (mağazanın en eski siparişi 2026-11-15). Aralık dışı gelenler yine de kodda süzülür ve `shopier.orders.list` logunda `outOfRange`, `oldest`, `newest`, `totalPages`, `truncated` yazılır.
  - Listeleme en fazla `MAX_ORDER_PAGES` (20) × 50 sipariş okur; aşılırsa (en eski siparişler eksik) panel uyarı gösterir.
- Sipariş detayı: `GET /orders/{id}` (TEYİT EDİLMEDİ).
- Pagination header'ları: `Shopier-Pagination-Page`, `-Limit`, `-Total-Pages`, `-Total-Items` (teyit edildi). 429'da `Retry-After` (TEYİT EDİLMEDİ).
- Sipariş şekli (gerçek siparişlerin alan özeti, değerler görülmeden; tipler `src/shopier/types.ts`):
  - Müşteri bilgisi `shippingInfo` altında: `firstName`, `lastName`, `email`, `phone`, `address`, `city`, `district`, `postcode`, `state`, `country`, `company`, `nationalId`.
  - Gözlenen siparişlerde `billingInfo` boş nesne → shipping kullanılıyor. `city`, `district`, `nationalId` boş; `email` dolu; `company` dolu ama içeriği BİLİNMİYOR (Paraşüt'e gönderilmiyor).
  - Telefon formatı `+99 999 999 99 99` (ülke kodu dahil). Tarih `YYYY-MM-DDTHH:MM:SS+0300`. ID 9 haneli string.
  - Tutarlar string (`"999.99"`): `totals.{subtotal,discount,shipping,total}`, `lineItems[].{price,total}`. `lineItems[].quantity` sayı.
  - Gözlenen değerler: `status` `fulfilled`, `paymentStatus` `paid`, `paymentMethod` `creditCard`/`debitCard`, `currency` `TRY`, `lineItems[].type` `digital`.
  - Vergi numarası / vergi dairesi alanı yok → kurumsal alıcı tespit edilemiyor, tüm müşteriler `person`. (Dokümanda `billingInfo.taxNumber` / `taxOffice` var; yalnızca satıcı özel bir uygulamayla toplarsa dolu. Gözlenen siparişlerde `billingInfo` boş. Kullanılmıyor.)
- Webhook imzası: `Shopier-Signature` header'ı, ham gövde üzerinden HMAC-SHA256, anahtar webhook token'ı (TEYİT EDİLMEDİ). Encoding (hex/base64) BİLİNMİYOR. Webhook payload şekli BİLİNMİYOR.

## Paraşüt API v4
Kaynak: `https://devhub.parasut.com/openapi.json` (API V4 4.1.0) ve `/oauth-rehberi`. `apidocs.parasut.com` devhub'a yönleniyor.
- Başvuru: devhub'da "Paraşüt Kullanıcısıyım". **Temel** paket: ücretsiz, 10 istek/10 sn, 25.000 istek/ay, 1 firma, staging YOK (doğrudan prod şirkette çalışılır).
- Auth: OAuth2 **Authorization Code + PKCE (S256)**, confidential client. Password ve client_credentials grant'ı YOK.
  - Token ucu: `https://id.parasut.com/realms/parasut/protocol/openid-connect/token` (form-urlencoded). Scope: `openid offline_access`.
  - Redirect URI başvuruda kaydedilir ve **sonradan değiştirilemez**. Kod bunu `/parasut/oauth/start` isteğinin kökeninden türetir (`<köken>/parasut/oauth/callback`) ve yetkilendirme kaydında saklar; Worker her zaman başvuruda kayıtlı alan adından açılmalı.
  - Access token ~5 dk, refresh token 30 gün (her yenilemede sıfırlanır, 30 gün kullanılmazsa düşer). Refresh token **rotasyonlu**. `400 invalid_grant` → yeniden yetkilendirme.
- Token'lar KV yerine **Durable Object**'te: rotasyonlu refresh token + KV'nin eventual consistency'si eşzamanlı yenilemede token kaybına yol açabilir. Haftalık cron (`0 3 * * 1`) token'ı canlı tutar.
- Rate limit pakete bağlı. 429'da bekleme süresi "yanıtta" deniyor ama header adı dokümanda yok; kod `Retry-After` varsa ona, yoksa 10 sn'ye uyar.
- İstemci izin listesiyle çalışır (`src/parasut/client.ts`). Resmileştirme uçları (`e_archives`, `e_invoices`, `e_smms`) listede yok ve **eklenmeyecek**.
- Hata gövdeleri dokümandan farklı gelebiliyor (ör. `title` olmadan yalnızca `detail`); `ParasutApiError` bunları maskeleyerek okur.
- Contacts arama filtreleri: `filter[email]`, `filter[name]`, `filter[tax_number]`, `filter[tax_office]`, `filter[city]`, `filter[account_type]`. **Telefon filtresi yok.** Tam/kısmi eşleşme dokümanda yok; sonuçlar kodda tam eşleşmeye göre süzülür.
- Contacts oluşturma: zorunlu `name`, `account_type`; `contact_type` `person`/`company`. `PUT /contacts/{id}`'nin gönderilmeyen alan/ilişkileri silip silmediği dokümanda yok → güncellemede tüm yazılabilir alanlar geri gönderilir, ilişkili kayıtlara dokunulmaz.
- Satış faturası alıcı bilgilerini (`tax_number`, `billing_address`, `city`, `district`…) **kendi üzerinde kopya** olarak tutar; müşteri kartı sonradan değişince mevcut faturalar değişmez.
- Fatura satırlarında ürün (product) ilişkisi **ZORUNLU** (teyit edildi: ürünsüz satıra 422 "Ürün/hizmet doldurulmalı"; spec'te zorunlu görünmüyor).
- `external_reference_key` **UUID** olmalı; aynı anahtarla ikinci fatura 422 + `meta.sales_invoice_id` ile reddedilir.

## Müşteri eşleme kuralları (1a)
- Tekilleştirme anahtarı: e-posta (trim + lowercase). E-posta yoksa telefon (yalnızca rakamlar, ülke kodu açıkça yazılmış olmalı; varsayılan ülke kodu eklenmez). İkisi de yoksa kayıt oluşturulmaz, raporlanır.
- Sıra: çalıştırma içi önbellek → KV `contact:<anahtar>` → Paraşüt'te e-postayla arama → (panelde verilmiş karar) → Paraşüt'te **ad soyadla** arama → oluştur ve eşlemeyi KV'ye yaz.
- Ad soyad kontrolü (mükerrer önleme, karar 2026-11-30): e-postayla bulunamayan müşteri için `filter[name]` ile aranır; NFC + Türkçe küçük harf + tek boşlukla **tam** eşleşen kayıt varsa müşteri OLUŞTURULMAZ, sipariş KV `review:<id>` ile beklemeye alınır (aday contact ID'leri ve kişisel veri içermeyen sinyaller: e-posta boş/farklı, telefon son 10 hane aynı/farklı/boş). Karar `/admin/contacts/review`'den: "bu müşteriye bağla" (e-posta/telefon eşlemesi o kayda yazılır, kartına dokunulmaz) ya da "yeni oluştur". Karar verilene kadar 1b ve cron o siparişi atlar. Harf farkı (ş/s) tahmin edilmez.
- Yalnızca telefonu olan müşteri: Paraşüt'te telefonla arama yok; KV'de yoksa oluşturulur (KV kaydı kaybolursa mükerrer müşteri riski kabul edildi).
- Ad, adres, il/ilçe billing bilgisinden; billing boşsa shipping'den.
- Varsayılanlar (wrangler var): TCKN/VKN gelmezse `DEFAULT_TAX_NUMBER`; il ve ilçe **ikisi de** boşsa `DEFAULT_CITY` / `DEFAULT_DISTRICT` (biri doluysa uygulanmaz). Paraşüt'te dolu olan alanın üzerine asla yazılmaz.
- Kurumsal alıcı (vergi no ve unvan varsa) ayrı tip olmalı; Shopier'de vergi no alanı olmadığı için şu an hep `person`.

## Satış faturası kuralları (1b)
- Shopier fiyatları KDV dahil; net birim fiyat = brüt / (1 + KDV/100), 6 ondalık. KDV oranı wrangler var `VAT_RATE`; kargo satırı aynı oranı kullanır. Paraşüt'ün hesapladığı toplamın Shopier toplamıyla tuttuğu gerçek faturayla teyit edildi; yine de her oluşturmada karşılaştırılır (`invoiceTotalMatches`).
- Kargo ayrı satır. İndirimli sipariş (`totals.discount` ≠ 0), TL dışı para birimi ve tutarı tutmayan sipariş atlanır ("elle kesin").
- Düzenleme ve vade tarihi = sipariş tarihi (TR yerel). `order_no` = Shopier sipariş ID, `order_date` = sipariş tarihi, açıklama `Shopier sipariş <id>`.
- Ürün eşlemesi (`src/invoices/products.ts`): Paraşüt ürün kodu `SHOPIER-<shopierProductId>`, kargo `SHOPIER-KARGO`. Sıra: KV `product:<kod>` → `GET /products?filter[code]=` (tam eşleşme) → yoksa `POST /products` (ad = Shopier ürün adı, `vat_rate` = VAT_RATE, `inventory_tracking: false`). Önizlemede ürün oluşturulmaz.
- Idempotency: `external_reference_key` = sipariş ID'sinden UUIDv5. Paraşüt'ün tekrar reddinde dönen fatura ID'si KV `order:<id>` kaydına `invoiceId` olarak yazılır.
- Yalnızca "Faturası yok" durumundaki siparişlere fatura açılır; eşleşen faturası olan ve "Kontrol et" çıkanlar atlanır.
- Fatura taslak kalır; resmileştirme ve tahsilat yapılmaz.

## Admin arayüzü
- Tarih aralığı (karar 2026-12-02): Fatura durumu, taslak fatura ve müşteri aktarımı `?since=YYYY-MM-DD` ile çalışır; boşsa **son 7 gün**. Hazır seçenekler son 7 gün / 2 hafta / 1 ay (30 gün) / 2 ay (60 gün) (`src/dates.ts`), ayrıca serbest başlangıç tarihi. Gelecek tarih reddedilir. Taslak fatura formları ve "taslak oluştur" linki seçili tarihi taşır. Tek sipariş arayan işlemler (faturalı işaretle, müşteri kararı) Shopier'den yalnızca siparişin gününü ister (işaretle formu `date` gönderir; karar `review.orderDate`'i kullanır). Günlük cron son 7 günü `dateStart` ile ister.
- `/admin` (genel durum), `/admin/invoices` (fatura durumu), `/admin/invoices/create`, `/admin/invoices/mark` (POST, faturalı işaretle / kaldır), `/admin/backfill`, `/admin/contacts/review` (müşteri onayı), `/admin/contacts/defaults` (eksik müşteri bilgileri). Her yazma işlemi önce deneme modunda açılır.
- Giriş (karar 2026-12-01, Basic Auth'un yerine): `/admin/login` şifreyi (`ADMIN_PASSWORD`, sabit zamanlı) doğrular ve `__Host-sf_session` çerezini verir (`Secure; HttpOnly; SameSite=Strict`, 7 gün, `src/admin/session.ts`). Çerez yalnızca bitiş zamanı + HMAC-SHA256 imzası; sunucuda oturum kaydı yok (KV yazma sınırı). İmza anahtarı `ADMIN_PASSWORD`'den türetilir: şifre değişince tüm oturumlar düşer; tek tek oturum iptali yok. Oturumsuz GET `/admin/login?next=`'e 302, POST 401. `next` yalnızca `/admin...`, `/parasut/oauth/start`, `/parasut/status` (açık yönlendirme yok). `POST /admin/logout` çerezi siler. Giriş denemelerinde hız sınırı YOK.
- POST'lar (giriş/çıkış dahil) yalnızca aynı kökenden (Origin; Origin `null` ise `Sec-Fetch-Site: same-origin`).
- Fatura durumu eşleştirmesi: önce faturanın `order_no` alanı; yoksa aynı müşteride sipariş tarihinde/sonrasında düzenlenmiş ve `net_total`'ı sipariş toplamına eşit fatura; tek anlamlı değilse "Kontrol et". Resmileşme: `active_e_document` dolu.
- Performans (karar 2026-12-01): Temel paketin 10 istek/10 sn sınırı yüzünden panel Paraşüt'e kayıt başına istek atmaz. Fatura durumu ve taslak fatura sayfaları faturaları **toplu** okur (`GET /sales_invoices?filter[item_type]=invoice&include=active_e_document,contact&sort=-issue_date`, 25'lik sayfa, `relationships.contact.data.id` ile gruplanır), en eski siparişin tarihinin gerisine inince durur, en fazla `MAX_INVOICE_LIST_PAGES` (30) sayfa; sınıra takılırsa daha eski siparişler "Kontrol et" yerine hata gösterir. Listede hiç contact ilişkisi gelmezse "faturası yok" denmez, hata verilir. Eksik müşteri bilgileri sayfası tam bulunan contact ID'lerini KV `defaults-ok` (tek anahtar, JSON dizi) ile hatırlar ve yeniden sormaz (`?hepsi=1` hepsini yeniden kontrol eder). Sayfa loglarında `ms` ve `parasutRequests` var. Canlıda teyit edildi (2026-12-02): toplu listede `relationships.contact.data` geliyor; fatura durumu 1–2 Paraşüt isteğiyle ~1–2,5 sn.
- "Faturalı işaretle": otomatik eşleşmeyen sipariş (ör. faturası mükerrer/başka müşteri kartında) Paraşüt fatura ID'siyle işaretlenir. `GET /sales_invoices/{id}` ile doğrulanır: var olmalı, `item_type` invoice, `order_no` boş ya da bu sipariş, `net_total` = sipariş toplamı. `order:<id>` kaydına `markedInvoice` + `invoiceId` yazılır; durum "Elle işaretlendi", 1b ve cron atlar, işaretli fatura başka siparişe tutarla eşleştirilmez. İşaret kaldırılabilir.
- Paraşüt kayıtları Paraşüt arayüzüne linklidir, yeni sekmede (`parasutUrl`; teyit edildi 2026-12-01): fatura ID'leri `https://uygulama.parasut.com/<PARASUT_COMPANY_ID>/satislar/<fatura ID>` (fatura durumu, taslak fatura sonuçları, faturalı işaretle onayı); contact ID'leri `.../musteriler/<contact ID>` (müşteri onayı adayları, fatura durumu, eksik müşteri bilgileri, müşteri aktarımı sonuçları). Firma no ya da ID rakam değilse düz metin.
- `Referrer-Policy: no-referrer` KULLANMAYIN: form POST'larında tarayıcı Origin'i `null` gönderir.
- Görünüm TailAdmin Free'den (MIT) uyarlandı: `src/admin/ui/`. Alpine.js yok, sayfalar JS'siz. CSS Tailwind v4 CLI ile `src/admin/ui/styles.generated.ts`'e derlenir (`npm run build:css`; `npm run deploy` otomatik çalıştırır). Sınıf adları kodda tam string olarak geçmeli.
- Sayfalarda kişisel veriden yalnızca **ad soyad** gösterilir (karar 2026-12-01; e-posta, telefon, adres, TCKN gösterilmez). Ad soyad sayfa açılırken canlı okunur (siparişler: Shopier listesi, `src/admin/names.ts`; müşteri kartı: zaten yapılan `GET /contacts/{id}`), KV'ye yazılmaz ve iş modüllerinin loglanan sonuçlarına (outcome) girmez: render'a ayrı `NameMap` olarak verilir. ID'ler adın altında küçük yazıyla kalır.

## Mühendislik kuralları
- Kişisel veri (ad, telefon, adres, TCKN, e-posta) loglanmaz. Sadece alan isimleri ve ID'ler. Dış servis hata metinleri `redactText` ile maskelenir.
- Secret'lar yalnızca `wrangler secret` ile. Koda, wrangler.jsonc'a ya da repoya girmez.
- Webhook'a hızlı 200 dön, ağır işi `ctx.waitUntil` ile yap (waitUntil yanıttan sonra en fazla 30 sn).
- Idempotency: Shopier sipariş ID'si → KV kaydı ve fatura üzerinde referans. Aynı siparişe iki fatura kesilmemeli.
- İmza ve şifre karşılaştırmaları constant-time.
- POST istekleri 5xx/ağ hatasında tekrar denenmez (mükerrer kayıt riski).
- "TEYİT EDİLMEDİ" / "BİLİNMİYOR" işaretli konularda varsayım yapılmaz.

## Sıradaki adımlar
1. Webhook Aşama 2: ilk gerçek `order.created`'ın `shopier.webhook.diagnosis` logundan imza biçimini, sipariş ID yolunu ve `GET /orders/{id}`'nin çalışıp çalışmadığını oku; teşhis kodunu tek biçimli imza doğrulamayla değiştir; siparişi PAT ile teyit edip 1a + 1b'yi otomatik çalıştır (sipariş başına kilitle eşzamanlı teslimatta mükerrer müşteriyi önle).
2. Hata bildirimi (kanal seçilmedi: e-posta, Telegram vb.).
3. İsteğe bağlı: tahsilat kaydı, indirimli siparişler, iade faturası.
