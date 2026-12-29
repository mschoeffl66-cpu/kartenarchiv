// Übersetzt Scryfall-Karten in das Datenformat der App.
import { image } from './scryfall.js';
export const FORMATS = { commander: 'Commander', standard: 'Standard', pioneer: 'Pioneer', modern: 'Modern', legacy: 'Legacy', vintage: 'Vintage', pauper: 'Pauper', free: 'Freies Format' };
export const priceFields = c => ({ eur: c.prices?.eur ?? null, eurFoil: c.prices?.eur_foil ?? null, cmId: c.cardmarket_id ?? null, cmUrl: c.purchase_uris?.cardmarket ?? null, priceAt: Date.now() });
const text = c => c.oracle_text ?? c.card_faces?.map(f => f.oracle_text).join('\n') ?? '';
export const metaFields = c => ({
  type: c.type_line ?? c.card_faces?.[0]?.type_line ?? '', colors: c.color_identity ?? [], cmc: c.cmc ?? c.card_faces?.[0]?.cmc ?? 0,
  art: image(c, 'art_crop'), artist: c.artist ?? c.card_faces?.[0]?.artist ?? '',
  legal: Object.fromEntries(Object.keys(FORMATS).filter(f => c.legalities?.[f]).map(f => [f, c.legalities[f]])),
  any: /^Basic /.test(c.type_line ?? '') || /A deck can have (any number of|up to \w+) cards named/i.test(text(c)),
});
export const toItem = (c, o) => ({
  id: c.id, oracle: c.oracle_id ?? c.card_faces?.[0]?.oracle_id, name: c.name, set: c.set, setName: c.set_name, nr: c.collector_number, rarity: c.rarity,
  finishes: c.finishes, img: image(c), thumb: image(c, 'small'), ...metaFields(c), ...priceFields(c), ...o,
});
