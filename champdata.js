'use strict';
// Şampiyon özelliklerini (iyileşme, kalkan, CC, bastırma, patlama, AA bağımlılığı, tanklık, hasar tipi)
// webten çekilen yetenek verisinden HER YAMADA otomatik çıkarır. Elle yazılmış liste yok.
//
// Kaynaklar:
//  1) Meraki Analytics  — topluluk tarafından güncel tutulan, yetenek etkileri yapılandırılmış veri
//     https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/champions.json
//  2) Riot Data Dragon championFull.json — resmi, her yamada güncel yetenek açıklamaları
//     (Meraki'de henüz olmayan yeni şampiyonlar da buradan bulunur)

const fs = require('fs');
const path = require('path');

const MERAKI_URL = 'https://cdn.merakianalytics.com/riot/lol/resources/latest/en-US/champions.json';
const CACHE = path.join(__dirname, 'champ-features.json');
const CACHE_MAX_AGE = 3 * 24 * 3600_000; // Meraki'yi en geç 3 günde bir yenile

const SLOT_W = { P: 0.7, Q: 1, W: 1, E: 1, R: 1.3 };
const strip = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\{\{[^}]*\}\}/g, ' ').replace(/\s+/g, ' ');

// Yetenek metni / özellik adı → mekanik
const RX = {
  heal: /\bheal(s|ing|ed)?\b|restores? [^.]{0,40}health|omnivamp|life ?steal|\bdrains?\b/i,
  healNeg: /wounds|reduc\w* [^.]{0,20}heal/i,            // "iyileşmeyi azaltır" iyileşme değildir
  shield: /\bshield(s|ed|ing)?\b/i,
  shieldNeg: /spell ?shield|shield reaver|destroy\w* [^.]{0,20}shield|break\w* [^.]{0,20}shield/i,
  cc: /\b(stun(s|ned)?|knock(s|ed)? ?(up|back|aside|down)|airborne|suppress(es|ed)?|charm(s|ed)?|taunt(s|ed)?|fear(s|ed)?|flee|sleep|drows\w+|root(s|ed)?|snare(s|d)?|pull(s|ed)?|polymorph|ground(s|ed)?|berserk)\b/i,
  suppress: /\bsuppress(es|ed|ion)?\b/i,
};

function emptyFeat() {
  return { heal: 0, shield: 0, cc: 0, suppress: false, burst: false, aa: false, tank: false, ap: 0.5, dmg: 2, src: {} };
}

// Meraki: yapılandırılmış yetenek etkileri
function fromMeraki(m) {
  const f = emptyFeat();
  const roles = m.roles || [];
  const ar = m.attributeRatings || {};
  f.roles = roles;
  f.ap = m.adaptiveType === 'MAGIC_DAMAGE' ? 0.85 : 0.15;
  f.burst = roles.includes('ASSASSIN') || roles.includes('BURST');
  f.aa = roles.includes('MARKSMAN') || (ar.abilityReliance != null && ar.abilityReliance <= 35);
  f.tank = roles.includes('TANK') || roles.includes('VANGUARD') || roles.includes('WARDEN') || (ar.toughness || 0) >= 3;
  f.dmg = ar.damage || 2;
  const ccAbilities = new Set(), healAb = new Set(), shieldAb = new Set();
  for (const [slot, list] of Object.entries(m.abilities || {})) {
    for (const ab of list) for (const e of ab.effects || []) {
      const d = e.description || '';
      const attrs = (e.leveling || []).map(l => l.attribute || '').join(' | ');
      if ((/\bheal(?!th)/i.test(attrs) || RX.heal.test(d)) && !RX.healNeg.test(d) && !/reduced heal(?!th)/i.test(attrs)) healAb.add(slot);
      if ((/shield/i.test(attrs) || RX.shield.test(d)) && !RX.shieldNeg.test(d) && !/magic shield/i.test(attrs + d)) shieldAb.add(slot);
      if (/stun|root|fear|airborne|knock|disable|charm|taunt|sleep|suppress/i.test(attrs) || RX.cc.test(d)) ccAbilities.add(slot);
      if (RX.suppress.test(d)) f.suppress = true;
    }
  }
  apply(f, healAb, shieldAb, ccAbilities);
  return f;
}

// Data Dragon: resmi yetenek açıklamaları (metinden çıkarım)
function fromDDragon(c) {
  const f = emptyFeat();
  const tags = c.tags || [];
  f.roles = tags.map(t => t.toUpperCase());
  f.ap = c.info.magic / Math.max(1, c.info.magic + c.info.attack);
  f.burst = tags.includes('Assassin');
  f.aa = tags[0] === 'Marksman';
  f.tank = tags[0] === 'Tank' || c.info.defense >= 7;
  f.dmg = c.info.attack + c.info.magic >= 10 ? 3 : 2;
  const healAb = new Set(), shieldAb = new Set(), ccAb = new Set();
  const spells = [['P', c.passive?.description], ...(c.spells || []).map((s, i) => ['QWER'[i], `${s.description} ${s.tooltip}`])];
  for (const [slot, text] of spells) {
    const d = strip(text);
    if (RX.heal.test(d) && !RX.healNeg.test(d)) healAb.add(slot);
    if (RX.shield.test(d) && !RX.shieldNeg.test(d)) shieldAb.add(slot);
    if (RX.cc.test(d)) ccAb.add(slot);
    if (RX.suppress.test(d)) f.suppress = true;
  }
  apply(f, healAb, shieldAb, ccAb);
  return f;
}

function apply(f, healAb, shieldAb, ccAb) {
  const sum = set => [...set].reduce((s, k) => s + (SLOT_W[k] || 1), 0);
  f.heal = Math.min(1, sum(healAb) / 2.2);
  f.shield = Math.min(1, sum(shieldAb) / 2.2);
  f.cc = Math.min(1, sum(ccAb) / 2.5);
  f.src = { heal: [...healAb], shield: [...shieldAb], cc: [...ccAb] };
}

// İki kaynağı birleştir: Meraki yapısı + Riot'un güncel metni (hangisi bulduysa)
function merge(a, b) {
  if (!a) return b;
  if (!b) return a;
  const uni = (x, y) => [...new Set([...(x || []), ...(y || [])])];
  return {
    ...a,
    heal: Math.max(a.heal, b.heal * 0.8), shield: Math.max(a.shield, b.shield * 0.8), cc: Math.max(a.cc, b.cc * 0.8),
    suppress: a.suppress || b.suppress,
    src: { heal: uni(a.src.heal, b.src.heal), shield: uni(a.src.shield, b.src.shield), cc: uni(a.src.cc, b.src.cc) },
  };
}

async function loadChampFeatures({ base, version, getJSON, log }) {
  // Önbellek: aynı yama ve 3 günden yeni ise diskte olanı kullan
  try {
    const c = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
    if (c.version === version && Date.now() - c.at < CACHE_MAX_AGE) {
      log(`Şampiyon özellikleri önbellekten (${Object.keys(c.feats).length} şampiyon)`);
      return c.feats;
    }
  } catch { /* yok */ }

  const [full, meraki] = await Promise.all([
    getJSON(`${base}/data/en_US/championFull.json`),
    getJSON(MERAKI_URL).catch(e => { log('Meraki alınamadı, sadece Riot verisi kullanılacak:', e.message); return null; }),
  ]);
  const feats = {};
  let fromM = 0;
  for (const [id, c] of Object.entries(full.data)) {
    const m = meraki?.[id] || (meraki && Object.values(meraki).find(x => String(x.id) === c.key));
    if (m) fromM++;
    feats[id] = merge(m ? fromMeraki(m) : null, fromDDragon(c));
  }
  log(`Şampiyon özellikleri webten çıkarıldı: ${Object.keys(feats).length} şampiyon (${fromM} Meraki + Riot, geri kalanı sadece Riot)`);
  try { fs.writeFileSync(CACHE, JSON.stringify({ version, at: Date.now(), feats })); } catch { /* yazılamazsa sorun değil */ }
  return feats;
}

module.exports = { loadChampFeatures };
