'use strict';
// Maça göre eşya önerisi: rakip takımın şampiyon yeteneklerinden (webten, champdata.js) ve
// O ANKİ EŞYALARINDAN tehditleri çıkarır, meta build ile birleştirip her öneriye Türkçe gerekçe yazar.

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const pct = x => '%' + Math.round(x * 100);
const strip = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const damp = x => Math.pow(clamp(x, 0, 1), 1.5); // tek yetenekte küçük iyileşme/kalkan abartılmasın

// ── Eşya etiketleri (Riot'un güncel İngilizce açıklamalarından; her yamada kendini günceller) ──
function itemFlags(itEn, itTr) {
  const it = itEn || itTr;
  if (!it) return null;
  const tags = it.tags || [];
  const st = it.stats || {};
  const d = strip(it.description);
  const ap = tags.includes('SpellDamage');
  const ad = tags.includes('Damage') || tags.includes('CriticalStrike') || tags.includes('ArmorPenetration') || (tags.includes('AttackSpeed') && !ap);
  const antiheal = /Wounds/i.test(d);
  const antishield = /Shield Reaver|reduces? Shields/i.test(d);
  return {
    ap, ad, antiheal, antishield,
    armor: (st.FlatArmorMod || 0) > 0,
    mr: (st.FlatSpellBlockMod || 0) > 0 || tags.includes('SpellBlock'),
    health: (st.FlatHPPoolMod || 0) > 0,
    boots: tags.includes('Boots'),
    stasis: /Stasis/i.test(d),
    spellshield: /spell ?shield/i.test(d),
    cleanse: /Remove all crowd control/i.test(d),
    tenacity: tags.includes('Tenacity'),
    anticrit: /less damage from Critical/i.test(d),
    antiaa: /Reduce the Attack Speed|incoming damage from Attacks|Thorns/i.test(d),
    armorpen: tags.includes('ArmorPenetration') || /Giant Slayer|current Health/i.test(d),
    magicpen: tags.includes('MagicPenetration') || /reduces their Magic Resist/i.test(d),
    // Sahibine iyileşme/kalkan veren eşyalar (rakip eşyası olarak tehdit)
    heals: tags.includes('LifeSteal') || tags.includes('SpellVamp') || (!antiheal && /\bheal(s|ing)?\b|restores? [^.]{0,30}Health|Omnivamp|Life Steal/i.test(d)),
    shields: !antishield && /\b(gain|grant)s? [^.]{0,40}shield|shield (for|that)|Lifeline|Heal and Shield Power/i.test(d) && !/spell ?shield/i.test(d),
    crit: tags.includes('CriticalStrike'),
    lethal: tags.includes('ArmorPenetration') || tags.includes('MagicPenetration'),
    attackspeed: tags.includes('AttackSpeed'),
  };
}

function createAnalyzer(dd, { isFinal, isBoots, expandOwned, itemIcon }) {
  const flagCache = {};
  const F = id => (flagCache[id] ||= itemFlags(dd.itemsEn?.[id], dd.items[id]));
  const champ = id => dd.champs[id];
  const cname = id => champ(id)?.name || id;
  const feat = id => dd.feat?.[id] || null;
  const iname = id => dd.items[id]?.name || id;

  // Şampiyonun ne kastığını meta build'inden (yoksa webten gelen özelliklerden) çıkar
  function profile(champId, metaChamp) {
    let ap = 0, ad = 0, def = 0;
    if (metaChamp && metaChamp.games >= 10) {
      const top = Object.entries(metaChamp.items).sort((a, b) => b[1].n - a[1].n).slice(0, 7);
      for (const [id, e] of top) {
        const f = F(id); if (!f || f.boots) continue;
        const w = e.n / metaChamp.games;
        if (f.ap) ap += w;
        if (f.ad) ad += w;
        if (!f.ap && !f.ad && (f.armor || f.mr || f.health)) def += w;
        else if (f.armor || f.mr || f.health) def += w * 0.4;
      }
    }
    const fe = feat(champId);
    if (ap + ad === 0) { const r = fe ? fe.ap : 0.5; ap = r; ad = 1 - r; }
    const tanky = def / Math.max(0.01, ap + ad + def) > 0.35 || !!fe?.tank;
    return { ap: ap >= ad * 0.8, ad: ad >= ap * 0.8, tanky, main: ap > ad ? 'ap' : 'ad' };
  }

  // Bir takımın (rakip olarak) yarattığı tehditler — şampiyon yetenekleri + şu anki eşyaları
  function analyzeTeam(players) {
    if (!players.length) return null;
    const avgVal = players.reduce((s, p) => s + p.value, 0) / players.length;
    let wSum = 0, apSum = 0, armorSum = 0, mrSum = 0;
    const t = { heal: 0, shield: 0, cc: 0, suppress: 0, burst: 0, burstAp: 0, burstAd: 0, aa: 0, crit: 0, armorStack: 0, mrStack: 0 };
    // who[k] = [{ champ, why }] — gerekçede "Soraka (yetenek: Q, W, R)", "Jinx (Kanasusamış)" gibi yazılır
    const who = { heal: [], shield: [], cc: [], suppress: [], burst: [], aa: [], crit: [], tank: [], antiheal: [] };
    const perChamp = [];
    const slots = arr => arr.map(s => (s === 'P' ? 'pasif' : s)).join(', ');

    for (const p of players) {
      const c = champ(p.champ); if (!c) continue;
      const fe = feat(p.champ) || { heal: 0, shield: 0, cc: 0, ap: 0.5, src: {} };
      const w = clamp(1 + 0.15 * (p.k - p.d) + (p.value - avgVal) / 3000, 0.4, 2.5);
      const finals = p.items.filter(it => isFinal(it.id)).map(it => ({ id: it.id, f: F(it.id) })).filter(x => x.f);
      const ofType = k => finals.filter(x => x.f[k]);

      // Hasar tipi: şampiyonun doğası (1 birim) + her tamamlanmış saldırı eşyası (1.5 birim)
      let iap = 0, iad = 0;
      for (const x of finals) if (!x.f.boots) { if (x.f.ap) iap++; if (x.f.ad) iad++; }
      const n = iap + iad;
      const apR = (fe.ap + 1.5 * iap) / (1 + 1.5 * n);
      perChamp.push({ champ: p.champ, name: cname(p.champ), w, apR, k: p.k, d: p.d, a: p.a });
      wSum += w; apSum += w * apR;

      const add = (key, val, why) => { if (val > 0) who[key].push({ champ: p.champ, why, val }); };

      // İyileşme: yetenekler + iyileşme veren eşyalar
      const healItems = ofType('heals');
      const hAb = damp(fe.heal) * 0.55 * w, hIt = healItems.length * 0.2 * w;
      if (hAb + hIt > 0.08) {
        t.heal += hAb + hIt;
        add('heal', hAb + hIt, [fe.src?.heal?.length && hAb > 0.08 ? `yetenek: ${slots(fe.src.heal)}` : '', ...healItems.map(x => iname(x.id))].filter(Boolean).join(', '));
      }
      // Kalkan
      const shItems = ofType('shields');
      const sAb = damp(fe.shield) * 0.4 * w, sIt = shItems.length * 0.15 * w;
      if (sAb + sIt > 0.08) {
        t.shield += sAb + sIt;
        add('shield', sAb + sIt, [fe.src?.shield?.length && sAb > 0.08 ? `yetenek: ${slots(fe.src.shield)}` : '', ...shItems.map(x => iname(x.id))].filter(Boolean).join(', '));
      }
      // Kitle kontrolü / bastırma
      if (fe.cc >= 0.4) { t.cc += fe.cc * 0.22; add('cc', fe.cc, `yetenek: ${slots(fe.src.cc || [])}`); }
      if (fe.suppress) { t.suppress = Math.max(t.suppress, 0.7 * w); add('suppress', 1, 'bastırma'); }
      // Patlama: suikastçı/patlama rolü veya delme eşyası stackleyen
      const lethal = ofType('lethal').filter(x => !x.f.boots);
      const pen = lethal.length;
      if (fe.burst || pen >= 2) {
        const b = (fe.burst ? 0.4 : 0.2) * w + pen * 0.08;
        t.burst += b; if (apR > 0.5) t.burstAp += b; else t.burstAd += b;
        add('burst', b, [fe.burst ? '' : 'delme eşyaları', ...lethal.map(x => iname(x.id))].filter(Boolean).join(', '));
      }
      // Otomatik saldırı / kritik
      const asItems = ofType('attackspeed').length, crits = ofType('crit');
      if (fe.aa || asItems >= 2) { t.aa += (fe.aa ? 0.4 : 0.25) * w; add('aa', 1, asItems ? `${asItems} saldırı hızı eşyası` : ''); }
      if (crits.length) { t.crit += 0.25 * crits.length * w; add('crit', crits.length, crits.map(x => iname(x.id)).join(', ')); }
      // Tank / savunma eşyaları
      let ar = 0, mr = 0;
      for (const it of p.items) { const st = dd.items[it.id]?.stats || {}; ar += st.FlatArmorMod || 0; mr += st.FlatSpellBlockMod || 0; }
      armorSum += ar; mrSum += mr;
      if (fe.tank) { t.armorStack += 0.3; t.mrStack += 0.25; }
      if (fe.tank || ar + mr >= 120) add('tank', ar + mr, `${ar} zırh, ${mr} BD eşyadan`);
      // Rakibin elindeki Ağır Yaralar (benim iyileşme eşyalarımı zayıflatır)
      for (const x of ofType('antiheal')) add('antiheal', 1, iname(x.id));
    }
    t.armorStack = clamp(t.armorStack + armorSum / 350, 0, 1);
    t.mrStack = clamp(t.mrStack + mrSum / 350, 0, 1);
    for (const k of ['heal', 'shield', 'cc', 'suppress', 'burst', 'burstAp', 'burstAd', 'aa', 'crit']) t[k] = clamp(t[k], 0, 1);
    for (const k of Object.keys(who)) who[k].sort((a, b) => b.val - a.val);
    t.ap = wSum ? apSum / wSum : 0.5;
    t.ad = 1 - t.ap;
    perChamp.sort((a, b) => b.w - a.w);
    const fed = perChamp[0] && perChamp[0].w >= 1.35 ? perChamp[0] : null;
    const topAp = perChamp.filter(x => x.apR > 0.5)[0];
    const topAd = perChamp.filter(x => x.apR <= 0.5)[0];
    return { t, who, fed, topAp, topAd, armorSum, mrSum };
  }

  // "Soraka (yetenek: Q, W, R), Jinx (Kanasusamış)"
  const list = (arr, n = 3) => arr.slice(0, n).map(x => x.why ? `${cname(x.champ)} (${x.why})` : cname(x.champ)).join(', ');
  const names = (arr, n = 4) => arr.slice(0, n).map(x => cname(x.champ)).join(', ');

  // Arayüzde gösterilecek kısa rakip özeti
  function summary(enemy) {
    if (!enemy) return null;
    const { t, who, fed } = enemy;
    const chips = [];
    const add = (lvl, label, arr, text) => lvl >= 0.3 && arr.length && chips.push({ lvl: lvl >= 0.65 ? 'high' : 'mid', label, champs: list(arr, 4), text });
    add(t.heal, 'İyileşme', who.heal, 'Ağır Yaralar eşyası düşün');
    add(t.burst, 'Patlama hasarı', who.burst, 'Durağanlık / büyü kalkanı / can');
    add(Math.max(t.cc, t.suppress), 'Kitle kontrolü', [...who.suppress, ...who.cc.filter(x => !who.suppress.some(s => s.champ === x.champ))], 'Dayanıklılık / arınma');
    add(t.aa + t.crit * 0.5, 'Otomatik saldırı', [...who.crit, ...who.aa.filter(x => !who.crit.some(s => s.champ === x.champ))], 'Zırh, Donmuş Yürek, Randuin');
    add(t.shield, 'Kalkanlar', who.shield, 'Yılan Dişi / kalkan kırma');
    add(Math.max(t.armorStack, t.mrStack), 'Tank / savunma', who.tank, 'Zırh / büyü delme');
    if (who.antiheal.length) chips.push({ lvl: 'mid', label: 'Rakipte Ağır Yaralar', champs: list(who.antiheal), text: 'can çalma eşyaları zayıflar' });
    return {
      ap: Math.round(t.ap * 100), ad: Math.round(t.ad * 100), chips,
      fed: fed && { name: fed.name, champ: fed.champ, k: fed.k, d: fed.d, a: fed.a },
    };
  }

  // Bir oyuncu için maça göre öneriler
  function smart({ champId, metaChamp, metaRows, ownedIds, enemy, allies }) {
    if (!enemy) return [];
    const me = profile(champId, metaChamp);
    const owned = expandOwned(ownedIds);
    const ownedFinals = ownedIds.filter(id => isFinal(id) && !isBoots(id));
    const ownsBoots = [...owned].some(id => isBoots(id));
    const ownsAntiheal = ownedIds.some(id => F(id)?.antiheal);
    const allyAH = (allies || []).filter(p => p.champ !== champId).flatMap(p => p.items.filter(it => F(it.id)?.antiheal).map(it => `${cname(p.champ)} — ${iname(it.id)}`));
    const allyTanks = (allies || []).filter(p => feat(p.champ)?.tank).length;
    const hasMeta = metaChamp && metaChamp.games >= 30;
    const metaById = Object.fromEntries((metaRows || []).map(r => [r.id, r]));
    const coreIdx = new Map((metaRows || []).filter(r => r.core).map((r, i) => [r.id, i]));
    const { t, who, topAp, topAd } = enemy;
    const kda = x => x ? `${x.name} (${x.k}/${x.d}/${x.a})` : '';
    const early = ownedFinals.length === 0;

    const out = [];
    for (const id of Object.keys(dd.items)) {
      if (!isFinal(id) || owned.has(id)) continue;
      const f = F(id); if (!f) continue;
      if (f.boots && ownsBoots) continue;
      const m = metaById[id];
      const isEffect = f.antiheal || f.stasis || f.spellshield || f.cleanse || f.antishield;
      if (hasMeta && (!m || m.pick < 0.01) && !isEffect) continue;
      // Uyum: saldırı statı şampiyonunla uyuşmalı; saf savunma eşyası tank/dövüşçü, bot ya da arınma için
      const off = f.ap || f.ad;
      const fits = off ? ((f.ap && me.ap) || (f.ad && me.ad)) : (me.tanky || f.boots || f.cleanse);
      if (!fits) continue;

      let score = 0; const reasons = []; const chips = [];
      if (m) {
        score += m.pick * 1.2 + clamp((m.wr - 0.5) * 2, -0.1, 0.1);
        if (coreIdx.has(id)) score += 0.6 - 0.08 * coreIdx.get(id);
      }
      let bonus = 0;
      const B = (v, chip, text) => { if (v > 0.12) { bonus += v; chips.push(chip); reasons.push(text); } };

      if (f.antiheal && !ownsAntiheal) {
        let v = t.heal * 1.3; let extra = '';
        if (allyAH.length) { v *= 0.35; extra = ` Takımında zaten var (${allyAH[0]}), ikincisi şart değil.`; }
        B(v, 'Ağır Yaralar', `Rakipte iyileşme var: ${list(who.heal)}. Bu eşya iyileşmeyi %40 azaltır.${extra}`);
      }
      const defW = me.tanky ? 1 : 0.75;
      if (f.mr) B(Math.max(0, t.ap - 0.4) * 1.6 * defW + t.burstAp * 0.3, 'Büyü direnci',
        `Rakip hasarının ${pct(t.ap)} kadarı büyü (AP) hasarı (şampiyonlar + aldıkları eşyalar)${topAp ? `; en tehlikelisi ${kda(topAp)}` : ''}.`);
      if (f.armor) B(Math.max(0, t.ad - 0.4) * 1.6 * defW + t.burstAd * 0.3, 'Zırh',
        `Rakip hasarının ${pct(t.ad)} kadarı fiziksel (AD) hasar (şampiyonlar + aldıkları eşyalar)${topAd ? `; en tehlikelisi ${kda(topAd)}` : ''}.`);
      if (f.armorpen && me.ad) B(t.armorStack * 0.9, 'Zırh delme',
        `Rakip zırh kasıyor: toplam ~${enemy.armorSum} zırh eşyalardan${who.tank.length ? ` — ${list(who.tank, 2)}` : ''}.`);
      if (f.magicpen && me.ap) B(t.mrStack * 0.9, 'Büyü delme',
        `Rakip büyü direnci kasıyor: toplam ~${enemy.mrSum} BD eşyalardan${who.tank.length ? ` — ${list(who.tank, 2)}` : ''}.`);
      if (f.stasis || f.spellshield) B(t.burst * 0.9, f.stasis ? 'Durağanlık' : 'Büyü kalkanı',
        `Rakipte patlama hasarı var: ${list(who.burst)}. ${f.stasis ? 'Durağanlıkla kombolarını boşa çıkarırsın' : 'Büyü kalkanı ilk yeteneklerini emer'}.`);
      if (f.cleanse) B(t.suppress * 1.1 + t.cc * 0.35, 'Arınma',
        who.suppress.length ? `${names(who.suppress)} bastırma kullanıyor; bu eşya kitle kontrolünü kaldırır.` : `Rakip çok kitle kontrollü: ${list(who.cc)}. Aktifle CC'den kurtulursun.`);
      if (f.tenacity && !f.cleanse) B(t.cc * 0.7, 'Dayanıklılık', `Rakipte kitle kontrolü yoğun: ${list(who.cc)}. Dayanıklılık CC sürelerini kısaltır.`);
      if (f.antishield) B(t.shield * 0.9, 'Kalkan kırma', `Rakipte kalkan var: ${list(who.shield)}. Bu eşya kalkanları azaltır.`);
      if (f.anticrit) B(t.crit * 1.0 + t.aa * 0.2, 'Kritik azaltma', `Rakip kritik kasıyor: ${list(who.crit.length ? who.crit : who.aa)}.`);
      if (f.antiaa && !f.anticrit) B(t.aa * 0.7, 'Saldırı hızı/AA', `Rakip otomatik saldırıya dayanıyor: ${list(who.aa)}.`);
      if (me.tanky && !allyTanks && !off && (f.armor || f.mr || f.health)) B(0.25, 'Ön saf', 'Takımında tank yok; ön safı sen tutacaksın.');
      bonus = Math.min(bonus, 1.3); // birden çok tehdit üst üste binse de meta tamamen ezilmesin
      if (early && !f.boots) bonus *= 0.35; // ilk tam eşyada meta çekirdeği öncelikli

      // Rakipte Ağır Yaralar varsa can çalma/iyileşme eşyaları daha az değerli
      if (F(id).heals && who.antiheal.length && !isEffect) {
        score -= 0.2; reasons.push(`Not: rakipte Ağır Yaralar var (${list(who.antiheal, 2)}), bu eşyanın iyileştirmesi azalır.`);
      }
      score += bonus;
      if (score < 0.15) continue;
      if (m) reasons.push(`Yüksek eloda bu şampiyonda %${Math.round(m.pick * 100)} alınıyor, %${Math.round(m.wr * 100)} kazanıyor${coreIdx.has(id) ? ' (çekirdek build)' : ''}.`);
      else reasons.push('Bu şampiyonda pek alınmıyor ama bu maça özel bir karşı eşya.');
      if (early && coreIdx.get(id) === 0) reasons.unshift('İlk tam eşyan: güç artışı için meta çekirdeğiyle başla.');
      out.push({
        id, name: dd.items[id].name, icon: itemIcon(id), cost: dd.items[id].gold.total,
        score: Math.round(score * 100) / 100, counter: bonus > 0.12, chips, reasons, boots: f.boots,
      });
    }
    out.sort((a, b) => b.score - a.score);
    const res = []; let b = 0, ah = 0;
    for (const r of out) {
      if (r.boots && b++) continue;
      if (F(r.id).antiheal && ah++) continue;
      res.push(r); if (res.length >= 6) break;
    }
    return res;
  }

  return { analyzeTeam, summary, smart, profile, flags: F };
}

module.exports = { createAnalyzer };
