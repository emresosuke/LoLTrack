'use strict';
// LoL Tab — oyun sırasında telefondan izlenen tab ekranı + güncel meta build önerileri.
// Bağımlılık yok: Node 18+ yeterli.

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');

loadEnv(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT) || 3000;
const RIOT_API_KEY = (process.env.RIOT_API_KEY || '').trim();
const PLATFORM = (process.env.PLATFORM || 'tr1').toLowerCase();
const LANG = process.env.DDRAGON_LANG || 'tr_TR';
const MOCK = process.env.MOCK === '1';
const RATE_MS = Number(process.env.RIOT_RATE_MS) || 1250; // geliştirici anahtarı: 100 istek / 2 dk
const TIERS = (process.env.TIERS || 'challenger,grandmaster,master').split(',').map(s => s.trim());
const REGION = {
  tr1: 'europe', euw1: 'europe', eun1: 'europe', ru: 'europe', me1: 'europe',
  na1: 'americas', br1: 'americas', la1: 'americas', la2: 'americas',
  kr: 'asia', jp1: 'asia', oc1: 'sea', sg2: 'sea', tw2: 'sea', vn2: 'sea',
}[PLATFORM] || 'europe';
const { createAnalyzer } = require('./analysis');
const { loadChampFeatures } = require('./champdata');
const META_FILE = path.join(__dirname, 'meta-data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ───────────────────────── yardımcılar ─────────────────────────
function loadEnv(file) {
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* .env yoksa sorun değil */ }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const patchOf = v => String(v || '').split('.').slice(0, 2).join('.');
const log = (...a) => console.log(new Date().toLocaleTimeString('tr-TR'), ...a);

async function getJSON(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) { const e = new Error(`HTTP ${res.status} ${url}`); e.status = res.status; e.res = res; throw e; }
  return res.json();
}

// ───────────────────────── Data Dragon (resmi statik veri) ─────────────────────────
const dd = { version: null, patch: null, base: null, items: {}, itemsEn: {}, champs: {}, champByKey: {}, runes: {}, ready: false };

async function loadDDragon() {
  const versions = await getJSON('https://ddragon.leagueoflegends.com/api/versions.json');
  const v = versions[0];
  const base = `https://ddragon.leagueoflegends.com/cdn/${v}`;
  const [items, champs, runes, itemsEn] = await Promise.all([
    getJSON(`${base}/data/${LANG}/item.json`),
    getJSON(`${base}/data/${LANG}/champion.json`),
    getJSON(`${base}/data/${LANG}/runesReforged.json`),
    LANG === 'en_US' ? null : getJSON(`${base}/data/en_US/item.json`), // efekt tespiti için İngilizce açıklamalar
  ]);
  dd.version = v; dd.patch = patchOf(v); dd.base = base;
  dd.items = items.data;
  dd.itemsEn = (itemsEn || items).data;
  analyzer = createAnalyzer(dd, { isFinal, isBoots, expandOwned, itemIcon });
  dd.champs = champs.data;
  dd.champByKey = {};
  for (const c of Object.values(champs.data)) dd.champByKey[c.key] = c.id;
  dd.runes = {};
  for (const tree of runes) {
    dd.runes[tree.id] = { name: tree.name, icon: tree.icon };
    for (const slot of tree.slots) for (const r of slot.runes) dd.runes[r.id] = { name: r.name, icon: r.icon };
  }
  // Şampiyon yetenek özellikleri (iyileşme/kalkan/CC...) webten: Meraki + Riot championFull
  try { dd.feat = await loadChampFeatures({ base, version: v, getJSON, log }); }
  catch (e) { log('Şampiyon özellikleri alınamadı:', e.message); dd.feat ||= {}; }
  dd.ready = true;
  log(`Data Dragon yüklendi: ${v} (yama ${dd.patch}), ${Object.keys(dd.champs).length} şampiyon`);
}

const onSR = it => it && it.maps && it.maps['11'] && it.gold && it.gold.purchasable !== false && !it.requiredChampion && !it.requiredAlly;
function isBoots(id) {
  const it = dd.items[id];
  return !!(it && (it.tags || []).includes('Boots') && (it.from || []).length > 0);
}
// "Tamamlanmış" eşya: SR'de satılan, daha üst eşyaya dönüşmeyen (ya da 2. kademe bot) eşyalar.
function isFinal(id) {
  const it = dd.items[id];
  if (!onSR(it) || Number(id) >= 10000) return false; // 32xxxx/66xxxx = ARAM/mod kopyaları
  if (isBoots(id)) return true;
  const tags = it.tags || [];
  if (tags.includes('Consumable') || tags.includes('Trinket')) return false;
  if (it.gold.total < 1500) return false;
  const into = (it.into || []).filter(x => onSR(dd.items[x]));
  return into.length === 0;
}
// Sahip olunan eşyalar + onların tüm alt parçaları (3. kademe bot → 2. kademe sayılır vb.)
function expandOwned(ids) {
  const out = new Set();
  const walk = id => { id = String(id); if (out.has(id)) return; out.add(id); for (const f of (dd.items[id]?.from || [])) walk(f); };
  ids.forEach(walk);
  return out;
}
const itemIcon = id => `${dd.base}/img/item/${id}.png`;
const champIcon = id => dd.champs[id] ? `${dd.base}/img/champion/${dd.champs[id].image.full}` : '';
let analyzer = null;
const runeIcon = id => dd.runes[id] ? `https://ddragon.leagueoflegends.com/cdn/img/${dd.runes[id].icon}` : '';

// ───────────────────────── Meta veritabanı ─────────────────────────
let meta = { patch: null, seen: [], champs: {} };
let seenSet = new Set();
let metaDirty = false;

function loadMeta() {
  try {
    const m = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
    if (m.patch === dd.patch) { meta = m; seenSet = new Set(m.seen); log(`Meta yüklendi: ${m.seen.length} maç (yama ${m.patch})`); return; }
    log(`Kayıtlı meta eski yamaya ait (${m.patch}), sıfırlanıyor.`);
  } catch { /* ilk çalıştırma */ }
  meta = { patch: dd.patch, seen: [], champs: {} };
  seenSet = new Set();
}
function saveMeta() {
  if (!metaDirty || MOCK) return; // MOCK'taki sahte metayı diske yazma
  meta.seen = [...seenSet];
  fs.writeFileSync(META_FILE, JSON.stringify(meta));
  metaDirty = false;
}
setInterval(saveMeta, 30_000).unref();

function champEntry(id) {
  return meta.champs[id] ||= { games: 0, wins: 0, items: {}, keystones: {}, secondary: {}, first: {} };
}
const bump = (obj, key, win, pos) => {
  const e = obj[key] ||= { n: 0, w: 0, pos: 0, pn: 0 };
  e.n++; if (win) e.w++;
  if (pos != null) { e.pos += pos; e.pn++; }
};

function ingestMatch(match, timeline) {
  const info = match.info;
  // Timeline'dan her oyuncunun tamamlanmış eşya satın alma sırası
  const order = {};
  if (timeline) {
    for (const fr of timeline.info.frames) for (const ev of fr.events) {
      const pid = ev.participantId;
      if (ev.type === 'ITEM_PURCHASED' && isFinal(ev.itemId)) (order[pid] ||= []).push(String(ev.itemId));
      else if (ev.type === 'ITEM_UNDO' && ev.beforeId && isFinal(ev.beforeId)) {
        const list = order[pid] || []; const i = list.lastIndexOf(String(ev.beforeId)); if (i >= 0) list.splice(i, 1);
      }
    }
  }
  for (const p of info.participants) {
    const champ = dd.champByKey[String(p.championId)] || p.championName;
    if (!champ) continue;
    const c = champEntry(champ);
    c.games++; if (p.win) c.wins++;
    let list = order[p.participantId];
    if (!list) list = [0, 1, 2, 3, 4, 5].map(i => String(p['item' + i])).filter(isFinal);
    list = [...new Set(list)];
    list.forEach((id, i) => bump(c.items, id, p.win, timeline ? i : null));
    if (list[0]) bump(c.first, list[0], p.win);
    const ks = p.perks?.styles?.[0]?.selections?.[0]?.perk;
    const sec = p.perks?.styles?.[1]?.style;
    if (ks) bump(c.keystones, ks, p.win);
    if (sec) bump(c.secondary, sec, p.win);
  }
  metaDirty = true;
}

// ctx = { enemy, allies }: maç içindeyken rakip/takım analizine göre akıllı öneri de üretir
function recommend(champ, ownedIds = [], ctx = null) {
  const c = meta.champs[champ];
  const withSmart = (r, rows = []) => {
    if (!ctx) return r;
    const smart = analyzer.smart({ champId: champ, metaChamp: c, metaRows: rows, ownedIds, enemy: ctx.enemy, allies: ctx.allies });
    return { ...r, smart, next: smart[0] || r.next };
  };
  if (!c || c.games < 3) return withSmart({ games: c?.games || 0, build: [], situational: [], next: null });
  const owned = expandOwned(ownedIds);
  const rows = Object.entries(c.items).map(([id, e]) => ({
    id, name: dd.items[id]?.name || id, icon: itemIcon(id), cost: dd.items[id]?.gold?.total || 0,
    boots: isBoots(id), pick: e.n / c.games, wr: e.w / e.n, avgPos: e.pn ? e.pos / e.pn : 9, n: e.n,
  })).filter(r => dd.items[r.id] && r.n >= 2).sort((a, b) => b.pick - a.pick);

  // Çekirdek build: en çok alınan bot + en çok alınan 5 eşya, satın alma sırasına göre
  const boots = rows.find(r => r.boots && r.pick >= 0.15);
  const core = rows.filter(r => !r.boots).slice(0, 5);
  if (boots) core.push(boots);
  core.sort((a, b) => a.avgPos - b.avgPos);
  const coreIds = new Set(core.map(r => r.id));
  const metaRows = [...core.map(r => ({ ...r, core: true })), ...rows.filter(r => !coreIds.has(r.id))];
  const situational = rows.filter(r => !coreIds.has(r.id) && !r.boots).slice(0, 6);
  const mark = r => ({ ...r, owned: owned.has(r.id) });
  const build = core.map(mark);
  const next = build.find(r => !r.owned) || situational.map(mark).find(r => !r.owned) || null;

  const top = obj => {
    const [id, e] = Object.entries(obj || {}).sort((a, b) => b[1].n - a[1].n)[0] || [];
    return id ? { id, name: dd.runes[id]?.name || id, icon: runeIcon(id), pick: e.n / c.games, wr: e.w / e.n } : null;
  };
  return withSmart({
    games: c.games, wr: c.wins / c.games, build, situational: situational.map(mark), next,
    keystone: top(c.keystones), secondary: top(c.secondary),
  }, metaRows);
}

// ───────────────────────── Riot API tarayıcı (yüksek elo maçları) ─────────────────────────
const crawler = { status: RIOT_API_KEY ? 'başlıyor' : 'kapalı (RIOT_API_KEY yok)', matches: 0, lastError: null, queue: [] };
let lastCall = 0;

async function riot(url) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const wait = lastCall + RATE_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const res = await fetch(url, { headers: { 'X-Riot-Token': RIOT_API_KEY } });
    if (res.status === 429) {
      const ra = Number(res.headers.get('retry-after')) || 10;
      crawler.status = `hız sınırı, ${ra} sn bekleniyor`;
      await sleep(ra * 1000);
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      const e = new Error('API anahtarı geçersiz ya da süresi dolmuş (geliştirici anahtarları 24 saatte bir yenilenir)');
      e.fatal = true; throw e;
    }
    if (res.status >= 500) { await sleep(3000); continue; }
    if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
    return res.json();
  }
  throw new Error('Riot API art arda başarısız');
}

async function refillPlayers() {
  const p = `https://${PLATFORM}.api.riotgames.com/lol/league/v4`;
  const urls = {
    challenger: `${p}/challengerleagues/by-queue/RANKED_SOLO_5x5`,
    grandmaster: `${p}/grandmasterleagues/by-queue/RANKED_SOLO_5x5`,
    master: `${p}/masterleagues/by-queue/RANKED_SOLO_5x5`,
  };
  const list = [];
  for (const t of TIERS) if (urls[t]) {
    const league = await riot(urls[t]);
    for (const e of league.entries || []) if (e.puuid) list.push(e.puuid);
  }
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  crawler.queue = list;
  log(`Tarayıcı: ${list.length} yüksek elo oyuncu sıraya alındı (${TIERS.join(', ')})`);
}

async function crawlLoop() {
  if (!RIOT_API_KEY) return;
  const m = `https://${REGION}.api.riotgames.com/lol/match/v5/matches`;
  while (true) {
    try {
      if (!crawler.queue.length) await refillPlayers();
      const puuid = crawler.queue.shift();
      if (!puuid) { await sleep(60_000); continue; }
      crawler.status = 'maçlar taranıyor';
      const ids = await riot(`${m}/by-puuid/${puuid}/ids?queue=420&type=ranked&count=10`);
      for (const id of ids) {
        if (seenSet.has(id)) continue;
        const match = await riot(`${m}/${id}`);
        seenSet.add(id);
        if (patchOf(match.info.gameVersion) !== dd.patch) break; // eski yama → bu oyuncunun geri kalanı da eski
        if (match.info.gameDuration < 900) continue; // erken surrender / remake
        let timeline = null;
        try { timeline = await riot(`${m}/${id}/timeline`); } catch { /* sırasız devam */ }
        ingestMatch(match, timeline);
      }
      crawler.lastError = null;
    } catch (e) {
      crawler.lastError = e.message;
      log('Tarayıcı hatası:', e.message);
      if (e.fatal) { crawler.status = 'durdu: ' + e.message; saveMeta(); return; }
      await sleep(5000);
    }
  }
}

// ───────────────────────── Live Client Data API (oyun istemcisi, 127.0.0.1:2999) ─────────────────────────
const insecureAgent = new https.Agent({ rejectUnauthorized: false }); // istemci kendinden imzalı sertifika kullanır
let live = null;
let lastLiveAt = 0;

function fetchLive() {
  return new Promise(resolve => {
    const req = https.get('https://127.0.0.1:2999/liveclientdata/allgamedata', { agent: insecureAgent, timeout: 1500 }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null);
        try { const j = JSON.parse(body); resolve(j.allPlayers ? j : null); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

async function pollLive() {
  while (true) {
    const data = MOCK ? mockLive() : await fetchLive();
    if (data) { live = data; lastLiveAt = Date.now(); }
    else if (Date.now() - lastLiveAt > 5000) live = null;
    await sleep(1500);
  }
}

const champFromRaw = p => {
  const raw = (p.rawChampionName || '').replace('game_character_displayname_', '');
  if (dd.champs[raw]) return raw;
  const byName = Object.values(dd.champs).find(c => c.name === p.championName);
  return byName ? byName.id : raw;
};

function buildState() {
  const base = {
    patch: dd.patch, version: dd.version, mock: MOCK,
    crawler: {
      status: crawler.status, error: crawler.lastError, champs: Object.keys(meta.champs).length,
      matches: Math.round(Object.values(meta.champs).reduce((s, c) => s + c.games, 0) / 10),
    },
  };
  if (!dd.ready) return { ...base, status: 'loading' };
  if (!live) return { ...base, status: 'nogame' };

  const meName = live.activePlayer?.riotId || live.activePlayer?.summonerName;
  const teams = { ORDER: [], CHAOS: [] };
  for (const p of live.allPlayers) {
    const champ = champFromRaw(p);
    const items = (p.items || []).map(i => ({ id: String(i.itemID), slot: i.slot, name: i.displayName, icon: itemIcon(i.itemID), count: i.count }));
    const owned = items.filter(i => i.slot !== 6).map(i => i.id);
    const value = items.reduce((s, i) => s + (dd.items[i.id]?.gold?.total || 0) * (i.count || 1), 0);
    const isMe = !!meName && (p.riotId === meName || p.summonerName === meName);
    (teams[p.team] ||= []).push({
      champ, champName: p.championName, icon: champIcon(champ), riotId: p.riotId || p.summonerName,
      level: p.level, k: p.scores?.kills || 0, d: p.scores?.deaths || 0, a: p.scores?.assists || 0,
      cs: p.scores?.creepScore || 0, ward: Math.round(p.scores?.wardScore || 0),
      dead: p.isDead, respawn: Math.ceil(p.respawnTimer || 0), position: p.position || '',
      spells: [p.summonerSpells?.summonerSpellOne?.displayName, p.summonerSpells?.summonerSpellTwo?.displayName].filter(Boolean),
      items, value, isMe, owned,
    });
  }
  // Her takım için: rakibin tehdit analizi → oyuncu başına maça göre öneri
  const threat = { ORDER: analyzer.analyzeTeam(teams.CHAOS), CHAOS: analyzer.analyzeTeam(teams.ORDER) };
  for (const [k, list] of Object.entries(teams)) for (const p of list) {
    p.rec = recommend(p.champ, p.owned, { enemy: threat[k], allies: list });
    delete p.owned;
  }
  const me = Object.values(teams).flat().find(p => p.isMe) || null;
  const sum = (t, k) => t.reduce((s, p) => s + p[k], 0);
  return {
    ...base, status: 'ingame',
    game: { time: Math.floor(live.gameData?.gameTime || 0), mode: live.gameData?.gameMode },
    me: me && { ...me, gold: Math.floor(live.activePlayer?.currentGold || 0) },
    myTeam: me ? (teams.ORDER.includes(me) ? 'ORDER' : 'CHAOS') : 'ORDER',
    teams: Object.fromEntries(Object.entries(teams).map(([k, t]) => [k, {
      players: t, kills: sum(t, 'k'), value: sum(t, 'value'),
      enemySummary: analyzer.summary(threat[k]), // bu takımın karşısındaki rakibin özeti
    }])),
  };
}

// ───────────────────────── MOCK (oyun olmadan test) ─────────────────────────
let mockStart = Date.now();
let mockPlayers = null;
function mockLive() {
  if (!dd.ready) return null;
  const champs = ['Ahri', 'LeeSin', 'Jinx', 'Thresh', 'Garen', 'Zed', 'Viego', 'Kaisa', 'Lulu', 'Darius'];
  const pos = ['MIDDLE', 'JUNGLE', 'BOTTOM', 'UTILITY', 'TOP'];
  const finals = Object.keys(dd.items).filter(id => isFinal(id) && !isBoots(id));
  const boots = Object.keys(dd.items).filter(isBoots);
  // Şampiyon sınıfına uyan eşyalar (sahte meta gerçekçi görünsün)
  const fitting = c => {
    const ch = dd.champs[c]; const ap = ch.info.magic > ch.info.attack; const tank = ch.tags[0] === 'Tank' || ch.tags[0] === 'Fighter';
    return finals.filter(id => { const f = analyzer.flags(id); return ap ? f.ap : (f.ad && (!tank || f.health || f.armor || Math.random() < 0.5)); });
  };
  if (!Object.keys(meta.champs).length) {
    // Arayüzü test etmek için sahte meta
    for (const c of champs) {
      const e = champEntry(c); e.games = 400; e.wins = 205;
      fitting(c).sort(() => Math.random() - 0.5).slice(0, 10).forEach((id, i) => (e.items[id] = { n: 300 - i * 25, w: 150 - i * 10, pos: (i + 1) * (300 - i * 25), pn: 300 - i * 25 }));
      e.items[boots[0]] = { n: 330, w: 170, pos: 330 * 1.5, pn: 330 };
      e.keystones['8112'] = { n: 300, w: 160 }; e.secondary['8300'] = { n: 250, w: 130 };
    }
  }
  const t = (Date.now() - mockStart) / 1000 + 900;
  mockPlayers ||= champs.map((c, i) => ({
    championName: dd.champs[c]?.name || c, rawChampionName: 'game_character_displayname_' + c,
    riotId: `Oyuncu${i + 1}#TR1`, team: i < 5 ? 'ORDER' : 'CHAOS', position: pos[i % 5], level: 11,
    scores: { kills: (i * 3) % 7, deaths: (i * 2) % 5, assists: (i * 5) % 9, creepScore: 120 + i * 7, wardScore: 8 + i },
    summonerSpells: { summonerSpellOne: { displayName: 'Sıçrama' }, summonerSpellTwo: { displayName: i % 5 === 1 ? 'Çarp' : 'Tutuştur' } },
    items: [
      { itemID: Number(boots[i % boots.length]), slot: 0, displayName: '', count: 1 },
      ...fitting(c).slice(i % 3, i % 3 + (i % 2) + 1).map((id, j) => ({ itemID: Number(id), slot: 1 + j, displayName: '', count: 1 })),
      { itemID: 3340, slot: 6, displayName: 'Gizli Totem', count: 1 },
    ],
    isDead: i === 7, respawnTimer: i === 7 ? 23 : 0,
  }));
  return {
    activePlayer: { riotId: 'Oyuncu1#TR1', currentGold: 1250 + Math.floor((t % 60) * 20) },
    allPlayers: mockPlayers,
    gameData: { gameTime: t, gameMode: 'CLASSIC' },
  };
}

// ───────────────────────── HTTP sunucu ─────────────────────────
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/state') {
    let body;
    try { body = JSON.stringify(buildState()); } catch (e) { res.writeHead(500); return res.end(e.message); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(body);
  }
  if (url.pathname === '/api/champ') {
    const id = url.searchParams.get('id');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ champ: id, name: dd.champs[id]?.name, icon: champIcon(id), rec: recommend(id) }));
  }
  if (url.pathname === '/api/champs') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(Object.values(dd.champs).map(c => ({ id: c.id, name: c.name, icon: champIcon(c.id), games: meta.champs[c.id]?.games || 0 }))));
  }
  const file = path.join(PUBLIC_DIR, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Bulunamadı'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
}

(async () => {
  for (let i = 0; ; i++) {
    try { await loadDDragon(); break; } catch (e) { log('Data Dragon yüklenemedi, tekrar denenecek:', e.message); await sleep(Math.min(30_000, 2000 * (i + 1))); }
  }
  loadMeta();
  server.listen(PORT, '0.0.0.0', () => {
    log(`Hazır! Bilgisayarda: http://localhost:${PORT}`);
    for (const ip of lanAddresses()) log(`Telefondan (aynı Wi-Fi): http://${ip}:${PORT}`);
    if (MOCK) log('MOCK modu açık: sahte maç verisi gösteriliyor.');
    if (!RIOT_API_KEY) log('Uyarı: RIOT_API_KEY yok → meta build verisi toplanmaz (tab ekranı yine çalışır).');
  });
  pollLive();
  crawlLoop();
  // Yama değişirse Data Dragon'u yenile ve metayı sıfırla
  setInterval(async () => {
    try {
      const v = (await getJSON('https://ddragon.leagueoflegends.com/api/versions.json'))[0];
      if (v !== dd.version) { await loadDDragon(); saveMeta(); loadMeta(); }
    } catch { /* sonra tekrar */ }
  }, 3 * 3600_000).unref();
})();

process.on('SIGINT', () => { saveMeta(); process.exit(0); });
process.on('SIGTERM', () => { saveMeta(); process.exit(0); });
