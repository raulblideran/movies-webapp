using System.Globalization;
using System.Net;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Movies.Api.Data;

namespace Movies.Api;

/// <summary>
/// The og: tags a chat app reads to preview a link: the film's for /?title=12 and /watchlist?title=12, otherwise the
/// site's own. They fill {{meta}} in the page's head on every request, since they depend on the link.
/// </summary>
public static class LinkPreview
{
    public const string Placeholder = "{{meta}}";
    private const string SiteName = "Movie & Series Watchlog";
    private const string TmdbImages = "https://image.tmdb.org/t/p/w780";

    public static async Task<string> TagsAsync(HttpContext ctx, MoviesDbContext db)
    {
        var site = $"{ctx.Request.Scheme}://{ctx.Request.Host}";
        if (int.TryParse(ctx.Request.Query["title"], NumberStyles.None, CultureInfo.InvariantCulture, out var id))
        {
            var t = await db.Titles.Where(t => t.Id == id)
                .Select(t => new { t.Name, t.ReleaseYear, t.List, t.Rating, t.WatchCount, t.BackdropPath, t.PosterPath })
                .FirstOrDefaultAsync(ctx.RequestAborted);
            if (t is not null)
            {
                var watchlist = t.List == TitleList.Watchlist;
                var artwork = t.BackdropPath ?? t.PosterPath;
                return Tags(
                    t.ReleaseYear is { } year ? $"{t.Name} ({year})" : t.Name,
                    watchlist ? "On the watchlist" : Verdict(t.Rating, t.WatchCount),
                    $"{site}{(watchlist ? "/watchlist" : "/")}?title={id}",
                    artwork is null ? $"{site}/icons/icon-512.png" : TmdbImages + artwork,
                    large: t.BackdropPath is not null);
            }
        }
        return Tags(SiteName, "Films and series, watched and still to watch", site + ctx.Request.Path, $"{site}/icons/icon-512.png", large: false);
    }

    private static string Verdict(decimal? rating, int watches)
    {
        var parts = new List<string>();
        if (rating is { } r) parts.Add($"Rated {r.ToString("0.##", CultureInfo.InvariantCulture)}/10");
        if (watches > 0) parts.Add(watches == 1 ? "Watched once" : $"Watched {watches} times");
        return parts.Count > 0 ? string.Join(" · ", parts) : "On the watchlog";
    }

    private static string Tags(string title, string description, string url, string image, bool large)
    {
        var html = new StringBuilder();
        void Add(string attribute, string name, string content) =>
            html.Append($"<meta {attribute}=\"{name}\" content=\"{WebUtility.HtmlEncode(content)}\" />\n        ");
        Add("property", "og:type", "website");
        Add("property", "og:site_name", SiteName);
        Add("property", "og:title", title);
        Add("property", "og:description", description);
        Add("property", "og:url", url);
        Add("property", "og:image", image);
        Add("name", "twitter:card", large ? "summary_large_image" : "summary");
        return html.ToString().TrimEnd();
    }
}
