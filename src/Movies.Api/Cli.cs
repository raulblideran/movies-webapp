using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Movies.Api.Auth;
using Movies.Api.Data;
using Movies.Api.Import;
using Movies.Api.Services;

namespace Movies.Api;

/// <summary>
///   import (--file path.csv | --url https://…csv) [--replace] [--no-posters]
///   create-user &lt;username&gt; [--role Admin|Editor]     (password read from stdin / prompt)
///   fill-years [--dry-run]       release years (and matching covers) for titles without one, from TMDB
///   fetch-photos                 store trimmed copies of CeX's release pictures we don't have yet
///   cex-plan [--collection]      JSON for the NUC's cex-sync.py: the tracker's items, or the products on the shelf
///   cex-import                   load CeX data fetched by cex-sync.py (JSON on stdin)
/// </summary>
public static class Cli
{
    public static bool IsCommand(string arg) => arg is "import" or "create-user" or "cex-add" or "fill-years" or "fetch-photos"
        or "cex-plan" or "cex-import";

    public static async Task<int> RunAsync(IServiceProvider services, string[] args)
    {
        using var scope = services.CreateScope();
        var sp = scope.ServiceProvider;
        try
        {
            return args[0] switch
            {
                "import" => await ImportAsync(sp, args[1..]),
                "create-user" => await CreateUserAsync(sp, args[1..]),
                "cex-add" => await CexAddAsync(sp, args[1..]),
                "fill-years" => await FillYearsAsync(sp, args[1..]),
                "fetch-photos" => await FetchPhotosAsync(sp),
                "cex-plan" => await CexPlanAsync(sp, args.Contains("--collection")),
                "cex-import" => await CexImportAsync(sp),
                _ => 1,
            };
        }
        catch (CliException ex)
        {
            Console.Error.WriteLine(ex.Message);
            return 1;
        }
    }

    /// <summary>fetch-photos: what the hourly CeX job does for pictures, now (the dev site doesn't run that job).</summary>
    private static async Task<int> FetchPhotosAsync(IServiceProvider sp)
    {
        if (!sp.GetRequiredService<CexClient>().Enabled)
            throw new CliException("The app doesn't call CeX (Cex:LiveCalls is off), so no pictures were fetched.");
        var done = await sp.GetRequiredService<ReleasePhotoService>().FillAsync(TimeSpan.FromMilliseconds(500));
        Console.WriteLine($"{done} releases brought up to date{(ReleasePhotoService.Paused ? "; CeX's picture server refused, try again later" : "")}.");
        return 0;
    }

    /// <summary>cex-plan: what the NUC's cex-sync.py should fetch from CeX, as JSON on stdout.</summary>
    private static async Task<int> CexPlanAsync(IServiceProvider sp, bool collection)
    {
        var import = sp.GetRequiredService<CexImportService>();
        var plan = collection ? await import.CollectionPlanAsync() : await import.PlanAsync();
        Console.WriteLine(System.Text.Json.JsonSerializer.Serialize(plan, System.Text.Json.JsonSerializerOptions.Web));
        return 0;
    }

    /// <summary>cex-import: CeX data fetched by cex-sync.py (see CexImportPayload), as JSON on stdin.</summary>
    private static async Task<int> CexImportAsync(IServiceProvider sp)
    {
        const int maxBytes = 10 * 1024 * 1024;
        using var stdin = Console.OpenStandardInput();
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await stdin.ReadAsync(chunk)) > 0)
        {
            if (buffer.Length + read > maxBytes) throw new CliException("cex-import: more than 10 MB on stdin.");
            buffer.Write(chunk, 0, read);
        }
        buffer.Position = 0;

        CexImportPayload? payload;
        try
        {
            payload = await System.Text.Json.JsonSerializer.DeserializeAsync<CexImportPayload>(buffer, System.Text.Json.JsonSerializerOptions.Web);
        }
        catch (System.Text.Json.JsonException ex)
        {
            throw new CliException($"cex-import: that isn't the JSON cex-sync.py sends ({ex.Message}).");
        }
        if (payload is null) throw new CliException("cex-import: nothing on stdin.");

        var r = await sp.GetRequiredService<CexImportService>().ImportAsync(payload);
        if (payload.Collection is { } sent)
        {
            Console.WriteLine($"Recorded today's CeX prices for {r.Priced} of the {sent.Count} products sent.");
            return 0;
        }
        Console.WriteLine($"Updated {r.Updated} items' prices and {r.Stock} items' stock, with {r.Stores} stores"
            + (r.Pruned > 0 ? $"; dropped {r.Pruned} old stock rows." : "."));
        return 0;
    }

    private static string? Option(string[] args, string name)
    {
        var i = Array.IndexOf(args, name);
        return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
    }

    private static async Task<int> ImportAsync(IServiceProvider sp, string[] args)
    {
        var file = Option(args, "--file");
        var url = Option(args, "--url");
        // Allow `import path-or-url` without a flag.
        if (file is null && url is null && args.Length > 0 && !args[0].StartsWith("--"))
        {
            if (args[0].StartsWith("http")) url = args[0]; else file = args[0];
        }
        if (file is null && url is null) throw new CliException("Usage: import (--file path.csv | --url https://…) [--replace] [--no-posters]");

        string csvText;
        if (url is not null)
        {
            using var http = new HttpClient();
            csvText = await http.GetStringAsync(url);
        }
        else
        {
            if (!File.Exists(file)) throw new CliException($"File not found: {file}");
            csvText = await File.ReadAllTextAsync(file!);
        }

        var parsed = SheetCsv.Parse(new StringReader(csvText));
        var db = sp.GetRequiredService<MoviesDbContext>();
        // the sheet is the Watchlog: --replace leaves the watchlist alone
        var existing = await db.Titles.CountAsync(t => t.List == TitleList.Watched);
        if (existing > 0 && !args.Contains("--replace"))
            throw new CliException($"The database already has {existing} titles. Re-run with --replace to delete them and import again.");

        var tmdb = sp.GetRequiredService<TmdbClient>();
        var resolvePosters = tmdb.Enabled && !args.Contains("--no-posters");
        if (!tmdb.Enabled) Console.WriteLine("Tmdb__ApiKey not set: skipping poster lookup.");

        if (resolvePosters)
        {
            Console.Write($"Looking up posters for {parsed.Titles.Count} titles ");
            var missing = new List<string>();
            foreach (var t in parsed.Titles)
            {
                var anime = t.Genres.Any(g => g.Contains("anime", StringComparison.OrdinalIgnoreCase));
                var best = await tmdb.FindBestAsync(t.Name, t.ReleaseYear, anime);
                if (best?.PosterPath is not null)
                {
                    t.TmdbId = best.Id;
                    t.TmdbMediaType = best.MediaType;
                    t.PosterPath = best.PosterPath;
                }
                else missing.Add(t.Name);
                Console.Write('.');
                await Task.Delay(30); // stay well under TMDB's rate limit
            }
            Console.WriteLine();
            foreach (var m in missing) parsed.Anomalies.Add($"no poster found for \"{m}\"");
        }

        await using var tx = await db.Database.BeginTransactionAsync();
        if (existing > 0)
        {
            await db.Titles.Where(t => t.List == TitleList.Watched).ExecuteDeleteAsync();
            await db.Releases.ExecuteDeleteAsync();
        }
        foreach (var t in parsed.Titles)
        {
            t.Watches = WatchSummary.FromSummary(t);
            WatchSummary.Apply(t);
        }
        db.Titles.AddRange(parsed.Titles);
        await db.SaveChangesAsync();
        // The sheet's formats, prices and CeX links become releases (now that the titles have ids).
        var plan = ReleaseConversion.Plan(parsed.Titles.Select((t, i) =>
            new ReleaseConversion.Shelf(t.Id, t.Name, parsed.Shelves[i].Formats, parsed.Shelves[i].PricePaid, parsed.Shelves[i].CexLinks)));
        foreach (var p in plan)
        {
            p.Release.TitleLinks = p.TitleIds.Select(id => new TitleRelease { TitleId = id }).ToList();
            db.Releases.Add(p.Release);
        }
        await db.SaveChangesAsync();
        await tx.CommitAsync();

        Console.WriteLine($"Imported {parsed.Titles.Count} titles and {plan.Count} releases{(existing > 0 ? $" (replaced {existing} titles)" : "")}.");
        if (parsed.Anomalies.Count > 0)
        {
            Console.WriteLine($"{parsed.Anomalies.Count} things to check:");
            foreach (var a in parsed.Anomalies) Console.WriteLine("  - " + a);
        }
        return 0;
    }

    private static async Task<int> CreateUserAsync(IServiceProvider sp, string[] args)
    {
        if (args.Length == 0 || args[0].StartsWith("--")) throw new CliException("Usage: create-user <username> [--role Admin|Editor]");
        var userName = args[0];
        var role = Option(args, "--role") ?? Roles.Admin;
        if (!Roles.All.Contains(role)) throw new CliException("Role must be Admin or Editor.");

        var users = sp.GetRequiredService<UserManager<AppUser>>();
        if (await users.FindByNameAsync(userName) is not null) throw new CliException($"User '{userName}' already exists.");

        var password = ReadPassword("Password: ");
        if (!Console.IsInputRedirected && ReadPassword("Confirm:  ") != password) throw new CliException("Passwords don't match.");

        var user = new AppUser { UserName = userName, LockoutEnabled = true };
        var result = await users.CreateAsync(user, password);
        if (!result.Succeeded) throw new CliException(string.Join(Environment.NewLine, result.Errors.Select(e => e.Description)));
        await users.AddToRoleAsync(user, role);
        Console.WriteLine($"Created {role} '{userName}'. Sign in on the site and you'll be asked to set up MFA.");
        return 0;
    }

    /// <summary>cex-add &lt;link&gt; [&lt;link&gt; …]: track CeX products on the stock tracker page.</summary>
    private static async Task<int> CexAddAsync(IServiceProvider sp, string[] links)
    {
        if (links.Length == 0) throw new CliException("Usage: cex-add <cex-link> [<cex-link> …]");
        var service = sp.GetRequiredService<CexItemsService>();
        var failed = 0;
        foreach (var link in links)
        {
            var result = await service.AddAsync(link, null);
            Console.WriteLine(result switch
            {
                CexItemsService.Added { Item.Title: null } a => $"  + {a.Item.Sku} (its name and price come with the next cexupdate)",
                CexItemsService.Added a => $"  + {a.Item.Title} (£{a.Item.SellPrice})",
                CexItemsService.Duplicate d => $"  = already tracked: {d.Existing.Title}",
                CexItemsService.NotFound n => $"  ! CeX doesn't know {n.Sku}",
                CexItemsService.Invalid i => $"  ! {link}: {i.Message}",
                _ => "  ?",
            });
            if (result is CexItemsService.NotFound or CexItemsService.Invalid) failed++;
            await Task.Delay(300);
        }
        return failed == 0 ? 0 : 1;
    }

    /// <summary>
    /// fill-years [--dry-run]: a release year for every title without one, from TMDB.
    /// <list type="bullet">
    /// <item>A title linked to TMDB takes that film's (or series') year. If its cover isn't one of that film's
    /// posters, it gets the film's main poster, so the cover always matches the film.</item>
    /// <item>One without a link is looked up by name: the most popular film (or series, for a series) of that
    /// name, unless one of the results has the cover it already shows. It's linked to that one, and its cover,
    /// year and TMDB details come from it.</item>
    /// </list>
    /// Linked titles whose name finds a much more popular film are listed to check, not changed.
    /// </summary>
    private static async Task<int> FillYearsAsync(IServiceProvider sp, string[] args)
    {
        var dryRun = args.Contains("--dry-run");
        var tmdb = sp.GetRequiredService<TmdbClient>();
        if (!tmdb.Enabled) throw new CliException("Tmdb__ApiKey isn't set.");
        var db = sp.GetRequiredService<MoviesDbContext>();
        var titles = await db.Titles.Where(t => t.ReleaseYear == null).OrderBy(t => t.Name).ToListAsync();
        Console.WriteLine($"{titles.Count} titles without a release year{(dryRun ? " (dry run: nothing is saved)" : "")}.");

        int filled = 0, covers = 0, linked = 0;
        var problems = new List<string>();
        var check = new List<string>();
        foreach (var t in titles)
        {
            var mediaType = t.Type == TitleType.Series ? "tv" : "movie";
            try
            {
                var byName = (await tmdb.SearchAsync(t.Name)).Where(r => r.MediaType == mediaType)
                    .OrderByDescending(r => r.Popularity ?? 0).ToList();
                var note = "";
                if (t.TmdbId is null || t.TmdbMediaType is null)
                {
                    var pick = byName.FirstOrDefault(r => t.PosterPath is not null && r.PosterPath == t.PosterPath) ?? byName.FirstOrDefault();
                    if (pick is null)
                    {
                        problems.Add($"{t.Name}: nothing on TMDB by that name");
                        continue;
                    }
                    (t.TmdbId, t.TmdbMediaType) = (pick.Id, mediaType);
                    t.TmdbSyncedAt = null;
                    linked++;
                    note += $" linked to {mediaType}/{pick.Id} “{pick.DisplayTitle}”";
                }
                else if (byName.FirstOrDefault() is { } top && top.Id != t.TmdbId
                         && byName.FirstOrDefault(r => r.Id == t.TmdbId) is var mine
                         && (mine is null || (mine.Popularity ?? 0) * 5 < (top.Popularity ?? 0)))
                    check.Add($"{t.Name}: linked to {t.TmdbMediaType}/{t.TmdbId}, but the most popular “{top.DisplayTitle}” ({top.Date?[..Math.Min(4, top.Date.Length)]}) is {mediaType}/{top.Id}");

                var d = await tmdb.GetDetailsAsync(t.TmdbMediaType!, t.TmdbId!.Value);
                if (d is null)
                {
                    problems.Add($"{t.Name}: TMDB has nothing at {t.TmdbMediaType}/{t.TmdbId}");
                    continue;
                }
                if (d.Year is null)
                {
                    problems.Add($"{t.Name}: TMDB has no release date for {t.TmdbMediaType}/{t.TmdbId}");
                    continue;
                }
                t.ReleaseYear = d.Year;
                filled++;
                var posters = await tmdb.GetPosterPathsAsync(t.TmdbMediaType!, t.TmdbId.Value);
                if (d.PosterPath is not null && (t.PosterPath is null || !posters.Contains(t.PosterPath)))
                {
                    t.PosterPath = d.PosterPath;
                    covers++;
                    note += " · new cover";
                }
                TmdbMetadataService.Apply(t, d);
                Console.WriteLine($"  {t.Name} → {d.Year}{note}");
            }
            catch (TmdbUnavailableException)
            {
                problems.Add($"{t.Name}: TMDB couldn't be reached");
            }
            await Task.Delay(40); // well under TMDB's rate limit
        }

        if (!dryRun) await db.SaveChangesAsync();
        Console.WriteLine($"{(dryRun ? "Would fill" : "Filled")} {filled} release years ({linked} newly linked to TMDB, {covers} covers changed to match).");
        if (problems.Count > 0)
        {
            Console.WriteLine($"{problems.Count} left without a year:");
            foreach (var p in problems) Console.WriteLine("  - " + p);
        }
        if (check.Count > 0)
        {
            Console.WriteLine($"{check.Count} TMDB links to check (left as they are):");
            foreach (var c in check) Console.WriteLine("  - " + c);
        }
        return 0;
    }

    private static string ReadPassword(string prompt)
    {
        if (Console.IsInputRedirected) return Console.ReadLine() ?? "";
        Console.Write(prompt);
        var chars = new System.Text.StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(intercept: true);
            if (key.Key == ConsoleKey.Enter) break;
            if (key.Key == ConsoleKey.Backspace) { if (chars.Length > 0) chars.Length--; }
            else if (!char.IsControl(key.KeyChar)) chars.Append(key.KeyChar);
        }
        Console.WriteLine();
        return chars.ToString();
    }

    private class CliException(string message) : Exception(message);
}
