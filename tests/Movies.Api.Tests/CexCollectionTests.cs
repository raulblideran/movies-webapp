using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Movies.Api.Data;
using Movies.Api.Services;

namespace Movies.Api.Tests;

/// <summary>The app as it's deployed, with Cex:LiveCalls left at its default (off): any call to CeX is counted.</summary>
public class CexOffApp : TestApp
{
    public int Calls;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureTestServices(s =>
        {
            s.AddHttpClient<CexClient>().ConfigurePrimaryHttpMessageHandler(() => new Counting(this));
            s.AddHttpClient<ReleasePhotoService>().ConfigurePrimaryHttpMessageHandler(() => new Counting(this));
        });
    }

    private class Counting(CexOffApp app) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Interlocked.Increment(ref app.Calls);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden));
        }
    }
}

/// <summary>`cexupdate --collection`: the shelf's prices, and a server that never calls CeX itself.</summary>
public class CexCollectionTests(CexOffApp app) : IClassFixture<CexOffApp>
{
    private static JsonElement Hit(string sku, string prices = """ "sellPrice":4,"cashPriceCalculated":0.6,"exchangePriceCalculated":1.2 """) =>
        JsonDocument.Parse($$$"""
            {"boxId":"{{{sku}}}","boxName":"Box {{{sku}}}","categoryFriendlyName":"Blu-Ray Movies",{{{prices}}},
             "imageUrls":{"large":"https://uk.static.webuy.com/product_images/{{{sku}}}_l.jpg"},"objectID":"{{{sku}}}"}
            """).RootElement.Clone();

    private async Task<T> InDbAsync<T>(Func<IServiceProvider, MoviesDbContext, Task<T>> work)
    {
        using var scope = app.Services.CreateScope();
        return await work(scope.ServiceProvider, scope.ServiceProvider.GetRequiredService<MoviesDbContext>());
    }

    private Task<int> AddAsync(params PhysicalRelease[] releases) => InDbAsync((_, db) =>
    {
        db.Releases.AddRange(releases);
        return db.SaveChangesAsync();
    });

    private Task<CexImportResult> ImportAsync(params JsonElement[] hits) =>
        InDbAsync((sp, _) => sp.GetRequiredService<CexImportService>().ImportAsync(new CexImportPayload(null, null, [.. hits])));

    private Task<List<CexPriceSnapshot>> SnapshotsAsync(string sku) =>
        InDbAsync((_, db) => db.CexPriceSnapshots.AsNoTracking().Where(s => s.Sku == sku).ToListAsync());

    [Fact]
    public async Task The_plan_has_each_product_on_the_shelf_once()
    {
        await AddAsync(
            new PhysicalRelease { Name = "Two copies", CexSku = "6000000000001" },
            new PhysicalRelease { Name = "Two copies too", CexSku = "6000000000001" },
            new PhysicalRelease { Name = "Sold", CexSku = "6000000000002", SoldVia = SaleChannel.Ebay },
            new PhysicalRelease { Name = "No link" });
        var plan = await InDbAsync((sp, _) => sp.GetRequiredService<CexImportService>().CollectionPlanAsync());
        Assert.Single(plan.Items, i => i.Sku == "6000000000001");
        Assert.DoesNotContain(plan.Items, i => i.Sku == "6000000000002" || i.Title == "No link");
    }

    [Fact]
    public async Task Prices_are_recorded_for_today_and_a_second_run_replaces_them()
    {
        const string stored = "https://uk.static.webuy.com/old_l.jpg";
        await AddAsync(
            new PhysicalRelease { Name = "Mine", CexSku = "6000000000003" },
            new PhysicalRelease { Name = "6000000000003", CexSku = "6000000000003", ImageUrl = stored, PhotoSource = stored, PhotoUpdatedAt = DateTime.UtcNow },
            new PhysicalRelease { Name = "Gone", CexSku = "6000000000004", SoldVia = SaleChannel.Cex });

        var result = await ImportAsync(Hit("6000000000003"), Hit("6000000000003"), Hit("6000000000004"), Hit("6000000000099"));
        Assert.Equal(1, result.Priced);
        var row = Assert.Single(await SnapshotsAsync("6000000000003"));
        Assert.Equal((CexHistoryService.Today, 4m, 0.6m, 1.2m), (row.Date, row.SellPrice, row.CashPrice, row.ExchangePrice));
        Assert.Empty(await SnapshotsAsync("6000000000004")); // sold
        Assert.Empty(await SnapshotsAsync("6000000000099")); // never owned

        var releases = await InDbAsync((_, db) => db.Releases.AsNoTracking().Where(r => r.CexSku == "6000000000003").OrderBy(r => r.Id).ToListAsync());
        Assert.All(releases, r => Assert.Equal("Box 6000000000003", r.CexBoxName));
        Assert.Equal(["Mine", "Box 6000000000003"], releases.Select(r => r.Name)); // your name stays, a bare code doesn't
        Assert.EndsWith("6000000000003_l.jpg", releases[0].ImageUrl);
        Assert.Equal(stored, releases[1].ImageUrl); // the stored copy's link stays, so the copy still shows

        await ImportAsync(Hit("6000000000003", """ "sellPrice":5,"cashPriceCalculated":1,"exchangePriceCalculated":2 """));
        Assert.Equal(5, Assert.Single(await SnapshotsAsync("6000000000003")).SellPrice);
    }

    [Fact]
    public async Task A_product_without_all_its_prices_isnt_recorded_as_free()
    {
        await AddAsync(new PhysicalRelease { Name = "Half", CexSku = "6000000000005" });
        Assert.Equal(0, (await ImportAsync(Hit("6000000000005", """ "sellPrice":4,"exchangePriceCalculated":1.2 """))).Priced);
        Assert.Empty(await SnapshotsAsync("6000000000005"));
    }

    [Fact]
    public async Task Nothing_on_the_site_calls_cex()
    {
        await app.CreateUserAsync("offeditor", "correct-horse-battery", "Editor");
        var client = await app.SignedInWithMfaAsync("offeditor", "correct-horse-battery");
        const string link = "https://uk.webuy.com/product-detail?id=";

        Assert.False((await client.GetFromJsonAsync<JsonElement>("/api/cex/status")).GetProperty("live").GetBoolean());
        await client.GetAsync("/api/cex/6000000000006");
        await client.GetAsync("/api/cex/stores");
        await client.GetAsync("/api/cex/6000000000006/stores?lat=53.5&lon=-1.1");

        var release = await client.PostAsJsonAsync("/api/releases", new { name = "Linked", format = "Dvd", edition = "Standard", cexUrl = link + "6000000000006" });
        Assert.Equal(HttpStatusCode.Created, release.StatusCode);

        var added = await client.PostAsJsonAsync("/api/cex-items", new { url = link + "6000000000007" });
        Assert.Equal(HttpStatusCode.Created, added.StatusCode);
        var id = (await added.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();
        await client.PostAsync($"/api/cex-items/{id}/refresh", null);
        // pointing a card at another product works too; its details come with the next cexupdate
        var changed = await client.PutAsJsonAsync($"/api/cex-items/{id}", new { url = link + "6000000000008" });
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        var item = await changed.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("6000000000008", item.GetProperty("sku").GetString());
        Assert.Equal(JsonValueKind.Null, item.GetProperty("title").ValueKind);

        await InDbAsync((sp, _) => sp.GetRequiredService<CexHistoryService>().SnapshotAsync(TimeSpan.Zero));
        await InDbAsync((sp, _) => sp.GetRequiredService<ReleasePhotoService>().FillAsync(TimeSpan.Zero));
        Assert.Equal(0, app.Calls);
    }
}
