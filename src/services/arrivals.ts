import { Catalog } from "xbox-native";

export function arrivalsCatalog(token: number, force: boolean) {
  return Catalog.arrivals(token, force, titles => {
    const order = titles.map((_, i) => i).sort((a, b) => titles[a].localeCompare(titles[b]));
    const ranks = new Array<number>(order.length);
    order.forEach((index, rank) => { ranks[index] = rank; });
    return ranks;
  });
}

export function cachedArrivals() {
  return Catalog.cachedArrivals();
}

export function arrivalDays(date: number, now = Date.now()) {
  return Math.max(0, Math.ceil((date - now) / 86400000));
}
