# BHU 1.0.2 / build 7.1

4 Aralık 2026, 09:15:17 UTC tarihinde Apple incelemesine gönderildi. Hem sürüm hem inceleme kaydı doğrudan Apple API üzerinden **WAITING_FOR_REVIEW** olarak doğrulandı. Bu kayıt güncellemenin mağazada yayımlandığı anlamına gelmez; mevcut yayımlanmış sürüm 1.0.1'dir. Yayın tercihi AFTER_APPROVAL olarak korunur.

Hesap A silinip hesap B oluşturulduğunda işlem formu B'yi gösterirken taslak silinen A'nın kimliğini tutuyordu. Gelir ve gider kaydı bu yüzden “İşlemin hesabını seçin.” hatasıyla duruyordu. Düzeltme, silinen taslak hesabını aktif hesapla eşler ve kayıtta görünen seçimi okur. Yeni işlem taslağı, tutar, müşteri, açıklama, tarih ve belgeler korunarak aktif hesap seçimini izler. Ek hesap seçimi gerekmez. Mevcut işlem düzenlemelerinin özgün hesap ve eski kaydı ezmeyi engelleyen kontrolleri korunur.

| Alan | Doğrulanmış değer |
| --- | --- |
| App Apple ID | 6835483226 |
| Bundle ID | com.fevzicakmak.bhu |
| Sürüm / build | 1.0.2 / 7.1 |
| Sürüm kaydı | 03895980-dd1d-420f-b371-18b42d37af24 |
| Build kaydı | e6e96e14-433e-4720-82d4-c62ab6177fa6 |
| İnceleme kaydı | d395fc2f-8ee7-4890-9fc6-49d7e65251fe |
| submittedDate | 2026-12-04T09:15:17.432Z |
| Düzeltme ve imzalı derleme kaynağı | 4faa5ae55aaeef4103e4ea3e6b12fd081d09d569 |
| İmzalı IPA SHA256 | 1b14fba4c243d4655a987dce4b85eda78b631b98c41ca2ca714223c4afb82a06 |

Önceki kaynakla hatayı üreten regresyon testi başarısız olur; düzeltilmiş kaynakla Chromium'da 24, WebKit'te 24 senaryo geçer. Gelir/gider, iki kayıt düğmesi, silinen hesap, dolu taslak, aktif hesap değiştirme, geciken seçim olayı, belge koruma ve eski düzenleme çakışması kapsanır. Aynı iki test grubu GitHub browser görevinde de başarıyla tamamlanmıştır. Native köprü senaryoları mock kullanır; fiziksel iPhone testi veya StoreKit satın alma doğrulaması olarak sunulmaz. Mevcut temel/native/öneri testleri 33/33, mağaza ve sürüm koruma testleri 69/69 geçmiştir.

Gerçek Release arşivi üretimi, imza/profil/kimlik bağlaması, 15 imzalama testi, Apple doğrulaması ve yüklemesi başarıyla tamamlanmıştır. İmzalı IPA içindeki yedi uygulama betiği/stil varlığı, üretilmiş index ve Capacitor köprüsü kaynaklarla ve imzalı kaynak mühürleriyle birebir eşleşir. Apple build işleme durumu VALID ve süresi dolmamış olarak doğrulanmıştır. Otomatik iPhone/iPad başlangıç kontrollerinin son durumu ayrıca CI kaydından okunmalıdır; bu belge tüm CI görevlerinin tamamlandığını iddia etmez.

Onaylı Çoklu Hesap ürünü yeniden gönderilmemiştir. Bir ana hesap ve alt hesaplarının ücretsiz olması, ek ana hesapların tek seferlik kalıcı satın alma olması, fiyat, ülkeler, gizlilik, mağaza adı/arama metinleri ve onaylı on ekran görüntüsü korunur. Veri dönüştürme veya mevcut kayıtları silme işlemi eklenmez.

Güvenli yerel kanıtlar `test-artifacts/income-hotfix-2026-12-04/` altındaki `baseline-reproduction.json`, `binary/verified-proof.json`, `build-processing-proof.json`, `gallery-receipt.json`, `review-submit-receipt.json` ve `ci-status.json` dosyalarıdır. Özel oturumlar ve inceleme iletişim bilgileri dokümana eklenmez.
