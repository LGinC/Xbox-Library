import type { EditionComparison, EditionProduct } from "xbox-native";

function supports(product: EditionProduct, platforms: string[]) {
  return platforms.length > 0 && platforms.every(device => product.platforms.includes(device));
}

// Compare the directly listed products, not a guessed equivalence between titles,
// platforms, a season pass and its individual expansions, or different SKUs.
export function compareEditions(report: EditionComparison) {
  const catalog = new Map(report.products.map(p => [p.id, p]));
  const versions = report.versions.map(version => {
    const offer = catalog.get(version.id)!;
    const bundled = version.includes.length > 0;
    const platforms = offer.platforms.filter(p => p !== "Xbox Cloud Gaming");
    const items = bundled ? version.includes.flatMap(id => {
      const item = catalog.get(id);
      if (!item) return [];
      if (!supports(item, platforms) || (offer.owned && !item.owned)) return { ...item, owned: undefined };
      return item;
    }) : [offer];
    const games = items.filter(p => p.kind === "Game");
    const owned = items.reduce((n, p) => n + Number(p.owned === true), 0);
    const missing = items.filter(p => p.owned === false);
    const complete = version.complete && items.length === (bundled ? version.includes.length : 1);
    const known = complete && items.length === owned + missing.length;
    const compatible = known && platforms.length > 0;
    const pack = bundled && complete && items.every(p => p.kind === "Durable");
    return { offer, items, bundled, games, owned, missing, complete, known, compatible, platforms, pack };
  });
  const current = new Set(versions[0].complete ? versions[0].items.map(item => item.id) : []);
  const cards = versions.map(v => {
    const { offer, items, owned, missing, platforms } = v;
    const duplicate = offer.owned === true || v.known && owned === items.length;
    const compare = v.bundled && v.compatible && !duplicate && v.games.length <= 1 &&
      offer.owned === false && missing.length > 0;
    let separate: number | undefined;
    let upgrade: EditionProduct | undefined;
    if (compare) {
      separate = 0;
      for (const part of missing) {
        // Some games sell only a one-item Standard Edition, not the underlying game.
        let price = part.priceMinor;
        for (const other of versions) {
          if (other !== v && other.compatible && other.items.length === 1 && other.items[0].id === part.id &&
              supports(other.offer, platforms) && other.offer.priceMinor != null && (price == null || price > other.offer.priceMinor)) {
            price = other.offer.priceMinor;
          }
        }
        if (price == null || !Number.isSafeInteger(separate + price)) { separate = undefined; break; }
        separate += price;
      }
      if (v.games.length === 1 && v.games[0].owned && offer.priceMinor != null) {
        let best = Math.min(offer.priceMinor, separate ?? Infinity);
        for (const other of versions) {
          const pack = other.offer;
          if (other.pack && other.compatible && pack.owned === false && supports(pack, platforms) &&
              pack.priceMinor != null && pack.priceMinor < best && other.items.every(item => items.includes(item)) &&
              missing.every(item => other.items.includes(item))) {
            best = pack.priceMinor;
            upgrade = pack;
          }
        }
      }
    }
    const added = current.size && v.complete ? items.filter(item => !current.has(item.id)) : [];
    return { ...v, duplicate, compare, separate, upgrade, added };
  });
  return { cards, extras: report.extras.map(id => catalog.get(id)!) };
}
