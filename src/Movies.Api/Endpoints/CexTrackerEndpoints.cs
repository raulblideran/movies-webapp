using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Movies.Api.Auth;
using Movies.Api.Data;
using Movies.Api.Services;

namespace Movies.Api.Endpoints;

public record CexItemRequest(string? Url, string? Notes);

public record CexItemDto(
    int Id, string Sku, string Url, string? Title, string? Category, string? ImageUrl,
    decimal? SellPrice, decimal? CashPrice, decimal? ExchangePrice, string? Notes, DateTime? RefreshedAt)
{
    public static CexItemDto From(CexItem i) => new(
        i.Id, i.Sku, i.Url, i.Title, i.Category, i.ImageUrl, i.SellPrice, i.CashPrice, i.ExchangePrice, i.Notes, i.RefreshedAt);
}

/// <summary>The CeX stock tracker page: tracked items (public read, Editor write) and live store stock.</summary>
public static class CexTrackerEndpoints
{
    public static void MapCexTrackerEndpoints(this IEndpointRouteBuilder app)
    {
        // When the server doesn't call CeX (Cex:LiveCalls) or gets no answer, these fall back to what the NUC's
        // cex-sync.py last loaded (CexImportService), dated by an X-Cex-As-Of header.
        app.MapGet("/api/cex/stores", async (HttpContext http, CexClient cex, CexImportService imported, CancellationToken ct) =>
        {
            if (await cex.GetStoresAsync(ct) is { } stores) return Results.Ok(stores);
            if (await imported.StoresAsync(ct) is not { } last) return Results.Problem("Nothing from CeX yet: cexupdate hasn't loaded it.", statusCode: 502);
            SetAsOf(http, last.FetchedAt);
            return Results.Ok(last.Stores);
        }).RequireRateLimiting("cex");

        // Everything the last import knows about the tracked items' stock, for the installed app's offline copy (sw.js),
        // which measures the distances itself.
        app.MapGet("/api/cex/stock", async (CexImportService imported, CancellationToken ct) =>
            Results.Ok(await imported.AllStockAsync(ct))).RequireRateLimiting("cex");

        app.MapGet("/api/cex/{sku}/stores", async (string sku, double lat, double lon, HttpContext http, CexClient cex,
            CexImportService imported, CancellationToken ct) =>
        {
            if (CexItemsService.ExtractSku(sku) != sku || lat is < -90 or > 90 || lon is < -180 or > 180)
                return Results.BadRequest();
            return await StockAsync(http, sku, lat, lon, cex, imported, ct);
        }).RequireRateLimiting("cex");

        // The same, measured from the signed-in user's home address. The coordinates stay on the server.
        app.MapGet("/api/cex/{sku}/stores/home", async (string sku, ClaimsPrincipal principal, UserManager<AppUser> users,
            HttpContext http, CexClient cex, CexImportService imported, CancellationToken ct) =>
        {
            if (CexItemsService.ExtractSku(sku) != sku) return Results.BadRequest();
            if (await users.GetUserAsync(principal) is not { Latitude: { } lat, Longitude: { } lon })
                return Results.Problem("Add your address on your account first.", statusCode: 404);
            return await StockAsync(http, sku, lat, lon, cex, imported, ct);
        }).RequireAuthorization(Policies.SignedIn).RequireRateLimiting("cex");

        // Price history of the collection's own CeX products (a point per cexupdate --collection), oldest first.
        // ?sku= narrows it to one product (the release popup, for the prices around a sale).
        app.MapGet("/api/cex/history", async (string? sku, MoviesDbContext db) =>
        {
            var q = db.CexPriceSnapshots.AsNoTracking();
            if (!string.IsNullOrWhiteSpace(sku)) q = q.Where(s => s.Sku == sku);
            var rows = await q.OrderBy(s => s.Date).ToListAsync();
            return rows.GroupBy(s => s.Sku).Select(g => new
            {
                Sku = g.Key,
                g.Last().BoxName,
                g.Last().Category,
                Points = g.Select(s => new { s.Date, Sell = s.SellPrice, Cash = s.CashPrice, Exchange = s.ExchangePrice }),
            });
        });

        var items = app.MapGroup("/api/cex-items");

        items.MapGet("/", async (MoviesDbContext db) =>
            (await db.CexItems.AsNoTracking().OrderBy(i => i.SortOrder).ThenBy(i => i.Id).ToListAsync())
                .Select(CexItemDto.From));

        var write = items.MapGroup("").RequireAuthorization(Policies.Editor);

        write.MapPost("/", async (CexItemRequest req, CexItemsService service, CancellationToken ct) =>
            await service.AddAsync(req.Url, req.Notes, ct) switch
            {
                CexItemsService.Added a => Results.Created($"/api/cex-items/{a.Item.Id}", CexItemDto.From(a.Item)),
                CexItemsService.Duplicate d => Results.Problem($"Already tracking \"{d.Existing.Title ?? d.Existing.Sku}\".", statusCode: 409),
                CexItemsService.NotFound n => Results.Problem($"CeX doesn't know product {n.Sku}.", statusCode: 422),
                CexItemsService.Invalid i => Results.Problem(i.Message, statusCode: 400),
                _ => Results.StatusCode(500),
            });

        write.MapPut("/{id:int}", async (int id, CexItemRequest req, MoviesDbContext db, CexItemsService service, CancellationToken ct) =>
        {
            var item = await db.CexItems.FindAsync([id], ct);
            if (item is null) return Results.NotFound();

            if (req.Url is not null)
            {
                var sku = CexItemsService.ExtractSku(req.Url);
                if (sku is null) return Results.Problem("That doesn't look like a CeX product link.", statusCode: 400);
                if (sku != item.Sku)
                {
                    if (await db.CexItems.AnyAsync(i => i.Sku == sku && i.Id != id, ct))
                        return Results.Problem("Another card already tracks that product.", statusCode: 409);
                    if (!await service.ChangeSkuAsync(item, sku, ct))
                        return Results.Problem($"CeX doesn't know product {sku}.", statusCode: 422);
                }
            }
            if (req.Notes is not null && req.Notes.Length > 1000) return Results.Problem("Notes are too long.", statusCode: 400);
            item.Notes = string.IsNullOrWhiteSpace(req.Notes) ? null : req.Notes.Trim();
            await db.SaveChangesAsync(ct);
            return Results.Ok(CexItemDto.From(item));
        });

        write.MapPost("/{id:int}/refresh", async (int id, MoviesDbContext db, CexItemsService service, CancellationToken ct) =>
        {
            var item = await db.CexItems.FindAsync([id], ct);
            if (item is null) return Results.NotFound();
            return await service.RefreshAsync(item, ct)
                ? Results.Ok(CexItemDto.From(item))
                : Results.Problem("CeX isn't responding, try again later.", statusCode: 502);
        });

        write.MapDelete("/{id:int}", async (int id, MoviesDbContext db) =>
            await db.CexItems.Where(i => i.Id == id).ExecuteDeleteAsync() == 0 ? Results.NotFound() : Results.NoContent());
    }

    private static async Task<IResult> StockAsync(HttpContext http, string sku, double lat, double lon, CexClient cex,
        CexImportService imported, CancellationToken ct)
    {
        if (await cex.GetNearestStockAsync(sku, lat, lon, ct) is { } stock) return Results.Ok(stock);
        if (await imported.StockNearAsync(sku, lat, lon, ct) is not { } last) return Results.Problem("Nothing from CeX yet: cexupdate hasn't loaded it.", statusCode: 502);
        SetAsOf(http, last.FetchedAt);
        return Results.Ok(last.Stores);
    }

    private static void SetAsOf(HttpContext http, DateTime fetchedAt) =>
        http.Response.Headers["X-Cex-As-Of"] = fetchedAt.ToString("O", System.Globalization.CultureInfo.InvariantCulture);
}
