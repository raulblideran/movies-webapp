using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Movies.Api.Data;

namespace Movies.Api.Services;

public record CexPoint(double Latitude, double Longitude);

public record CexPlanItem(string Sku, string? Title);

/// <summary>What cex-sync.py on the NUC should fetch: the tracker's items, and where home is (rounded to about 1 km).</summary>
public record CexImportPlan(List<CexPlanItem> Items, List<CexPoint> Homes);

/// <summary>An item's stock near one place: CeX's raw nearest-stores answer (its "response" object).</summary>
public record CexImportPlace(double Latitude, double Longitude, JsonElement Response);

/// <param name="Detail">CeX's raw details answer, or null when it wasn't fetched.</param>
public record CexImportItem(string Sku, JsonElement? Detail, List<CexImportPlace>? Stock);

/// <summary>What cex-sync.py fetched, as CeX answered it, so the same parsers as live calls read it.</summary>
public record CexImportPayload(JsonElement? Stores, List<CexImportItem>? Items);

public record CexImportResult(int Updated, int StockPlaces, int Stores, int Pruned);

/// <summary>
/// CeX data for the tracker, fetched by the NUC (CeX's firewall blocks the server since Dec 2026) and loaded over
/// SSH with `cex-import`. Items get their name, picture and prices; stores and stock are kept for the tracker page,
/// which falls back to them when CeX won't answer the server.
/// </summary>
public class CexImportService(MoviesDbContext db)
{
    private const string StoresKey = "stores";
    private static readonly TimeSpan KeepStockFor = TimeSpan.FromDays(30);
    /// <summary>Imported stock is only used for points this close to where it was fetched.</summary>
    public const double NearEnoughMiles = 25;

    public async Task<CexImportPlan> PlanAsync(CancellationToken ct = default)
    {
        var items = await db.CexItems.OrderBy(i => i.SortOrder).ThenBy(i => i.Id)
            .Select(i => new CexPlanItem(i.Sku, i.Title)).ToListAsync(ct);
        var homes = (await db.Users.Where(u => u.Latitude != null && u.Longitude != null)
                .Select(u => new { u.Latitude, u.Longitude }).ToListAsync(ct))
            .Select(h => new CexPoint(Math.Round(h.Latitude!.Value, 2), Math.Round(h.Longitude!.Value, 2)))
            .Distinct().ToList();
        return new CexImportPlan(items, homes);
    }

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
        var places = 0;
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

            foreach (var place in item.Stock ?? [])
            {
                if (place.Latitude is < -90 or > 90 || place.Longitude is < -180 or > 180) continue;
                var (lat, lon) = (Math.Round(place.Latitude, 2), Math.Round(place.Longitude, 2));
                await UpsertAsync(new CexSyncedData
                {
                    Key = string.Create(CultureInfo.InvariantCulture, $"stock:{item.Sku}:{lat:F2}:{lon:F2}"),
                    Sku = item.Sku,
                    Latitude = lat,
                    Longitude = lon,
                    Json = JsonSerializer.Serialize(CexClient.ParseStock(place.Response)),
                    FetchedAt = now,
                }, ct);
                places++;
            }
        }
        await db.SaveChangesAsync(ct);

        // stock of items no longer tracked, and stock too old to be worth showing
        var skus = tracked.Select(t => t.Sku).ToList();
        var cutoff = now - KeepStockFor;
        var pruned = await db.CexSyncedData
            .Where(r => r.Key.StartsWith("stock:") && (!skus.Contains(r.Sku!) || r.FetchedAt < cutoff))
            .ExecuteDeleteAsync(ct);

        return new CexImportResult(updated, places, stores, pruned);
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
    /// The imported stock fetched nearest to this point, if within <see cref="NearEnoughMiles"/>, with each store's
    /// distance measured again from the point, nearest first. Null when nothing imported is close enough.
    /// </summary>
    public async Task<(List<CexStoreStock> Stores, DateTime FetchedAt)?> StockNearAsync(string sku, double lat, double lon, CancellationToken ct = default)
    {
        var rows = await db.CexSyncedData.AsNoTracking().Where(d => d.Sku == sku && d.Key.StartsWith("stock:")).ToListAsync(ct);
        var best = rows
            .Select(r => (Row: r, Miles: Miles(lat, lon, r.Latitude ?? 0, r.Longitude ?? 0)))
            .Where(x => x.Miles <= NearEnoughMiles)
            .OrderBy(x => x.Miles)
            .FirstOrDefault();
        if (best.Row is null) return null;

        var byId = (await StoresAsync(ct))?.Stores.Where(s => s.StoreId != 0)
            .GroupBy(s => s.StoreId).ToDictionary(g => g.Key, g => g.First()) ?? [];
        var samePlace = best.Miles < 1;
        var stock = (JsonSerializer.Deserialize<List<CexStoreStock>>(best.Row.Json) ?? [])
            .Select(s => byId.TryGetValue(s.StoreId, out var store)
                ? s with { DistanceMiles = Math.Round(Miles(lat, lon, store.Latitude, store.Longitude), 2) }
                : samePlace ? s : null) // without its coordinates, CeX's own distance only holds where it was asked
            .OfType<CexStoreStock>()
            .OrderBy(s => s.DistanceMiles)
            .ToList();
        return (stock, AsUtc(best.Row.FetchedAt));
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
