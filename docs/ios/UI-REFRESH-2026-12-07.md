# Arayüz değişiklikleri — 7 Aralık 2026

Kullanıcının istediği düzenlemeler kaynakta tamamlandı. Yayın bekletmesi aktiftir; yeni açık gönderim talimatı olmadan App Review gönderimi yapılmaz.

- “Kaydet ve devam et” düğmesi ve ayrı kayıt-devam akışı kaldırıldı. Tek gelir/gider kayıt düğmesi ve Ctrl/Cmd+Enter bir kayıt oluşturup listeye döner. Kayıt sonrasında odak ve kaydırma konumu liste başına alınır; WebKit'te uzun formun eski kaydırma konumunun alt sekmelere dokunmayı engellemesi de giderilir.
- İşlem formundaki hesap listesi ve arama düğmesi kaldırıldı. Yeni işlemler üst menüde seçili aktif hesaba kaydedilir. Hesap değişirken tutar, tarih, cari, açıklama ve belgeler korunur. Mevcut bir işlem düzenlenirken özgün hesap ve çakışma kontrolü korunur; hesap taşıma ayrı işlem olarak kalır.
- İstatistik ayrıntı kartı ve sekmesi kaldırıldı. Alt gezinme üç sekmedir. Gelir/gider/bakiye toplamları korunur.
- Görünen “Hesap ağ şeması” metinleri “Alt/üst hesap şeması” oldu.
- İşlem tutarı ve min./maks. parasal filtreler yazarken anında Türkçe biçime dönüşür: 1234 → 1.234,00. Virgül kuruş bölümüne geçer. Binlik ayırıcılar, iki kuruş hanesi, imleç, seçim, silme, hesap makinesi ve yapıştırma birlikte doğrulanır. Eski noktalı ondalık girdiler de kesin kuruş değeriyle okunur.
- Geçersiz uzun yapıştırmalar kesilip farklı, geçerli tutarlara dönüşmez. Tam hatalı metin görünür ve kayıt doğrulaması durur. Geçerli düzeltme yapılınca doğru tutar kaydedilir.
- Cari/müşteri alanında kayıtlı adlardan Türkçe eşleşen öneriler ve geçmişi açan düğme vardır. Alan zaten odaklıyken yeniden dokunma da listeyi açar. Öneri seçmek otomatik işlem kaydetmez; yeni ad yazmak serbesttir. Öneriler yerel kayıtların aktif hesap kapsamındadır.

## Doğrulama

Temel veri/native köprü/öneri birim testleri 39/39 geçti. Yeni para arayüzü senaryoları Chromium ve WebKit'te 14'er senaryo geçti; yerel dosya köprüsü kullanılan alt senaryolar mock kullanır. Chromium'da gerçek clipboard + Control+V ile uzun hatalı yapıştırmanın kayıt oluşturamadığı ve geçerli uzun metnin doğru tutarı koruduğu da sınandı.

Arayüzün kaldırılan öğeleri, otomatik aktif hesap, mevcut kayıt düzenleme ve çakışma koruması iki motorda 22'şer senaryoda denendi. Önceki tarayıcı akışları 14, cari autocomplete akışları her motorda 13, native köprü entegrasyonu 8 ve hesap taşıma akışları 12 senaryoda geçti. WebKit güvenli alan kontrolü artık tam 8 öğeyi (marka, dört üst düğme, üç alt sekme) doğrular. Ekran görüntüsü yakalama araçları kaldırılan istatistik ekranını istemez; mevcut üç yeni görünüm iki cihaz boyutunda 6/6 tanılama kontrolünden geçer.

Para girişi için boş/bozuk/sıfır/sınır dışı değerler, virgül/nokta, kuruş düzenleme, grup ayıracı üzerinden silme, seçili metin değiştirme, min./maks. filtreleri ve IME tamamlanması denendi. 320, 390 ve 768 piksel genişliklerinde sayfa ve tarih alanı yatay taşması denetlendi.

Web varlıkları npm run ios:sync ile iOS paket dizinine eşlendi. Bu tarayıcı/mocked-native kontrolleri fiziksel iPhone testi veya yeni bir imzalı IPA'nın doğrulanması değildir. Daha önce yüklenmiş 1.0.2 / 7.1 paketi bu yeni arayüzü içermez. İleride açık gönderim talimatı verilirse yeni build ve kaldırılan istatistik ekranını içermeyen güncel mağaza görselleri gerekir. Eski sürüm manifestleri tarihsel kanıt olarak korunur.
