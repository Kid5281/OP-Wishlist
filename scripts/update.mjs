// Daily price updater for the One Piece wishlist.
// Pulls TCGplayer's One Piece catalog and prices from TCGCSV (a free daily mirror),
// writes data/cards.json (all cards + today's prices) and appends to
// data/history/<setId>.json (one price point per card per day the price changed).

import { mkdir, readFile, writeFile } from 'node:fs/promises';

const BASE = process.env.TCGCSV_BASE || 'https://tcgcsv.com/tcgplayer';
const CATEGORY = 68; // One Piece Card Game on TCGplayer
const UA = 'op-wishlist/1.0 (personal wishlist; runs once a day)';
const today = new Date().toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(path) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(BASE + path, { headers: { 'User-Agent': UA } });
      if (res.ok) return await res.json();
      console.warn(`${path} -> HTTP ${res.status}`);
    } catch (e) {
      console.warn(`${path} -> ${e.message}`);
    }
    await sleep(2000 * attempt);
  }
  throw new Error(`Could not load ${path}`);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

const round = v => (typeof v === 'number' && isFinite(v) ? Math.round(v * 100) / 100 : null);

// Pick one price row per product: prefer "Normal", then whatever has a market price.
function pickPrice(rows) {
  if (!rows?.length) return null;
  const score = r => (r.marketPrice != null ? 2 : 0) + (r.subTypeName === 'Normal' ? 1 : 0);
  return [...rows].sort((a, b) => score(b) - score(a))[0];
}

const groups = (await get(`/${CATEGORY}/groups`)).results || [];
console.log(`${groups.length} sets`);

const sets = [];
const cards = [];
await mkdir('data/history', { recursive: true });

for (const g of groups) {
  let products, prices;
  try {
    products = (await get(`/${CATEGORY}/${g.groupId}/products`)).results || [];
    await sleep(150);
    prices = (await get(`/${CATEGORY}/${g.groupId}/prices`)).results || [];
    await sleep(150);
  } catch (e) {
    console.warn(`Skipping ${g.name}: ${e.message}`);
    continue;
  }

  const priceRows = new Map();
  for (const p of prices) {
    if (!priceRows.has(p.productId)) priceRows.set(p.productId, []);
    priceRows.get(p.productId).push(p);
  }

  const histFile = `data/history/${g.groupId}.json`;
  const hist = await readJson(histFile, {});
  let count = 0;

  for (const p of products) {
    const ext = Object.fromEntries((p.extendedData || []).map(e => [e.name, e.value]));
    if (!ext.Number) continue; // sealed product, not a single card
    const pr = pickPrice(priceRows.get(p.productId));
    const market = round(pr?.marketPrice);
    const low = round(pr?.lowPrice);
    const price = market ?? low;

    cards.push({
      id: p.productId,
      n: p.name,
      no: ext.Number,
      r: ext.Rarity || '',
      c: ext.Color || '',
      t: ext.CardType || ext['Card Type'] || '',
      s: g.abbreviation || g.name,
      g: g.groupId,
      img: p.imageUrl || '',
      u: p.url || '',
      m: market,
      l: low,
    });
    count++;

    if (price != null) {
      const arr = (hist[p.productId] ||= []);
      const last = arr[arr.length - 1];
      if (last && last[0] === today) last[1] = price;
      else if (!last || last[1] !== price) arr.push([today, price]);
    }
  }

  if (count) {
    sets.push({ id: g.groupId, name: g.name, abbr: g.abbreviation || '', date: (g.publishedOn || '').slice(0, 10) });
    await writeFile(histFile, JSON.stringify(hist));
  }
}

if (!cards.length) throw new Error('No cards found; leaving existing data alone.');

sets.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
await writeFile('data/cards.json', JSON.stringify({ updated: today, sets, cards }));
console.log(`Saved ${cards.length} cards from ${sets.length} sets for ${today}`);
