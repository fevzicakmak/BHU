# BHU 1.0.2 / build 7.1 kayıt düzeltmesi

**4 Aralık 2026: Kullanıcının ek düzeltmeler için bekleme talebi üzerine 1.0.2 / 7.1 incelemeden geri çekildi; durum `DEVELOPER_REJECTED`. Yeniden gönderim için kullanıcının açık talimatı gerekir.** Doğrulanmış kimlikler ve kontrol kapsamı [STATUS.md](STATUS.md) dosyasındadır.

Bu sürüm, hesap silinip yenisi oluşturulduktan sonra taslakta eski hesap kimliğinin kalması nedeniyle gelir ve giderin kaydedilememesi sorununu düzeltir. Kullanıcının açıkça seçtiği aktif hesap yeni işlemde otomatik kullanılır; aynı hesabı formda tekrar seçmesi gerekmez. Tutar, cari, açıklama, tarih ve belge taslağı korunur. Var olan işlem düzenlemelerinin çakışma kontrolü korunur.

Bu klasör hazırlık kaynaklarıdır; hazırlanması Apple'a yüklendiği, incelemeye gönderildiği veya yayımlandığı anlamına gelmez. Doğrulanmış gönderim ve yayın kanıtları ayrıca kaydedilmelidir.

Mağaza adı **BHU: Harcama ve Hesap Takibi**, alt başlık **Gelir, gider ve bakiye**. 1.0.1'in açıklama, anahtar kelime, tanıtım, destek/gizlilik URL'leri ve 5'er iPhone/iPad görseli korunur. `metadata.tr.json` içindeki dahili Türkçe inceleme notu ve `tr-TR/reviewNotes.txt`, 1.0.2 düzeltmesini açıklar; Apple incelemesinde `review-notes.en.txt` kullanılır.

İlk ana hesap ve alt hesapları ücretsizdir. Ek ana hesaplara ait mevcut onaylı `com.fevzicakmak.bhu.multipleaccounts` Non-Consumable ürünü, fiyat, ülkeler, gizlilik ve satın alma modeli değiştirilmez; ürün yeniden incelemeye gönderilmez.

Korumalı CLI araçları bu sürüm için yalnız `BHU_STORE_RELEASE=1.0.2` ortam değişkeniyle çalıştırılır. Hedef sabit olarak 1.0.2 / 7.1, yayın temeli 1.0.1 / 6.1'dir. Desteklenmeyen sürüm girdileri reddedilir; uygulama, üst kaynak, taslak durumu, yerelleştirme, build ve görsel kimlik korumaları uygulanmaya devam eder. Tarihsel varsayılan hedef 1.0.1 olarak korunur.
