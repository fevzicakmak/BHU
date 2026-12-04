# BHU inceleme ve yayın bekletme kararı

4 Aralık 2026 tarihinde kullanıcı, başka düzeltmeler yapılacağı için incelemeye gönderimin bekletilmesini istedi. Bu karar bütün yeni BHU inceleme gönderimleri için geçerlidir. Önceki konuşmalardaki gönderim izinleri bu bekletmeyi kaldırmaz.

Uygulama üzerinde düzeltme, geliştirme, test, yerel derleme ve mağaza taslağı hazırlama çalışmaları devam edebilir. Apple'a yeni inceleme gönderimi yapılmaz ve yayın sürecini ilerleten bir işlem başlatılmaz. Kullanıcının ek düzeltmeleri tamamlandıktan sonra yeni ve açık bir gönderim talimatı vermesi gerekir. Bu talimat gelmeden bekletme kaydı kaldırılmaz ve tekrar gönderim yapılmaz.

Politika [publication-hold.json](publication-hold.json) dosyasındadır. `active: true`, `ios-store-update-review.mjs --submit` komutunu oturum dosyası okunmadan, Apple'a istek yapılmadan ve gönderim makbuzu oluşturulmadan engeller. Komut satırında bu korumayı atlayan bir seçenek yoktur. Geçersiz bir politika dosyası da gönderimi durdurur. Salt okunur durum kontrolü, incelemeye hazır olma kontrolü ve plan üretimi kullanılabilir.

İncelemedeki 1.0.2 gönderiminin geri çekilmesi ayrı bir durum kontrolü ve makbuzla doğrulanmalıdır; bu politika dosyası tek başına Apple'daki gönderimi geri çekmez. Yayımdaki uygulamanın kaldırılması istenmemiştir.
