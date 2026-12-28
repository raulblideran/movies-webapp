using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Movies.Api.Tests;

/// <summary>The og: tags chat apps read: the title's own on its link, the site's anywhere else.</summary>
public class LinkPreviewTests : IClassFixture<TestApp>
{
    private readonly TestApp _app;
    public LinkPreviewTests(TestApp app) => _app = app;

    private async Task<int> AddAsync(string user, object title)
    {
        await _app.CreateUserAsync(user, "correct-horse-battery", "Editor");
        var client = await _app.SignedInWithMfaAsync(user, "correct-horse-battery");
        var resp = await client.PostAsJsonAsync("/api/titles", title);
        Assert.Equal(HttpStatusCode.Created, resp.StatusCode);
        return (await resp.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetInt32();
    }

    private async Task<string> PageAsync(string url)
    {
        var html = await _app.CreateClient().GetStringAsync(url);
        Assert.DoesNotContain("{{meta}}", html);
        return html;
    }

    private static string Tag(string html, string name) =>
        WebUtility.HtmlDecode(Regex.Match(html, $"<meta (?:property|name)=\"{Regex.Escape(name)}\" content=\"([^\"]*)\"").Groups[1].Value);

    [Fact]
    public async Task A_watched_titles_link_previews_that_title()
    {
        var id = await AddAsync("lp-watched", new { name = "Alien", type = "Film", releaseYear = 1979, rating = 9, watchCount = 3, posterPath = "/alien.jpg", comments = "A private thought" });
        var html = await PageAsync($"/?title={id}");
        Assert.Equal("Alien (1979)", Tag(html, "og:title"));
        Assert.Equal("Rated 9/10 · Watched 3 times", Tag(html, "og:description"));
        Assert.Equal($"http://localhost/?title={id}", Tag(html, "og:url"));
        Assert.Equal("https://image.tmdb.org/t/p/w780/alien.jpg", Tag(html, "og:image"));
        Assert.DoesNotContain("A private thought", html);
    }

    [Fact]
    public async Task A_watchlist_title_says_so_and_links_to_its_own_page()
    {
        var id = await AddAsync("lp-watchlist", new { name = "Coco 2", type = "Film", list = "Watchlist" });
        var html = await PageAsync($"/watchlist?title={id}");
        Assert.Equal("Coco 2", Tag(html, "og:title"));
        Assert.Equal("On the watchlist", Tag(html, "og:description"));
        Assert.Equal($"http://localhost/watchlist?title={id}", Tag(html, "og:url"));
        Assert.Equal("http://localhost/icons/icon-512.png", Tag(html, "og:image"));
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/watchlist")]
    [InlineData("/?title=999999")]
    [InlineData("/?title=nonsense")]
    public async Task Any_other_link_previews_the_site(string url) =>
        Assert.Equal("Movie & Series Watchlog", Tag(await PageAsync(url), "og:title"));

    [Fact]
    public async Task Names_are_encoded_and_one_titles_tags_never_stick_to_the_next()
    {
        const string name = "\"><script>alert(1)</script>";
        var id = await AddAsync("lp-encoded", new { name, type = "Film" });
        var html = await PageAsync($"/?title={id}");
        Assert.DoesNotContain("<script>alert(1)", html);
        Assert.Equal(name, Tag(html, "og:title"));

        Assert.Equal("Movie & Series Watchlog", Tag(await PageAsync("/"), "og:title"));
    }
}
