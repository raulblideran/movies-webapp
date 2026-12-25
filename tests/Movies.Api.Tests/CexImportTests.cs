using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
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
          {"storeId":2,"storeName":"Sheffield","latitude":53.381,"longitude":-1.470}]}}
        """);

    private static readonly JsonElement Stock = Json("""
        {"ack":"Success","data":{"nearestStores":[
          {"storeId":"2","storeName":"Sheffield","quantityOnHand":"2","distance":20.1},
          {"storeId":"1","storeName":"Doncaster","quantityOnHand":"1","distance":0.2},
          {"storeId":"99","storeName":"Somewhere unknown","quantityOnHand":"1","distance":5}]}}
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

    [Fact]
    public async Task Import_updates_tracked_items_and_ignores_everything_else()
    {
        await TrackAsync("5000000000001");
        var result = await ImportAsync(new CexImportPayload(Stores,
        [
            new("5000000000001", Detail("5000000000001", 7), [new(DonLat, DonLon, Stock)]),
            new("5000000000099", Detail("5000000000099", 9), [new(DonLat, DonLon, Stock)]), // not tracked
        ]));
        Assert.Equal(new CexImportResult(1, 1, 2, 0), result);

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
    public async Task Stock_of_items_no_longer_tracked_is_dropped()
    {
        await TrackAsync("5000000000002", "5000000000003");
        await ImportAsync(new CexImportPayload(null,
        [
            new("5000000000002", null, [new(DonLat, DonLon, Stock)]),
            new("5000000000003", null, [new(DonLat, DonLon, Stock)]),
        ]));
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            await db.CexItems.Where(i => i.Sku == "5000000000003").ExecuteDeleteAsync();
        }

        var result = await ImportAsync(new CexImportPayload(null, []));
        Assert.True(result.Pruned >= 1);
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            Assert.True(await db.CexSyncedData.AnyAsync(r => r.Sku == "5000000000002"));
            Assert.False(await db.CexSyncedData.AnyAsync(r => r.Sku == "5000000000003"));
        }
    }

    [Fact]
    public async Task Stock_comes_from_the_last_import_measured_from_where_it_is_asked()
    {
        await TrackAsync("5000000000004");
        await ImportAsync(new CexImportPayload(Stores, [new("5000000000004", null, [new(DonLat, DonLon, Stock)])]));
        var client = app.CreateClient();

        // asked where it was fetched: CeX's own list, nearest first
        var here = await client.GetAsync($"/api/cex/5000000000004/stores?lat={DonLat}&lon={DonLon}");
        Assert.Equal(HttpStatusCode.OK, here.StatusCode);
        Assert.True(here.Headers.Contains("X-Cex-As-Of"));
        var names = (await here.Content.ReadFromJsonAsync<JsonElement>()).EnumerateArray().Select(s => s.GetProperty("storeName").GetString());
        Assert.Equal(["Doncaster", "Somewhere unknown", "Sheffield"], names);

        // from Sheffield: measured again from there; the store without coordinates can't be, so it's left out
        var near = await client.GetFromJsonAsync<JsonElement>($"/api/cex/5000000000004/stores?lat={SheffLat}&lon={SheffLon}");
        var rows = near.EnumerateArray().ToList();
        Assert.Equal(["Sheffield", "Doncaster"], rows.Select(s => s.GetProperty("storeName").GetString()));
        Assert.True(rows[0].GetProperty("distanceMiles").GetDouble() < 2);

        // nothing fetched within 25 miles: no answer
        Assert.Equal(HttpStatusCode.BadGateway, (await client.GetAsync("/api/cex/5000000000004/stores?lat=51.5&lon=-0.12")).StatusCode);
    }

    [Fact]
    public async Task The_store_list_comes_from_the_last_import()
    {
        await ImportAsync(new CexImportPayload(Stores, null));
        var response = await app.CreateClient().GetAsync("/api/cex/stores");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.Contains("X-Cex-As-Of"));
        Assert.Equal(2, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetArrayLength());
    }

    [Fact]
    public async Task The_plan_lists_tracked_items_and_home_rounded_to_about_a_kilometre()
    {
        await TrackAsync("5000000000005");
        using var scope = app.Services.CreateScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>();
        var user = new AppUser { UserName = "planhome", Latitude = 53.123456, Longitude = -1.987654 };
        Assert.True((await users.CreateAsync(user)).Succeeded);

        var plan = await scope.ServiceProvider.GetRequiredService<CexImportService>().PlanAsync();
        Assert.Contains(plan.Items, i => i.Sku == "5000000000005");
        Assert.Contains(new CexPoint(53.12, -1.99), plan.Homes);
        // the shape cex-sync.py reads
        var json = JsonSerializer.Serialize(plan, JsonSerializerOptions.Web);
        Assert.Contains("\"items\":[", json);
        Assert.Contains("\"homes\":[", json);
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
