using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Movies.Api.Data;
using Movies.Api.Services;

namespace Movies.Api.Tests;

/// <summary>
/// CeX data fetched by the NUC's cex-sync.py and loaded with `cex-import`, with CeX refusing the server
/// (as its firewall does since Dec 2026).
/// </summary>
public class CexImportTests(RefusingCexApp app) : IClassFixture<RefusingCexApp>
{
    // Doncaster and Sheffield, about 16 miles apart
    private const double DonLat = 53.52, DonLon = -1.13, SheffLat = 53.40, SheffLon = -1.45;

    private static JsonElement Json(string s) => JsonDocument.Parse(s).RootElement.Clone();

    // CeX's answers, trimmed to what the parsers read (the "response" object)
    private static JsonElement Detail(string sku, decimal sell) => Json($$$"""
        {"ack":"Success","data":{"boxDetails":[{"boxId":"{{{sku}}}","boxName":"Box {{{sku}}}","categoryFriendlyName":"Blu-Ray Movies",
         "sellPrice":{{{sell}}},"cashPrice":2,"exchangePrice":3,"imageUrls":{"large":"https://uk.static.webuy.com/product_images/{{{sku}}}.jpg"}}]}}
        """);

    private static readonly JsonElement Stores = Json("""
        {"ack":"Success","data":{"stores":[
          {"storeId":1,"storeName":"Doncaster","latitude":53.522,"longitude":-1.135},
          {"storeId":2,"storeName":"Sheffield","latitude":53.381,"longitude":-1.470},
          {"storeId":3,"storeName":"London - W1 Tottenham Crt Rd","latitude":51.520,"longitude":-0.134}]}}
        """);

    // every store with the item (asked with count=), as CeX lists it: distances from wherever it was asked
    private static readonly JsonElement AllStock = Json("""
        {"ack":"Success","data":{"nearestStores":[
          {"storeId":"2","storeName":"Sheffield","quantityOnHand":"2","distance":20.1},
          {"storeId":"1","storeName":"Doncaster","quantityOnHand":"4+","distance":0.2},
          {"storeId":"3","storeName":"London - W1 Tottenham Crt Rd","quantityOnHand":"1","distance":140},
          {"storeId":"4","storeName":"Sold out","quantityOnHand":"0","distance":30},
          {"storeId":"99","storeName":"Not in the store list","quantityOnHand":"1","distance":5}]}}
        """);

    private async Task TrackAsync(params string[] skus)
    {
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
        foreach (var sku in skus) db.CexItems.Add(new CexItem { Sku = sku, Url = CexItemsService.CanonicalUrl(sku) });
        await db.SaveChangesAsync();
    }

    private async Task<CexImportResult> ImportAsync(CexImportPayload payload)
    {
        using var scope = app.Services.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<CexImportService>().ImportAsync(payload);
    }

    private static List<string?> Names(JsonElement stores) =>
        stores.EnumerateArray().Select(s => s.GetProperty("storeName").GetString()).ToList();

    [Fact]
    public async Task Import_updates_tracked_items_and_ignores_everything_else()
    {
        await TrackAsync("5000000000001");
        var result = await ImportAsync(new CexImportPayload(Stores,
        [
            new("5000000000001", Detail("5000000000001", 7), AllStock),
            new("5000000000099", Detail("5000000000099", 9), AllStock), // not tracked
        ]));
        Assert.Equal(1, result.Updated);
        Assert.Equal(1, result.Stock);
        Assert.Equal(3, result.Stores);

        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
        var item = await db.CexItems.SingleAsync(i => i.Sku == "5000000000001");
        Assert.Equal("Box 5000000000001", item.Title);
        Assert.Equal(7, item.SellPrice);
        Assert.Equal("Blu-Ray Movies", item.Category);
        Assert.NotNull(item.RefreshedAt);
        Assert.False(await db.CexSyncedData.AnyAsync(r => r.Sku == "5000000000099"));
        Assert.False(await db.CexPriceSnapshots.AnyAsync(s => s.Sku == "5000000000001")); // no analytics
    }

    [Fact]
    public async Task Stock_of_items_no_longer_tracked_and_old_per_place_rows_are_dropped()
    {
        await TrackAsync("5000000000002", "5000000000003");
        await ImportAsync(new CexImportPayload(null,
        [
            new("5000000000002", null, AllStock),
            new("5000000000003", null, AllStock),
        ]));
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            await db.CexItems.Where(i => i.Sku == "5000000000003").ExecuteDeleteAsync();
            // a row from the first version, which kept the 10 stores nearest each place
            db.CexSyncedData.Add(new CexSyncedData { Key = "stock:5000000000002:53.52:-1.13", Sku = "5000000000002", Latitude = 53.52, Longitude = -1.13, Json = "[]" });
            await db.SaveChangesAsync();
        }

        var result = await ImportAsync(new CexImportPayload(null, []));
        Assert.True(result.Pruned >= 2);
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            Assert.Equal(["stock:5000000000002"], await db.CexSyncedData.Where(r => r.Sku == "5000000000002").Select(r => r.Key).ToListAsync());
            Assert.False(await db.CexSyncedData.AnyAsync(r => r.Sku == "5000000000003"));
        }
    }

    [Fact]
    public async Task Stock_lists_every_store_measured_from_wherever_it_is_asked()
    {
        await TrackAsync("5000000000004");
        await ImportAsync(new CexImportPayload(Stores, [new("5000000000004", null, AllStock)]));
        var client = app.CreateClient();

        var fromDoncaster = await client.GetAsync($"/api/cex/5000000000004/stores?lat={DonLat}&lon={DonLon}");
        Assert.Equal(HttpStatusCode.OK, fromDoncaster.StatusCode);
        Assert.True(fromDoncaster.Headers.Contains("X-Cex-As-Of"));
        var rows = await fromDoncaster.Content.ReadFromJsonAsync<JsonElement>();
        // sold out and unknown stores are left out; "4+" is at least 4
        Assert.Equal(["Doncaster", "Sheffield", "London - W1 Tottenham Crt Rd"], Names(rows));
        Assert.Equal(4, rows[0].GetProperty("quantity").GetInt32());
        Assert.True(rows[0].GetProperty("atLeast").GetBoolean());

        var fromSheffield = await client.GetFromJsonAsync<JsonElement>($"/api/cex/5000000000004/stores?lat={SheffLat}&lon={SheffLon}");
        Assert.Equal(["Sheffield", "Doncaster", "London - W1 Tottenham Crt Rd"], Names(fromSheffield));
        Assert.True(fromSheffield[0].GetProperty("distanceMiles").GetDouble() < 2);

        // far from anything: still every store, nearest first
        var fromLondon = await client.GetFromJsonAsync<JsonElement>("/api/cex/5000000000004/stores?lat=51.5&lon=-0.12");
        Assert.Equal(["London - W1 Tottenham Crt Rd", "Sheffield", "Doncaster"], Names(fromLondon));

        // an item never imported: no answer
        Assert.Equal(HttpStatusCode.BadGateway, (await client.GetAsync("/api/cex/5000000000098/stores?lat=51.5&lon=-0.12")).StatusCode);
    }

    [Fact]
    public async Task All_stock_comes_at_once_for_the_offline_copy_without_distances()
    {
        await TrackAsync("5000000000016");
        await ImportAsync(new CexImportPayload(Stores, [new("5000000000016", null, AllStock)]));
        var all = await app.CreateClient().GetFromJsonAsync<JsonElement>("/api/cex/stock");
        var item = all.EnumerateArray().Single(i => i.GetProperty("sku").GetString() == "5000000000016");
        Assert.EndsWith("Z", item.GetProperty("asOf").GetString());
        var stores = item.GetProperty("stores");
        var doncaster = stores.EnumerateArray().Single(s => s.GetProperty("storeId").GetInt32() == 1);
        Assert.Equal(4, doncaster.GetProperty("quantity").GetInt32());
        Assert.True(doncaster.GetProperty("atLeast").GetBoolean());
        Assert.False(doncaster.TryGetProperty("distanceMiles", out _));
    }

    [Fact]
    public async Task The_store_list_comes_from_the_last_import()
    {
        await ImportAsync(new CexImportPayload(Stores, null));
        var response = await app.CreateClient().GetAsync("/api/cex/stores");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.Contains("X-Cex-As-Of"));
        Assert.Equal(3, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetArrayLength());
    }

    [Fact]
    public async Task The_plan_lists_the_tracked_items_and_nothing_about_home()
    {
        await TrackAsync("5000000000005");
        using var scope = app.Services.CreateScope();
        var plan = await scope.ServiceProvider.GetRequiredService<CexImportService>().PlanAsync();
        Assert.Contains(plan.Items, i => i.Sku == "5000000000005");
        // the shape cex-sync.py reads
        var json = JsonSerializer.Serialize(plan, JsonSerializerOptions.Web);
        Assert.StartsWith("{\"items\":[", json);
        Assert.DoesNotContain("home", json, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task An_item_added_while_cex_is_unreachable_is_tracked_without_details()
    {
        await app.CreateUserAsync("importedit", "correct-horse-battery", "Editor");
        var client = await app.SignedInWithMfaAsync("importedit", "correct-horse-battery");
        var added = await client.PostAsJsonAsync("/api/cex-items", new { url = "https://uk.webuy.com/product-detail?id=5000000000006" });
        Assert.Equal(HttpStatusCode.Created, added.StatusCode);
        var item = await added.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("5000000000006", item.GetProperty("sku").GetString());
        Assert.Equal(JsonValueKind.Null, item.GetProperty("title").ValueKind);
    }

    [Fact]
    public void Miles_between_two_points() =>
        // London to Manchester, about 163 miles in a straight line
        Assert.InRange(CexImportService.Miles(51.5074, -0.1278, 53.4808, -2.2426), 160, 166);
}
