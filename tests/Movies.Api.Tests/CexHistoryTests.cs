using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Movies.Api.Data;
using Movies.Api.Services;

namespace Movies.Api.Tests;

/// <summary>The app with CeX answered by a fake: every SKU costs £5 / £2 cash / £3 voucher, except "missing".</summary>
public class FakeCexApp : TestApp
{
    public int Calls;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Cex:LiveCalls", "true");
        builder.ConfigureTestServices(s =>
            s.AddHttpClient<CexClient>().ConfigurePrimaryHttpMessageHandler(() => new FakeCex(this)));
    }

    private class FakeCex(FakeCexApp app) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Interlocked.Increment(ref app.Calls);
            var body = request.RequestUri!.AbsolutePath.Contains("/missing/")
                ? """{"response":{"data":{"boxDetails":[]}}}"""
                : """{"response":{"data":{"boxDetails":[{"boxName":"Box","categoryFriendlyName":"Blu-Ray Movies","sellPrice":5,"cashPrice":2,"exchangePrice":3}]}}}""";
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        }
    }
}

/// <summary>The app with CeX refusing every request, as it does when it has blocked us.</summary>
public class RefusingCexApp : TestApp
{
    public int Calls;

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.UseSetting("Cex:LiveCalls", "true");
        builder.ConfigureTestServices(s =>
            s.AddHttpClient<CexClient>().ConfigurePrimaryHttpMessageHandler(() => new RefusingCex(this)));
    }

    private class RefusingCex(RefusingCexApp app) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Interlocked.Increment(ref app.Calls);
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden));
        }
    }
}

public class CexRefusedTests(RefusingCexApp app) : IClassFixture<RefusingCexApp>
{
    [Fact]
    public async Task A_refusal_pauses_cex_calls_instead_of_trying_every_item()
    {
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            db.Releases.AddRange(
                new PhysicalRelease { Name = "A", CexSku = "3000000000001" },
                new PhysicalRelease { Name = "B", CexSku = "3000000000002" },
                new PhysicalRelease { Name = "C", CexSku = "3000000000003" });
            await db.SaveChangesAsync();
        }

        using (var scope = app.Services.CreateScope())
        {
            var history = scope.ServiceProvider.GetRequiredService<CexHistoryService>();
            Assert.Equal(0, await history.SnapshotAsync(TimeSpan.Zero));
            Assert.Equal(1, app.Calls);
            // the next run, and lookups from the site, don't call CeX while paused
            Assert.Equal(0, await history.SnapshotAsync(TimeSpan.Zero));
            Assert.Null(await scope.ServiceProvider.GetRequiredService<CexClient>().GetAsync("3000000000001"));
            Assert.Equal(1, app.Calls);
        }
    }

    [Fact]
    public async Task The_pause_shows_its_end_and_an_editor_can_lift_it()
    {
        var cex = app.Services.GetRequiredService<CexClient>();
        Assert.Null(await cex.GetAsync("3000000000020", bypassCache: true)); // refused: paused
        var anon = app.CreateClient();
        var until = (await anon.GetFromJsonAsync<JsonElement>("/api/cex/status")).GetProperty("pausedUntil").GetDateTimeOffset();
        Assert.InRange(until - DateTimeOffset.UtcNow, TimeSpan.FromHours(5.9), TimeSpan.FromHours(6));

        // only editors may lift it
        Assert.Equal(HttpStatusCode.Unauthorized, (await anon.PostAsync("/api/cex/resume", null)).StatusCode);
        await app.CreateUserAsync("pause-editor", "correct-horse-battery", "Editor");
        var editor = await app.SignedInWithMfaAsync("pause-editor", "correct-horse-battery");
        Assert.Equal(HttpStatusCode.NoContent, (await editor.PostAsync("/api/cex/resume", null)).StatusCode);
        Assert.Equal(JsonValueKind.Null, (await anon.GetFromJsonAsync<JsonElement>("/api/cex/status")).GetProperty("pausedUntil").ValueKind);

        // the next lookup asks CeX again (one request), and a refusal pauses it again
        var calls = app.Calls;
        Assert.Null(await cex.GetAsync("3000000000020", bypassCache: true));
        Assert.Equal(calls + 1, app.Calls);
        Assert.True(cex.Refused);
    }

    [Fact]
    public async Task While_cex_is_not_answering_a_lookup_gives_the_last_recorded_prices_and_their_date()
    {
        using (var scope = app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            db.CexPriceSnapshots.AddRange(
                new CexPriceSnapshot { Sku = "3000000000009", Date = new DateOnly(2026, 11, 7), BoxName = "Old", SellPrice = 9, CashPrice = 4, ExchangePrice = 5 },
                new CexPriceSnapshot { Sku = "3000000000009", Date = new DateOnly(2026, 11, 8), BoxName = "Box", Category = "Blu-Ray Movies", SellPrice = 8, CashPrice = 3, ExchangePrice = 4 });
            await db.SaveChangesAsync();
        }

        var client = app.CreateClient();
        var c = await client.GetFromJsonAsync<JsonElement>("/api/cex/3000000000009");
        Assert.Equal("2026-11-08", c.GetProperty("asOf").GetString());
        Assert.Equal("Box", c.GetProperty("boxName").GetString());
        Assert.Equal(3, c.GetProperty("cashPrice").GetDecimal());
        // nothing recorded: still "not found"
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/cex/3000000000010")).StatusCode);
    }
}

public class CexHistoryTests : IClassFixture<FakeCexApp>
{
    private readonly FakeCexApp _app;
    public CexHistoryTests(FakeCexApp app) => _app = app;

    [Fact]
    public async Task Snapshots_each_owned_sku_once_a_day()
    {
        using (var scope = _app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            db.Releases.AddRange(
                new PhysicalRelease { Name = "A", CexSku = "1000000000001" },
                new PhysicalRelease { Name = "A again", CexSku = "1000000000001" },
                new PhysicalRelease { Name = "B", CexSku = "missing" });
            await db.SaveChangesAsync();
        }

        using (var scope = _app.Services.CreateScope())
        {
            var history = scope.ServiceProvider.GetRequiredService<CexHistoryService>();
            Assert.Equal(1, await history.SnapshotAsync(TimeSpan.Zero));
            // second run today: the recorded SKU is skipped; the one CeX didn't know is retried (for its price and its name)
            var calls = _app.Calls;
            Assert.Equal(0, await history.SnapshotAsync(TimeSpan.Zero));
            Assert.Equal(calls + 2, _app.Calls);
        }

        using (var scope = _app.Services.CreateScope())
        {
            var rows = await scope.ServiceProvider.GetRequiredService<MoviesDbContext>().CexPriceSnapshots
                .Where(s => s.Sku == "1000000000001" || s.Sku == "missing").ToListAsync();
            var row = Assert.Single(rows);
            Assert.Equal(("1000000000001", 2m, 3m, 5m), (row.Sku, row.CashPrice, row.ExchangePrice, row.SellPrice));
            Assert.Equal(CexHistoryService.Today, row.Date);
            // both releases of that product picked up CeX's name
            var named = await scope.ServiceProvider.GetRequiredService<MoviesDbContext>().Releases.Where(r => r.CexSku == "1000000000001").ToListAsync();
            Assert.All(named, r => Assert.Equal("Box", r.CexBoxName));
        }
    }

    [Fact]
    public async Task History_is_public_and_grouped_oldest_first()
    {
        using (var scope = _app.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
            db.CexPriceSnapshots.AddRange(
                new CexPriceSnapshot { Sku = "2000000000002", Date = new DateOnly(2026, 1, 2), BoxName = "New name", CashPrice = 4 },
                new CexPriceSnapshot { Sku = "2000000000002", Date = new DateOnly(2026, 1, 1), BoxName = "Old name", CashPrice = 3 });
            await db.SaveChangesAsync();
        }

        var list = await _app.CreateClient().GetFromJsonAsync<JsonElement>("/api/cex/history");
        var item = list.EnumerateArray().Single(i => i.GetProperty("sku").GetString() == "2000000000002");
        Assert.Equal("New name", item.GetProperty("boxName").GetString());
        var points = item.GetProperty("points").EnumerateArray().ToList();
        Assert.Equal(["2026-01-01", "2026-01-02"], points.Select(p => p.GetProperty("date").GetString()));
        Assert.Equal(3m, points[0].GetProperty("cash").GetDecimal());
    }
}

/// <summary>Saving a CeX link on a release records today's price straight away (own fixture: it adds a product CeX doesn't know).</summary>
public class ReleaseLinkSnapshotTests(FakeCexApp app) : IClassFixture<FakeCexApp>
{
    [Fact]
    public async Task Linking_a_release_records_todays_price_at_once()
    {
        await app.CreateUserAsync("linkeditor", "correct-horse-battery", "Editor");
        var client = await app.SignedInWithMfaAsync("linkeditor", "correct-horse-battery");
        const string cex = "https://uk.webuy.com/product-detail?id=";
        async Task<int> SnapsAsync(string sku)
        {
            using var scope = app.Services.CreateScope();
            return await scope.ServiceProvider.GetRequiredService<MoviesDbContext>().CexPriceSnapshots
                .CountAsync(s => s.Sku == sku && s.Date == CexHistoryService.Today);
        }
        async Task<int> PostAsync(object body)
        {
            var res = await client.PostAsJsonAsync("/api/releases", body);
            Assert.Equal(HttpStatusCode.Created, res.StatusCode);
            return (await res.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();
        }

        // a new release with a link: today's price is there before any hourly run
        var id = await PostAsync(new { name = "Vision", format = "Dvd", edition = "Standard", pricePaid = 10m, cexUrl = cex + "5000000000001" });
        Assert.Equal(1, await SnapsAsync("5000000000001"));
        // a second copy of the same product doesn't add another row for the day
        await PostAsync(new { name = "Vision again", format = "Dvd", edition = "Standard", cexUrl = cex + "5000000000001" });
        Assert.Equal(1, await SnapsAsync("5000000000001"));
        // linking an existing release later does the same
        var put = await client.PutAsJsonAsync($"/api/releases/{id}", new { name = "Vision", format = "Dvd", edition = "Standard", pricePaid = 10m, cexUrl = cex + "5000000000002" });
        put.EnsureSuccessStatusCode();
        Assert.Equal(1, await SnapsAsync("5000000000002"));
        // a release already traded in isn't on the shelf, so its price isn't recorded
        await PostAsync(new { name = "Gone", format = "Dvd", edition = "Standard", cexUrl = cex + "5000000000003", soldVia = "Ebay", soldOn = "2026-11-01", soldFor = 3m });
        Assert.Equal(0, await SnapsAsync("5000000000003"));
        // CeX not knowing the product: the release still saves, with no price
        await PostAsync(new { name = "Unknown", format = "Dvd", edition = "Standard", cexUrl = cex + "missing" });
        Assert.Equal(0, await SnapsAsync("missing"));
    }
}
