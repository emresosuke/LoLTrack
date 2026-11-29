# LoL Tab — telefondan tab ekranı + güncel meta build

Oyun oynarken telefonunda:
- **Tab ekranı**: 10 oyuncunun şampiyonu, seviyesi, KDA, CS, eşyaları, eşya değeri, ölüyse doğma süresi.
- **Sıradaki eşyan**: kendi şampiyonun için meta build'de henüz almadığın ilk eşya, altının ve eksik miktar.
- **Her oyuncu için meta build** (satıra dokun): çekirdek build sırası, alınma/kazanma oranları, ana rün, duruma göre eşyalar.
- **Maça göre öneri + açıklama**: rakip takımın hasar tipi (AD/AP), iyileşmesi, kalkanları, suikastçıları, kitle kontrolü,
  tankları ve en beslenmiş rakip analiz edilir; meta build ile birleştirilip her eşya için *neden* önerildiği Türkçe yazılır
  (ör. "Rakipte güçlü iyileşme var: Aatrox, Soraka → Ağır Yaralar"). Takımında zaten Ağır Yaralar eşyası varsa ya da takımında
  tank yoksa bunlar da hesaba katılır. Rakip analizi kartı hasar dağılımını ve tehditleri gösterir.
- Oyunda değilken: şampiyon arayıp build'ine bakabilirsin.

## Veri nereden geliyor?
| Veri | Kaynak |
|---|---|
| Canlı maç (tab ekranı) | Riot'un resmi **Live Client Data API**'si (`127.0.0.1:2999`, oyun açıkken bilgisayarda) |
| Eşya / şampiyon / rün isim ve ikonları | Riot **Data Dragon** (her zaman güncel yama, Türkçe) |
| Meta build | Senin bölgendeki **Challenger/GM/Master** dereceli maçları, Riot API ile **sadece güncel yamadan** toplanıp analiz edilir |

> Forum / u.gg / op.gg sitelerini kazımak bu sitelerin kullanım şartlarına aykırı ve sık bozuluyor, o yüzden meta,
> bu sitelerin de kullandığı ham kaynaktan — yüksek elo maçlarından — doğrudan hesaplanıyor. Yama değişince veri otomatik sıfırlanır.

## Kurulum (oyunun oynandığı bilgisayarda)
1. [Node.js](https://nodejs.org) (18 veya üstü) kur.
2. https://developer.riotgames.com → Riot hesabınla giriş → **Development API Key**'i kopyala.
3. `.env.example` dosyasını `.env` olarak kopyala, `RIOT_API_KEY=` kısmına anahtarı yapıştır, `PLATFORM`'u sunucuna göre ayarla.
4. Windows: `baslat.bat`'a çift tıkla. (Mac: `npm start`)
5. Konsolda yazan `http://192.168.x.x:3000` adresini **aynı Wi-Fi'daki** telefonda aç.
   Windows Güvenlik Duvarı sorarsa **Özel ağ** için izin ver.
6. Telefonda tarayıcı menüsünden **"Ana ekrana ekle"** → uygulama gibi tam ekran açılır.

Oyun olmadan denemek için: `test-mock.bat` (veya `npm run mock`).

## Öneri motoru nasıl karar veriyor? (`analysis.js`)
- **Puan = meta puanı + maça özel bonus.** Meta puanı yüksek elodaki alınma/kazanma oranı ve çekirdek build sırasından gelir.
- Bonuslar: AP ağırlıklı rakip → büyü direnci, AD → zırh, iyileşme → Ağır Yaralar, patlama/suikastçı → Durağanlık/büyü kalkanı,
  bastırma/çok CC → arınma/dayanıklılık, kalkan → Yılan Dişi, kritik/AA taşıyıcı → Randuin/Donmuş Yürek, zırh/BD kasan rakip → delme.
- Sadece şampiyonunun kastığı statlara uyan eşyalar önerilir (AP büyücüye AD eşya önerilmez). İlk tam eşyada meta çekirdeği önceliklidir.
- **Elle yazılmış şampiyon listesi yok.** Hangi şampiyonun iyileşmesi, kalkanı, CC'si, bastırması olduğu, rolü (suikastçı,
  nişancı, tank) ve hasar tipi her yamada webten çekilen yetenek verisinden otomatik çıkarılır (`champdata.js`):
  - [Meraki Analytics](https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/champions.json): yetenek etkileri yapılandırılmış
    (ör. "Heal", "Shield Strength", "Stun Duration"), roller, hasar tipi.
  - Riot Data Dragon `championFull.json`: resmi ve her yamada güncel yetenek açıklamaları; Meraki'de henüz olmayan
    yeni şampiyonlar da buradan bulunur.
  - Sonuç `champ-features.json` dosyasında önbelleklenir; yama değişince ya da 3 günde bir yenilenir.
- **Rakibin o anki eşyaları da hesaba katılır** (canlı maç verisinden, 1,5 saniyede bir):
  hasar tipi (AP/AD eşyaları), can çalma/iyileşme eşyaları, kalkan veren eşyalar, kritik ve saldırı hızı eşyaları,
  delme eşyaları (patlama), zırh/büyü direnci toplamları, rakipteki Ağır Yaralar (senin can çalma eşyalarını zayıflatır).
  Gerekçelerde kaynak yazar: ör. "Soraka (yetenek: Q, W, R), Jinx (Kanasusamış)".
- Eşya efektleri Riot'un güncel eşya açıklamalarından otomatik tespit edilir, yani yeni yamada da çalışır.

## Bilmen gerekenler
- **Meta verisi zamanla birikir.** Geliştirici anahtarı dakikada ~25 maç işleyebilir (maç + timeline). İlk çalıştırmada
  birkaç saat açık bırakırsan popüler şampiyonlar dolar; veri `meta-data.json`'a kaydedilir, kapatıp açınca kaldığı yerden devam eder.
- **Geliştirici anahtarı 24 saatte bir sona erer** — üst çubuktaki nokta kırmızıysa yeni anahtarı `.env`'e yapıştırıp yeniden başlat.
  Sürekli kullanacaksan developer portalından ücretsiz **Personal API Key** başvurusu yap (süresi dolmaz).
- Tab ekranı API anahtarı olmadan da çalışır; sadece build önerileri boş kalır.
- Uygulama sadece oyunun kendisinin herkese gösterdiği bilgileri (tab ekranı) ve genel build istatistiklerini gösterir;
  Porofessor/Blitz gibi araçlarla aynı kategoride, Riot'un izin verdiği resmi API'leri kullanır.
