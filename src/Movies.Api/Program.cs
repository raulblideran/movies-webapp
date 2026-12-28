using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Movies.Api;
using Movies.Api.Auth;
using Movies.Api.Data;
using Movies.Api.Endpoints;
using Movies.Api.Services;

var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;

builder.Services.AddDbContext<MoviesDbContext>(o =>
    o.UseSqlite(config.GetConnectionString("Movies") ?? "Data Source=movies.db"));

// Keys that protect auth cookies and MFA tokens. Must survive restarts, so keep them next to the DB.
var keysPath = config["DataProtection:KeysPath"] ?? Path.Combine(builder.Environment.ContentRootPath, "keys");
builder.Services.AddDataProtection()
    .SetApplicationName("movies-webapp")
    .PersistKeysToFileSystem(new DirectoryInfo(keysPath));

// ---- Identity: users, roles, lockout, TOTP MFA ----
builder.Services.Configure<AuthOptions>(config.GetSection("Auth"));
var requireMfa = config.GetValue("Auth:RequireMfa", true);

builder.Services
    .AddIdentity<AppUser, IdentityRole>(o =>
    {
        o.Password.RequiredLength = 12;
        o.Password.RequireNonAlphanumeric = false;
        o.Password.RequireUppercase = false;
        o.Password.RequireLowercase = false;
        o.Password.RequireDigit = false;
        o.Lockout.MaxFailedAccessAttempts = 5;
        o.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
        o.Lockout.AllowedForNewUsers = true;
        o.User.RequireUniqueEmail = false;
        o.SignIn.RequireConfirmedAccount = false;
    })
    .AddEntityFrameworkStores<MoviesDbContext>()
    .AddDefaultTokenProviders()
    .AddClaimsPrincipalFactory<AppClaimsPrincipalFactory>();

// Re-validate cookies against the DB every minute so locks/role changes/resets apply quickly.
builder.Services.Configure<SecurityStampValidatorOptions>(o => o.ValidationInterval = TimeSpan.FromMinutes(1));

void HardenCookie(CookieAuthenticationOptions o)
{
    o.Cookie.HttpOnly = true;
    o.Cookie.SameSite = SameSiteMode.Strict;
    o.Cookie.SecurePolicy = builder.Environment.IsDevelopment()
        ? CookieSecurePolicy.SameAsRequest
        : CookieSecurePolicy.Always;
}

builder.Services.ConfigureApplicationCookie(o =>
{
    HardenCookie(o);
    o.Cookie.Name = "movies.auth";
    o.ExpireTimeSpan = TimeSpan.FromDays(14);
    o.SlidingExpiration = true;
    // This is an API: answer with status codes instead of redirecting to a login page.
    o.Events.OnRedirectToLogin = ctx => { ctx.Response.StatusCode = 401; return Task.CompletedTask; };
    o.Events.OnRedirectToAccessDenied = ctx => { ctx.Response.StatusCode = 403; return Task.CompletedTask; };
});
builder.Services.Configure<CookieAuthenticationOptions>(IdentityConstants.TwoFactorUserIdScheme, o =>
{
    HardenCookie(o);
    o.Cookie.Name = "movies.2fa";
});
builder.Services.Configure<CookieAuthenticationOptions>(IdentityConstants.TwoFactorRememberMeScheme, o =>
{
    HardenCookie(o);
    o.Cookie.Name = "movies.2fa.remember";
    o.ExpireTimeSpan = TimeSpan.FromDays(30);
});

builder.Services.AddAuthorizationBuilder()
    .AddPolicy(Policies.SignedIn, p => p.RequireAuthenticatedUser())
    .AddPolicy(Policies.Editor, p =>
    {
        p.RequireAuthenticatedUser().RequireRole(Roles.Admin, Roles.Editor);
        if (requireMfa) p.RequireClaim(AppClaims.MfaEnrolled, "true");
    })
    .AddPolicy(Policies.Admin, p =>
    {
        p.RequireAuthenticatedUser().RequireRole(Roles.Admin);
        if (requireMfa) p.RequireClaim(AppClaims.MfaEnrolled, "true");
    });

// ---- rate limiting ----
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    static string Ip(HttpContext ctx) => ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown";
    o.AddPolicy("login", ctx => RateLimitPartition.GetFixedWindowLimiter(Ip(ctx),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy("cex", ctx => RateLimitPartition.GetFixedWindowLimiter(Ip(ctx),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 300, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy("tmdb", ctx => RateLimitPartition.GetFixedWindowLimiter(Ip(ctx),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1) }));
});

// ---- external services ----
builder.Services.AddMemoryCache();
builder.Services.Configure<TmdbOptions>(config.GetSection("Tmdb"));
builder.Services.AddHttpClient<TmdbClient>(c =>
{
    c.BaseAddress = new Uri("https://api.themoviedb.org/");
    c.Timeout = TimeSpan.FromSeconds(10);
});
builder.Services.AddScoped<TmdbMetadataService>();
builder.Services.AddScoped<ComingSoonService>();
builder.Services.AddHostedService<TmdbMetadataRefreshService>();
builder.Services.Configure<CexOptions>(config.GetSection("Cex"));
builder.Services.AddScoped<CexItemsService>();
builder.Services.AddHostedService<CexRefreshService>();
builder.Services.AddScoped<CexHistoryService>();
builder.Services.AddHostedService<CexHistoryRefreshService>();
builder.Services.AddScoped<CexImportService>();
builder.Services.AddHttpClient<CexClient>(c =>
{
    c.BaseAddress = new Uri("https://wss2.cex.uk.webuy.io/");
    c.Timeout = TimeSpan.FromSeconds(10);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (compatible; movies-webapp)");
});

// Our copies of CeX's pictures of releases (ReleasePhotoService). No redirects: CeX redirects a missing picture
// to its placeholder, which is no picture.
builder.Services.AddHttpClient<ReleasePhotoService>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(15);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (compatible; movies-webapp)");
}).ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
{
    AllowAutoRedirect = false,
    UseCookies = false,
    AutomaticDecompression = System.Net.DecompressionMethods.All,
});

// Covers found on other sites (a link pasted in the release editor): public internet only, see CoverFetcher.
builder.Services.AddHttpClient<CoverFetcher>(c =>
{
    c.Timeout = TimeSpan.FromSeconds(15);
    c.DefaultRequestHeaders.UserAgent.ParseAdd("Mozilla/5.0 (compatible; movies-webapp)");
}).ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
{
    ConnectCallback = CoverFetcher.ConnectPublicOnly,
    AllowAutoRedirect = true,
    MaxAutomaticRedirections = 3,
    UseCookies = false,
    AutomaticDecompression = System.Net.DecompressionMethods.All,
});

builder.Services.AddHttpClient<PostcodeClient>(c =>
{
    c.BaseAddress = new Uri("https://api.postcodes.io/");
    c.Timeout = TimeSpan.FromSeconds(10);
});

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new System.Text.Json.Serialization.JsonStringEnumConverter()));

// CLI runs: logs go to stderr, so commands that print JSON (cex-plan) keep stdout clean.
if (args.Length > 0 && Cli.IsCommand(args[0]))
    builder.Services.Configure<Microsoft.Extensions.Logging.Console.ConsoleLoggerOptions>(o =>
        o.LogToStandardErrorThreshold = LogLevel.Trace);

var app = builder.Build();

await Startup.MigrateAndSeedAsync(app.Services);

// CLI commands (import, create-user) run against the same DB and exit.
if (args.Length > 0 && Cli.IsCommand(args[0]))
    return await Cli.RunAsync(app.Services, args);

// Behind the Cloudflare Tunnel every request arrives from cloudflared, so take the visitor's IP
// (used by the login rate limiter) and scheme from Cloudflare's headers. Only enable this when
// the app's port is reachable solely through the tunnel.
if (config.GetValue("Proxy:TrustCloudflare", false))
{
    app.Use((ctx, next) =>
    {
        if (ctx.Request.Headers.TryGetValue("CF-Connecting-IP", out var ip)
            && System.Net.IPAddress.TryParse(ip, out var address))
            ctx.Connection.RemoteIpAddress = address;
        if (ctx.Request.Headers["X-Forwarded-Proto"] == "https")
            ctx.Request.Scheme = "https";
        return next();
    });
}

// Routing first so the "/" endpoint below (which renders index.html) wins over the static file.
app.UseRouting();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx =>
    {
        // Versioned script URLs (?v=<build>) never change, so they can be cached forever;
        // anything else is revalidated so a deploy shows up immediately.
        var versioned = ctx.Context.Request.Query.ContainsKey("v") && !app.Environment.IsDevelopment();
        ctx.Context.Response.Headers.CacheControl = versioned ? "public, max-age=31536000, immutable" : "no-cache";
    },
});
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.MapGet("/healthz", () => Results.Ok("ok"));
var buildInfo = typeof(Program).Assembly
    .GetCustomAttributes(typeof(System.Reflection.AssemblyMetadataAttribute), false)
    .OfType<System.Reflection.AssemblyMetadataAttribute>()
    .ToDictionary(a => a.Key, a => a.Value);
// BuildVersion is stamped in UTC; the footer shows it in UK time (BST in summer).
var buildVersion = DateTime.TryParseExact(buildInfo.GetValueOrDefault("BuildVersion"), "yyMMdd.HHmm",
        System.Globalization.CultureInfo.InvariantCulture,
        System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal, out var builtUtc)
    ? TimeZoneInfo.ConvertTimeFromUtc(builtUtc, UkTime.Zone).ToString("yyMMdd.HHmm", System.Globalization.CultureInfo.InvariantCulture)
    : "dev";
var buildStamp = buildInfo.GetValueOrDefault("BuildStamp") ?? buildVersion;
app.MapGet("/api/version", () => Results.Ok(new { version = buildVersion }));

// Pages are rendered from wwwroot with the version filled in and cache-busting script/stylesheet URLs.
// {{stamp}} is for URLs built at runtime (the theme stylesheets).
string RenderPage(string file) =>
    System.Text.RegularExpressions.Regex.Replace(
            File.ReadAllText(Path.Combine(app.Environment.WebRootPath, file)),
            @"(src|href)=""((?:js|css)/[\w./-]+\.(?:js|css))""",
            m => $"{m.Groups[1].Value}=\"{m.Groups[2].Value}?v={buildStamp}\"")
        .Replace("{{version}}", buildVersion)
        .Replace("{{stamp}}", buildStamp);
var renderedPages = new System.Collections.Concurrent.ConcurrentDictionary<string, string>();
string Rendered(string file) => app.Environment.IsDevelopment() ? RenderPage(file) : renderedPages.GetOrAdd(file, RenderPage);
IResult Page(HttpContext ctx, string file)
{
    ctx.Response.Headers.CacheControl = "no-cache";
    return Results.Content(Rendered(file), "text/html; charset=utf-8");
}
// The two pages a title's link opens: their link preview is filled in after the cached render, as it's the link's own.
async Task<IResult> TitlesPage(HttpContext ctx, MoviesDbContext db, string file)
{
    ctx.Response.Headers.CacheControl = "no-cache";
    return Results.Content(Rendered(file).Replace(LinkPreview.Placeholder, await LinkPreview.TagsAsync(ctx, db)), "text/html; charset=utf-8");
}
app.MapGet("/", (HttpContext ctx, MoviesDbContext db) => TitlesPage(ctx, db, "index.html"));
app.MapGet("/index.html", (HttpContext ctx, MoviesDbContext db) => TitlesPage(ctx, db, "index.html"));
app.MapGet("/cex", (HttpContext ctx) => Page(ctx, "cex.html"));
app.MapGet("/cex.html", (HttpContext ctx) => Page(ctx, "cex.html"));
app.MapGet("/releases", (HttpContext ctx) => Page(ctx, "releases.html"));
app.MapGet("/releases.html", (HttpContext ctx) => Page(ctx, "releases.html"));
app.MapGet("/stats", (HttpContext ctx) => Page(ctx, "stats.html"));
app.MapGet("/stats.html", (HttpContext ctx) => Page(ctx, "stats.html"));
app.MapGet("/titles/new", (HttpContext ctx) => Page(ctx, "edit.html"));
app.MapGet("/titles/{id:int}/edit", (HttpContext ctx) => Page(ctx, "edit.html"));
app.MapGet("/watchlist", (HttpContext ctx, MoviesDbContext db) => TitlesPage(ctx, db, "watchlist.html"));
app.MapGet("/watchlist.html", (HttpContext ctx, MoviesDbContext db) => TitlesPage(ctx, db, "watchlist.html"));
app.MapGet("/watchlist/new", (HttpContext ctx) => Page(ctx, "edit.html"));
app.MapGet("/watches", (HttpContext ctx) => Page(ctx, "watches.html"));
app.MapGet("/watches.html", (HttpContext ctx) => Page(ctx, "watches.html"));
app.MapGet("/people/{id:int}", (HttpContext ctx) => Page(ctx, "person.html"));

// The service worker carries the build stamp, so each deploy installs a new worker with a fresh cache.
// It must never be cached for long, or browsers would keep running an old one.
// {{shell}}: every script, style and picture the pages use, for the installed app's offline copy. Scripts and styles
// carry the same ?v= as in the pages.
string ShellFiles()
{
    var root = app.Environment.WebRootPath;
    var files = new[] { "css", "js", "img", "icons" }
        .SelectMany(dir => Directory.EnumerateFiles(Path.Combine(root, dir), "*", SearchOption.AllDirectories))
        .Where(f => Path.GetExtension(f) is ".css" or ".js" or ".wasm" or ".webp" or ".jpg" or ".png" or ".svg")
        .Select(f => "/" + Path.GetRelativePath(root, f).Replace('\\', '/'))
        .Select(f => f.StartsWith("/css/") || f.StartsWith("/js/") ? $"{f}?v={buildStamp}" : f)
        .Order(StringComparer.Ordinal);
    return System.Text.Json.JsonSerializer.Serialize(files);
}
string RenderServiceWorker() =>
    File.ReadAllText(Path.Combine(app.Environment.WebRootPath, "sw.js"))
        .Replace("\"{{shell}}\"", ShellFiles())
        .Replace("{{stamp}}", buildStamp)
        .Replace("{{environment}}", app.Environment.EnvironmentName);
var serviceWorker = new Lazy<string>(RenderServiceWorker);
app.MapGet("/sw.js", (HttpContext ctx) =>
{
    ctx.Response.Headers.CacheControl = "no-cache";
    var js = app.Environment.IsDevelopment() ? RenderServiceWorker() : serviceWorker.Value;
    return Results.Content(js, "text/javascript; charset=utf-8");
});
app.MapTitlesEndpoints();
app.MapWatchesEndpoints();
app.MapReleasesEndpoints();
app.MapExternalEndpoints();
app.MapAuthEndpoints();
app.MapUsersEndpoints();
app.MapCexTrackerEndpoints();

await app.RunAsync();
return 0;

public partial class Program;
