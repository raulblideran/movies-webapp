using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;

namespace Movies.Api.Services;

public record CexDetails(
    string Sku,
    string BoxName,
    decimal SellPrice,
    decimal CashPrice,
    decimal ExchangePrice,
    string? Category = null,
    string? ImageUrl = null,
    // set when CeX didn't answer and these are the last prices recorded (CexHistoryService), from that day
    DateOnly? AsOf = null);

public class CexOptions
{
    /// <summary>
    /// Whether the app itself may call CeX (its API and its picture server). Off: CeX blocks the server since
    /// Dec 2026, so everything comes from cexupdate on the NUC (CexImportService) and nothing here calls CeX.
    /// </summary>
    public bool LiveCalls { get; set; }

    /// <summary>
    /// Optional relay for CeX API calls, e.g. cex-proxy-movies-prod.bliraul.deno.net on Deno Deploy
    /// (called as {ProxyUrl}/?url={target}). CeX blocks some data-centre IPs, including the VPS.
    /// </summary>
    public string? ProxyUrl { get; set; }
}

public record CexStore(int StoreId, string StoreName, double Latitude, double Longitude);

/// <param name="DistanceMiles">In a straight line. CeX's "distance" is in miles (checked against the stores' coordinates).</param>
/// <param name="AtLeast">CeX said "4+": at least <paramref name="Quantity"/>.</param>
public record CexStoreStock(string StoreName, int Quantity, double DistanceMiles, int StoreId = 0, bool AtLeast = false);

/// <summary>A details lookup: <see cref="Answered"/> is false when CeX didn't answer, so "unknown product" and "no answer" differ.</summary>
public record CexLookup(bool Answered, CexDetails? Details);

/// <summary>Server-side CeX lookups (replaces the browser CORS-proxy chain).</summary>
public class CexClient(HttpClient http, IMemoryCache cache, Microsoft.Extensions.Options.IOptions<CexOptions> options, ILogger<CexClient> logger)
{
    private static readonly TimeSpan DetailsCacheFor = TimeSpan.FromHours(6);
    private static readonly TimeSpan StoresCacheFor = TimeSpan.FromHours(24);
    private static readonly TimeSpan StockCacheFor = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan RefusedPauseFor = TimeSpan.FromHours(6);
    private const string RefusedKey = "cex:refused";

    /// <summary>False when the app isn't to call CeX at all (Cex:LiveCalls): every lookup is then unanswered.</summary>
    public bool Enabled => options.Value.LiveCalls;

    /// <summary>
    /// True for a while after CeX refuses us (403/429). Calls are skipped until then, so retries don't keep a block alive.
    /// </summary>
    public bool Refused => cache.TryGetValue(RefusedKey, out _);

    /// <summary>When the pause after a refusal ends, or null when CeX calls aren't paused.</summary>
    public DateTimeOffset? PausedUntil => cache.TryGetValue<DateTimeOffset>(RefusedKey, out var until) ? until : null;

    /// <summary>Lifts the pause by hand. If CeX still refuses, the next call pauses again after that one request.</summary>
    public void Resume()
    {
        if (!Refused) return;
        cache.Remove(RefusedKey);
        logger.LogInformation("CeX pause lifted by hand");
    }

    public Task<CexDetails?> GetAsync(string sku, CancellationToken ct = default) =>
        GetAsync(sku, bypassCache: false, ct);

    public async Task<CexDetails?> GetAsync(string sku, bool bypassCache, CancellationToken ct = default) =>
        (await LookupAsync(sku, bypassCache, ct)).Details;

    public async Task<CexLookup> LookupAsync(string sku, bool bypassCache, CancellationToken ct = default)
    {
        var key = $"cex:detail:{sku}";
        if (!bypassCache && cache.TryGetValue<CexDetails>(key, out var cached)) return new(true, cached);

        var response = await GetResponseAsync($"v3/boxes/{Uri.EscapeDataString(sku)}/detail", ct);
        if (response is not { } r) return new(false, null);
        var details = ParseDetails(sku, r);
        if (details is not null) cache.Set(key, details, DetailsCacheFor);
        return new(true, details);
    }

    /// <summary>A product's details from CeX's answer (its "response" object), or null when CeX doesn't know it.</summary>
    public static CexDetails? ParseDetails(string sku, JsonElement response)
    {
        if (!response.TryGetProperty("data", out var d) || d.ValueKind != JsonValueKind.Object
            || !d.TryGetProperty("boxDetails", out var boxes) || boxes.ValueKind != JsonValueKind.Array || boxes.GetArrayLength() == 0)
            return null;

        var b = boxes[0];
        string? image = null;
        if (b.TryGetProperty("imageUrls", out var images) && images.ValueKind == JsonValueKind.Object)
            image = Str(images, "large") ?? Str(images, "medium");

        return new CexDetails(
            sku,
            Str(b, "boxName") ?? sku,
            Dec(b, "sellPrice"), Dec(b, "cashPrice"), Dec(b, "exchangePrice"),
            Str(b, "categoryFriendlyName") ?? Str(b, "categoryName"),
            image);
    }

    /// <summary>
    /// A product from CeX's website search (cexupdate --collection asks it for many at once), or null when a price
    /// is missing: better no price for the day than a wrong £0.
    /// </summary>
    public static CexDetails? ParseSearchHit(JsonElement hit)
    {
        if (hit.ValueKind != JsonValueKind.Object || Str(hit, "boxId") is not { Length: > 0 } sku) return null;
        if (!IsPrice(hit, "sellPrice") || !IsPrice(hit, "cashPriceCalculated") || !IsPrice(hit, "exchangePriceCalculated")) return null;
        string? image = null;
        if (hit.TryGetProperty("imageUrls", out var images) && images.ValueKind == JsonValueKind.Object)
            image = Str(images, "large") ?? Str(images, "medium");
        return new CexDetails(
            sku,
            Str(hit, "boxName") ?? sku,
            Dec(hit, "sellPrice"), Dec(hit, "cashPriceCalculated"), Dec(hit, "exchangePriceCalculated"),
            Str(hit, "categoryFriendlyName") ?? Str(hit, "categoryName"),
            image);
    }

    private static bool IsPrice(JsonElement e, string p) => e.TryGetProperty(p, out var v) && v.ValueKind == JsonValueKind.Number;

    /// <summary>All CeX stores, alphabetically.</summary>
    public async Task<List<CexStore>?> GetStoresAsync(CancellationToken ct = default)
    {
        const string key = "cex:stores";
        if (cache.TryGetValue<List<CexStore>>(key, out var cached)) return cached;

        var response = await GetResponseAsync("v3/stores", ct);
        if (response is not { } r || ParseStores(r) is not { } stores) return null;
        cache.Set(key, stores, StoresCacheFor);
        return stores;
    }

    /// <summary>The store list from CeX's answer, alphabetically, or null when it has none.</summary>
    public static List<CexStore>? ParseStores(JsonElement response)
    {
        if (!response.TryGetProperty("data", out var d) || d.ValueKind != JsonValueKind.Object
            || !d.TryGetProperty("stores", out var arr) || arr.ValueKind != JsonValueKind.Array)
            return null;
        return arr.EnumerateArray()
            .Select(s => new CexStore(
                (int)Dec(s, "storeId"), Str(s, "storeName") ?? "", Dbl(s, "latitude"), Dbl(s, "longitude")))
            .Where(s => s.StoreName.Length > 0)
            .OrderBy(s => s.StoreName, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    /// <summary>Stores with the item in stock, nearest first. Empty when it's out of stock everywhere; null on failure.</summary>
    public async Task<List<CexStoreStock>?> GetNearestStockAsync(string sku, double lat, double lon, CancellationToken ct = default)
    {
        var key = $"cex:stock:{sku}:{lat:F3}:{lon:F3}";
        if (cache.TryGetValue<List<CexStoreStock>>(key, out var cached)) return cached;

        var url = string.Create(CultureInfo.InvariantCulture,
            $"v3/boxes/{Uri.EscapeDataString(sku)}/neareststores?latitude={lat}&longitude={lon}");
        var response = await GetResponseAsync(url, ct);
        if (response is not { } r) return null;

        var stock = ParseStock(r);
        cache.Set(key, stock, StockCacheFor);
        return stock;
    }

    /// <summary>
    /// Stores with stock from CeX's nearest-stores answer, nearest first. CeX lists the 10 nearest, or every store
    /// that has it when asked with count= (as cex-sync.py does).
    /// </summary>
    public static List<CexStoreStock> ParseStock(JsonElement response)
    {
        // CeX answers data: null when nothing is in stock.
        if (!response.TryGetProperty("data", out var d) || d.ValueKind != JsonValueKind.Object
            || !d.TryGetProperty("nearestStores", out var arr) || arr.ValueKind != JsonValueKind.Array)
            return [];
        return arr.EnumerateArray()
            .Select(s =>
            {
                var (quantity, atLeast) = Quantity(s);
                return new CexStoreStock(Str(s, "storeName") ?? "", quantity, Dbl(s, "distance"), (int)Dec(s, "storeId"), atLeast);
            })
            .Where(s => s.StoreName.Length > 0 && s.Quantity > 0)
            .OrderBy(s => s.DistanceMiles)
            .ToList();
    }

    // CeX gives 1, 2, 3 or "4+" (as a number or a string).
    private static (int Quantity, bool AtLeast) Quantity(JsonElement s)
    {
        if (!s.TryGetProperty("quantityOnHand", out var v)) return (0, false);
        if (v.ValueKind == JsonValueKind.Number) return ((int)v.GetDecimal(), false);
        var text = v.ValueKind == JsonValueKind.String ? v.GetString()?.Trim() ?? "" : "";
        var atLeast = text.EndsWith('+');
        return int.TryParse(text.TrimEnd('+'), NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? (n, atLeast) : (0, false);
    }

    private async Task<JsonElement?> GetResponseAsync(string url, CancellationToken ct)
    {
        if (!Enabled || Refused) return null;
        try
        {
            var target = new Uri(http.BaseAddress!, url);
            var proxy = options.Value.ProxyUrl;
            var requestUri = string.IsNullOrWhiteSpace(proxy)
                ? target
                : new Uri($"{proxy.TrimEnd('/')}/?url={Uri.EscapeDataString(target.AbsoluteUri)}");
            using var resp = await http.GetAsync(requestUri, ct);
            if (resp.StatusCode is System.Net.HttpStatusCode.Forbidden or System.Net.HttpStatusCode.TooManyRequests)
            {
                cache.Set(RefusedKey, DateTimeOffset.UtcNow + RefusedPauseFor, RefusedPauseFor);
                logger.LogWarning("CeX refused us ({Status}) for {Url}; pausing CeX calls for {Pause}", (int)resp.StatusCode, url, RefusedPauseFor);
                return null;
            }
            if (!resp.IsSuccessStatusCode)
            {
                logger.LogWarning("CeX returned {Status} for {Url}", (int)resp.StatusCode, url);
                return null;
            }
            using var doc = await JsonDocument.ParseAsync(await resp.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
            return doc.RootElement.TryGetProperty("response", out var r) ? r.Clone() : null;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or TaskCanceledException)
        {
            logger.LogWarning(ex, "CeX request failed for {Url}", url);
            return null;
        }
    }

    private static string? Str(JsonElement e, string p) =>
        e.TryGetProperty(p, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    // CeX mixes numbers and numeric strings ("quantityOnHand": "1").
    private static decimal Dec(JsonElement e, string p)
    {
        if (!e.TryGetProperty(p, out var v)) return 0;
        if (v.ValueKind == JsonValueKind.Number) return v.GetDecimal();
        return v.ValueKind == JsonValueKind.String
            && decimal.TryParse(v.GetString(), NumberStyles.Number, CultureInfo.InvariantCulture, out var d) ? d : 0;
    }

    private static double Dbl(JsonElement e, string p) => (double)Dec(e, p);
}
