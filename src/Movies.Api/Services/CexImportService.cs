using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Movies.Api.Data;

namespace Movies.Api.Services;

public record CexPlanItem(string Sku, string? Title);

/// <summary>What cex-sync.py on the NUC should fetch: the tracker's items, or the collection's products.</summary>
public record CexImportPlan(List<CexPlanItem> Items);

/// <param name="Detail">CeX's raw details answer (its "response" object), or null when it wasn't fetched.</param>
/// <param name="AllStock">CeX's raw nearest-stores answer asked with count=, so it lists every store that has the
/// item wherever it was asked from; null when it wasn't fetched.</param>
public record CexImportItem(string Sku, JsonElement? Detail, JsonElement? AllStock);

/// <summary>What cex-sync.py fetched, as CeX answered it, so the same parsers as live calls read it.</summary>
/// <param name="Collection">From cexupdate --collection: the products on the shelf, as CeX's website search lists them.</param>
public record CexImportPayload(JsonElement? Stores, List<CexImportItem>? Items, List<JsonElement>? Collection = null);

public record CexStoreCount(int StoreId, string StoreName, int Quantity, bool AtLeast);

/// <summary>The stores that had a tracked item at the last import, with no distances: they depend on where you are.</summary>
public record CexItemStock(string Sku, DateTime AsOf, List<CexStoreCount> Stores);

public record CexImportResult(int Updated, int Stock, int Stores, int Pruned, int Priced = 0);

/// <summary>
/// CeX data for the tracker, fetched by the NUC (CeX's firewall blocks the server since Dec 2026) and loaded over
/// SSH with `cex-import`. Items get their name, picture and prices; stores and stock are kept for the tracker page,
/// which falls back to them when CeX won't answer the server. The collection's products (cexupdate --collection) get
/// a price snapshot for the day.
/// </summary>
public class CexImportService(MoviesDbContext db)
{
    private const string StoresKey = "stores";
    private static readonly TimeSpan KeepStockFor = TimeSpan.FromDays(30);

    public async Task<CexImportPlan> PlanAsync(CancellationToken ct = default) =>
        new(await db.CexItems.OrderBy(i => i.SortOrder).ThenBy(i => i.Id)
            .Select(i => new CexPlanItem(i.Sku, i.Title)).ToListAsync(ct));

    /// <summary>The products on the shelf (not the ones traded in or sold), once each.</summary>
    public async Task<CexImportPlan> CollectionPlanAsync(CancellationToken ct = default)
    {
        var owned = await db.Releases.Where(r => r.CexSku != null && r.SoldVia == null)
            .OrderBy(r => r.Name).Select(r => new { r.CexSku, r.Name }).ToListAsync(ct);
        return new(owned.DistinctBy(r => r.CexSku).Select(r => new CexPlanItem(r.CexSku!, r.Name)).ToList());
    }

    private static string StockKey(string sku) => $"stock:{sku}";

    public async Task<CexImportResult> ImportAsync(CexImportPayload payload, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;

        var stores = 0;
        if (payload.Stores is { } s && CexClient.ParseStores(s) is { Count: > 0 } list)
        {
            await UpsertAsync(new CexSyncedData { Key = StoresKey, Json = JsonSerializer.Serialize(list), FetchedAt = now }, ct);
            stores = list.Count;
        }

        var tracked = await db.CexItems.ToListAsync(ct);
        var updated = 0;
        var stock = 0;
        foreach (var item in payload.Items ?? [])
        {
            if (CexItemsService.ExtractSku(item.Sku) != item.Sku) continue;
            var matches = tracked.Where(t => t.Sku == item.Sku).ToList();
            if (matches.Count == 0) continue; // tracker only: anything else is ignored

            if (item.Detail is { } detail && CexClient.ParseDetails(item.Sku, detail) is { } d)
            {
                foreach (var t in matches) CexItemsService.Apply(t, d, now);
                updated++;
            }

            if (item.AllStock is { } all)
            {
                await UpsertAsync(new CexSyncedData
                {
                    Key = StockKey(item.Sku),
                    Sku = item.Sku,
                    Json = JsonSerializer.Serialize(CexClient.ParseStock(all)),
                    FetchedAt = now,
                }, ct);
                stock++;
            }
        }
        var priced = await RecordCollectionAsync(payload.Collection ?? [], ct);
        await db.SaveChangesAsync(ct);

        // stock of items no longer tracked, stock too old to be worth showing, and the per-place rows of the first
        // version (25 Dec), which only listed the 10 stores nearest a place
        var skus = tracked.Select(t => t.Sku).ToList();
        var cutoff = now - KeepStockFor;
        var pruned = await db.CexSyncedData
            .Where(r => r.Key.StartsWith("stock:") && (!skus.Contains(r.Sku!) || r.FetchedAt < cutoff || r.Latitude != null))
            .ExecuteDeleteAsync(ct);

        return new CexImportResult(updated, stock, stores, pruned, priced);
    }

    /// <summary>
    /// Today's price for each product on the shelf (a second run the same day replaces the first), and its CeX name
    /// and picture on the releases. Anything not on the shelf is ignored. The caller saves.
    /// </summary>
    private async Task<int> RecordCollectionAsync(List<JsonElement> hits, CancellationToken ct)
    {
        var found = hits.Select(CexClient.ParseSearchHit).OfType<CexDetails>().DistinctBy(d => d.Sku).ToList();
        if (found.Count == 0) return 0;

        var today = CexHistoryService.Today;
        var owned = (await db.Releases.Where(r => r.CexSku != null && r.SoldVia == null).ToListAsync(ct)).ToLookup(r => r.CexSku!);
        var recorded = await db.CexPriceSnapshots.Where(s => s.Date == today).ToDictionaryAsync(s => s.Sku, ct);
        var priced = 0;
        foreach (var d in found.Where(d => owned.Contains(d.Sku)))
        {
            if (recorded.TryGetValue(d.Sku, out var row))
                (row.BoxName, row.Category, row.SellPrice, row.CashPrice, row.ExchangePrice) =
                    (d.BoxName, d.Category, d.SellPrice, d.CashPrice, d.ExchangePrice);
            else
                db.CexPriceSnapshots.Add(CexHistoryService.SnapshotOf(d, today));

            foreach (var r in owned[d.Sku])
            {
                if (r.Name == d.Sku) r.Name = d.BoxName; // saved from just a link, before CeX's name was known
                r.CexBoxName = d.BoxName;
                // our trimmed copy goes with the link it was made from, so that link stays
                if (r.PhotoUpdatedAt is null) r.ImageUrl = d.ImageUrl ?? r.ImageUrl;
            }
            priced++;
        }
        return priced;
    }

    private async Task UpsertAsync(CexSyncedData row, CancellationToken ct)
    {
        var existing = await db.CexSyncedData.FindAsync([row.Key], ct);
        if (existing is null)
        {
            db.CexSyncedData.Add(row);
            return;
        }
        existing.Sku = row.Sku;
        existing.Latitude = row.Latitude;
        existing.Longitude = row.Longitude;
        existing.Json = row.Json;
        existing.FetchedAt = row.FetchedAt;
    }

    /// <summary>The last imported store list, or null when there's none.</summary>
    public async Task<(List<CexStore> Stores, DateTime FetchedAt)?> StoresAsync(CancellationToken ct = default)
    {
        var row = await db.CexSyncedData.AsNoTracking().FirstOrDefaultAsync(d => d.Key == StoresKey, ct);
        return row is null ? null : (JsonSerializer.Deserialize<List<CexStore>>(row.Json) ?? [], AsUtc(row.FetchedAt));
    }

    /// <summary>
    /// Every store that had the item at the last import, with distances measured from this point, nearest first.
    /// Null when the item hasn't been imported yet.
    /// </summary>
    public async Task<(List<CexStoreStock> Stores, DateTime FetchedAt)?> StockNearAsync(string sku, double lat, double lon, CancellationToken ct = default)
    {
        var row = await db.CexSyncedData.AsNoTracking().FirstOrDefaultAsync(d => d.Key == StockKey(sku), ct);
        if (row is null) return null;

        var byId = (await StoresAsync(ct))?.Stores.Where(s => s.StoreId != 0)
            .GroupBy(s => s.StoreId).ToDictionary(g => g.Key, g => g.First()) ?? [];
        var stock = (JsonSerializer.Deserialize<List<CexStoreStock>>(row.Json) ?? [])
            .Select(s => byId.TryGetValue(s.StoreId, out var store)
                ? s with { DistanceMiles = Math.Round(Miles(lat, lon, store.Latitude, store.Longitude), 2) }
                : null) // a store missing from the store list can't be measured from here
            .OfType<CexStoreStock>()
            .OrderBy(s => s.DistanceMiles)
            .ToList();
        return (stock, AsUtc(row.FetchedAt));
    }

    /// <summary>The last imported stock of every tracked item that has some imported.</summary>
    public async Task<List<CexItemStock>> AllStockAsync(CancellationToken ct = default)
    {
        var rows = await db.CexSyncedData.AsNoTracking()
            .Where(d => d.Key.StartsWith("stock:") && d.Latitude == null && db.CexItems.Any(i => i.Sku == d.Sku))
            .OrderBy(d => d.Key).ToListAsync(ct);
        return rows.Select(r => new CexItemStock(r.Sku!, AsUtc(r.FetchedAt),
            (JsonSerializer.Deserialize<List<CexStoreStock>>(r.Json) ?? [])
                .Select(s => new CexStoreCount(s.StoreId, s.StoreName, s.Quantity, s.AtLeast)).ToList())).ToList();
    }

    private static DateTime AsUtc(DateTime d) => DateTime.SpecifyKind(d, DateTimeKind.Utc);

    /// <summary>Great-circle distance in miles.</summary>
    public static double Miles(double lat1, double lon1, double lat2, double lon2)
    {
        static double Rad(double d) => d * Math.PI / 180;
        var dLat = Rad(lat2 - lat1);
        var dLon = Rad(lon2 - lon1);
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
            + Math.Cos(Rad(lat1)) * Math.Cos(Rad(lat2)) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return 3958.8 * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }
}
