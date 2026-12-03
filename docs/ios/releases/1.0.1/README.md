# BHU 1.0.1 / build 6.1 mağaza paketi

Bu klasör, Türkçe mağaza sayfasının yenilenmesi için sürüme özel kaynakları içerir. **1.0.1 / build 6.1, 3 Aralık 2026 tarihinde Apple incelemesine gönderildi; API üzerinden doğrulanan durum `WAITING_FOR_REVIEW`.** Gönderim kimlikleri ve doğrulama kapsamı [STATUS.md](STATUS.md) dosyasındadır. Yayındaki 1.0'ın kanonik `docs/ios/metadata.tr.json` dosyası ve `docs/ios/metadata/tr-TR/` kopyaları, yeni sürüm onaylanana kadar korunur.

Kullanıcı tarafından onaylanan görünen ad **BHU: Harcama ve Hesap Takibi**; alt başlık **Gelir, gider ve bakiye**. Bu güncelleme mağaza adını, açıklamaları, anahtar kelimeleri ve gerçek ekran görüntülerinin kapsamını yeniler; uygulamanın ana işleyişini değiştirdiğini veya yeni çekirdek özellikler/hata düzeltmeleri sunduğunu iddia etmez.

| Dosya | Kullanım |
| --- | --- |
| `metadata.tr.json` | Mevcut kanonik dosyayla aynı 12 alanlı Türkçe metadata şeması |
| `tr-TR/*.txt` | İlgili 10 JSON değerinin birebir UTF-8 kopyaları; sonuna satır sonu eklenmez |
| `whatsNew.txt` | App Store Connect “Bu Sürümdeki Yenilikler” metni |
| `review-notes.en.txt` | 1.0.1 / 6.1 için İngilizce inceleme notları |
| `release.json` | Hedef sürüm, build, locale, korunan ürün kuralları ve galeri sırası |

Alan sınırları: ad 28/30, alt başlık 22/30, tanıtım 154/170 ve açıklama 1442/4000 karakter. Anahtar kelimeler 78 karakter / **86 UTF-8 bayt**; Apple'ın 100 bayt sınırının altındadır. `harcama` ve `hesap` uygulama adında, `takip`, `kaydet`, `bütçe` anahtar kelimelerde birebir bulunur. Türkçe kök eşleştirmesine güvenilmez. Uygulama adındaki kelimeler anahtar kelime alanında tekrar edilmez.

Anahtar kelimelerdeki bütçe ifadesi mevcut gelir, gider ve bakiye takibiyle ilişkilidir; bütçe limiti, bütçe planlama modülü veya uyarı sistemi vaat edilmez. Banka bağlantısı ve otomatik eşitleme iddiası yoktur. İlk ana hesap ve alt hesapları ücretsiz; ek ana hesaplar için mevcut tek seferlik, kalıcı Çoklu Hesap ürünü korunur. Türkiye için kayıtlı 149,99 TRY fiyat bu pakette değiştirilmez; uygulama Apple'ın yerelleştirilmiş fiyatını göstermeye devam eder.

## Yerel iOS ekran görüntüsü sırası

Her desteklenen cihaz boyutu için aynı sırayla beş gerçek native uygulama ekranı hazırlanır:

1. `list`: İşlem listesi ve gelir/gider/bakiye toplamları.
2. `entry`: İşlem ekleme formu ve geçmiş kayıtlardan öneriler.
3. `accounts`: Ana ve alt hesap ağacı.
4. `stats`: Mevcut istatistik ekranı.
5. `settings`: Ayarlar ve yedekleme.

Ekranlar kurgu örnek verileriyle gerçek uygulamadan yakalanmalıdır. Var olmayan bir bütçe ekranı çizilmez. Bu klasörde görsellerin bulunması varsayılmaz; native yakalama çıktıları ayrıca doğrulanıp bu sırayla mağaza kaydına bağlanır. İlk üç ekran, uygulamanın temel değerini birlikte anlatır.

## Arama ve yayımlama

Apple, aramada ad/alt başlık/anahtar kelime gibi metinlerle kullanıcı davranışlarını değerlendirir. Bu metinler bulunabilirliği destekler; belirli bir arama sırası veya görünür olma süresi garanti edilmez. Tanıtım metni arama sıralamasını etkilemez; açıklama metni App Store anahtar kelime alanının yerine geçmez. Sonuçlar ülke ve dile göre değerlendirilmelidir.

Ad, alt başlık, anahtar kelimeler ve açıklama yeni sürümün düzenlenebilir metadata kaydına aktarılır; mevcut 1.0 kaydı kaynak dosyalarının üzerine yazılmaz. Tanıtım metni yeni binary olmadan güncellenebilir. Apple'ın Asset Library ve Product Page Optimization yolları, onaylı uygulamada screenshot onayı ve mevcut ürün sayfasına treatment uygulama için ayrıca kullanılabilir. Sadece görselleri yenilemek her durumda yeni binary şartı olarak sunulmaz; bu paketin hedefi yine 1.0.1 / 6.1'dir.

Kaynaklar: [Apple arama rehberi](https://developer.apple.com/app-store/search/), [alan sınırları](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information), [ürün sayfası](https://developer.apple.com/app-store/product-page/), [PPO treatment uygulama](https://developer.apple.com/help/app-store-connect/create-product-page-optimization-tests/apply-a-test-treatment-to-your-product-page/), [bağımsız Asset Library incelemesi](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-assets-from-asset-library).
