using Microsoft.EntityFrameworkCore;
using Movies.Api.Data;

namespace Movies.Api.Services;

/// <summary>
/// Records CeX price snapshots for the products linked from the collection, one a day at most. With Cex:LiveCalls
/// off (the default) they come from `cexupdate --collection` instead (CexImportService), whenever it's run.
/// </summary>
public class CexHistoryService(MoviesDbContext db, CexClient cex, ILogger<CexHistoryService> logger)
{
    public static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow);

    /// <summary>A day's row from CeX's answer for one product.</summary>
    public static CexPriceSnapshot SnapshotOf(CexDetails d, DateOnly date) => new()
    {
        Sku = d.Sku,
        Date = date,
        BoxName = d.BoxName,
        Category = d.Category,
        SellPrice = d.SellPrice,
        CashPrice = d.CashPrice,
        ExchangePrice = d.ExchangePrice,
    };

    /// <summary>
    /// Distinct CeX SKUs of the releases on the shelf. Traded in or sold ones aren't owned any more, so their
    /// prices stop being recorded (the snapshots from before the sale stay), unless another copy is still owned.
    /// </summary>
    public async Task<List<string>> OwnedSkusAsync(CancellationToken ct = default) =>
        await db.Releases.Where(r => r.CexSku != null && r.SoldVia == null).Select(r => r.CexSku!).Distinct().ToListAsync(ct);

    /// <summary>
    /// Snapshots today's prices for owned SKUs that don't have one yet, so a run that CeX cut short
    /// is finished by the next one. Returns how many were recorded.
    /// </summary>
    public async Task<int> SnapshotAsync(TimeSpan pause, CancellationToken ct = default)
    {
        var today = Today;
        var done = (await db.CexPriceSnapshots.Where(s => s.Date == today).Select(s => s.Sku).ToListAsync(ct)).ToHashSet();
        var todo = (await OwnedSkusAsync(ct)).Where(s => !done.Contains(s)).ToList();
        var recorded = 0;
        foreach (var sku in todo)
        {
            if (cex.Refused) break; // try again on a later run rather than item by item
            var d = await cex.GetAsync(sku, bypassCache: true, ct);
            if (d is not null)
            {
                db.CexPriceSnapshots.Add(SnapshotOf(d, today));
                // keep the releases' CeX name and picture current
                foreach (var r in await db.Releases.Where(r => r.CexSku == sku).ToListAsync(ct))
                {
                    r.CexBoxName = d.BoxName;
                    r.ImageUrl = d.ImageUrl ?? r.ImageUrl;
                }
                await db.SaveChangesAsync(ct);
                recorded++;
            }
            if (pause > TimeSpan.Zero) await Task.Delay(pause, ct); // be gentle with CeX
        }
        if (todo.Count > 0) logger.LogInformation("Recorded CeX prices for {Recorded}/{Total} owned items", recorded, todo.Count);

        // Releases still without CeX's name and picture (new links, converted releases) get them now rather than tomorrow.
        foreach (var r in await db.Releases.Where(r => r.CexSku != null && r.CexBoxName == null).ToListAsync(ct))
        {
            if (cex.Refused) break;
            if (await cex.GetAsync(r.CexSku!, ct) is { } d)
            {
                r.CexBoxName = d.BoxName;
                r.ImageUrl = d.ImageUrl ?? r.ImageUrl;
                await db.SaveChangesAsync(ct);
            }
            if (pause > TimeSpan.Zero) await Task.Delay(pause, ct);
        }
        return recorded;
    }
}

/// <summary>
/// Checks hourly and takes the day's snapshot once (retrying items CeX didn't answer for), then stores copies of
/// any CeX pictures we don't have yet.
/// </summary>
public class CexHistoryRefreshService(IServiceScopeFactory scopes, IConfiguration config, ILogger<CexHistoryRefreshService> logger)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!config.GetValue("Cex:LiveCalls", false) || !config.GetValue("Cex:BackgroundRefresh", true)) return;
        await Task.Delay(TimeSpan.FromMinutes(2), stoppingToken); // after startup and the tracker's own refresh
        using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
        do
        {
            try
            {
                using var scope = scopes.CreateScope();
                await scope.ServiceProvider.GetRequiredService<CexHistoryService>().SnapshotAsync(TimeSpan.FromSeconds(1), stoppingToken);
                // then our copies of any CeX pictures that are new or changed
                await scope.ServiceProvider.GetRequiredService<ReleasePhotoService>().FillAsync(TimeSpan.FromSeconds(1), stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "CeX price snapshot failed");
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
