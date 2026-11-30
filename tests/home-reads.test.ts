import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What Home asks the database for, and how often.
 *
 * MEASURED against production, 2026-11-22: Home took 0.65-1.27 s to first byte while /beer,
 * /store and /map were all 0.27-0.53 s. The database had already been moved to Frankfurt, so
 * this was not distance -- it was what Home asked for:
 *
 *  - the favourites' offers, 0.31 s and 260 KB, read per request though `offers_feed` is public
 *    (`select to anon using (true)`) and the rows depend only on WHICH BEERS were asked about;
 *  - the group offers, 0.42 s, the same, and the slowest of its seven reads;
 *  - the watchlist, awaited on its own BEFORE the parallel batch, so everybody paid a serial
 *    round trip for a list that most people have nothing in.
 *
 * Asserted on the source rather than on a stopwatch. A timing test here would run on whatever
 * hardware is free -- on the machine this was written on, a warm /store measured 1348 ms one
 * minute and 290 ms the next -- so it would have to be so loose that a threefold regression
 * would still pass it. What actually matters is structural and does not drift: these reads are
 * shared, and nothing is awaited that nothing is waiting for.
 */
const offers = readFileSync(join(import.meta.dirname, "..", "src", "lib", "offers.ts"), "utf8");
const home = readFileSync(join(import.meta.dirname, "..", "src", "app", "page.tsx"), "utf8");

describe("Home's reads are shared, not per-request", () => {
  it("reads a set of beers' offers through the feed cache", () => {
    expect(offers).toMatch(/const readOffersForBeers = cachedFeed\(\s*"offers-for-beers"/);
    // Cookie-less, which is what makes it cacheable at all (src/lib/feeds.ts).
    const body = offers.slice(offers.indexOf("readOffersForBeers"), offers.indexOf("getOffers"));
    expect(body).toContain("publicReader()");
    expect(body).not.toContain("supabaseServer()");
  });

  it("reads a set of beers' group offers through the feed cache", () => {
    expect(offers).toMatch(/const readGroupOffersForBeers = cachedFeed\(\s*"group-offers-for-beers"/);
  });

  it("keys both on the SORTED beers, so reordering favourites is not a different entry", () => {
    expect(offers).toMatch(/readOffersForBeers\(\[\.\.\.skuIds\]\.sort\(\), \[\.\.\.beerIds\]\.sort\(\)/);
    expect(offers).toMatch(/readGroupOffersForBeers\(\[\.\.\.filter\.beerIds\]\.sort\(\)/);
  });

  it("leaves the store and exclusion shapes uncached rather than widening the key", () => {
    // "More deals" has its own cached pool; a chain page's filter would make the key per-chain
    // for callers that gain nothing from it.
    expect(offers).toContain("if (!storeId && !filter.excludeBeerIds?.length)");
  });
});

describe("Home waits only for what it needs", () => {
  it("does not await the watchlist before the batch", () => {
    // The bug, exactly: a bare await on its own line, before Promise.all.
    expect(home).not.toMatch(/const watchlist = or\(await attempt\("home\.watchlist"/);
    expect(home).toMatch(/const watchlistRead = attempt\("home\.watchlist"/);
  });

  it("starts the watchlist with the other reads, and only the watched offers wait for it", () => {
    const batch = home.slice(home.indexOf("await Promise.all(["), home.indexOf("]);", home.indexOf("await Promise.all([")));
    expect(batch).toContain("await watchlistRead");
    expect(batch).toContain('attempt("home.watched"');
  });
});
