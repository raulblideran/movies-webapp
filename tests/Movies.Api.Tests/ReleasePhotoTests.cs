using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Movies.Api.Data;
using Movies.Api.Services;
using SkiaSharp;

namespace Movies.Api.Tests;

public class ReleasePhotoTrimTests
{
    // A pack shot like CeX's: a dark case on a white background, with white artwork in the middle of the cover.
    internal static byte[] PackShot(int margin = 40)
    {
        using var bitmap = new SKBitmap(300, 400);
        using (var canvas = new SKCanvas(bitmap))
        {
            canvas.Clear(SKColors.White);
            using var dark = new SKPaint { Color = new SKColor(20, 40, 120) };
            canvas.DrawRect(SKRect.Create(margin, margin / 2, 300 - 2 * margin, 400 - margin), dark);
            using var white = new SKPaint { Color = SKColors.White };
            canvas.DrawRect(SKRect.Create(110, 150, 80, 100), white);
        }
        using var image = SKImage.FromBitmap(bitmap);
        using var data = image.Encode(SKEncodedImageFormat.Jpeg, 95);
        return data.ToArray();
    }

    [Fact]
    public void The_white_margin_goes_and_white_inside_the_cover_stays()
    {
        var (data, type) = ReleasePhotoService.Trim(PackShot())!.Value;
        Assert.Equal("image/jpeg", type);
        using var trimmed = SKBitmap.Decode(data);
        // the case was 220 × 360 (JPEG blurs its edge by a pixel or two)
        Assert.InRange(trimmed.Width, 216, 224);
        Assert.InRange(trimmed.Height, 356, 364);
        // the white square in the artwork is still there, in the middle
        var middle = trimmed.GetPixel(trimmed.Width / 2, trimmed.Height / 2);
        Assert.True(middle.Red > 230 && middle.Green > 230 && middle.Blue > 230);
        Assert.True(trimmed.GetPixel(5, 5).Blue < 200); // the corner is the case now, not white
    }

    [Fact]
    public void A_picture_without_a_margin_is_kept_as_it_is()
    {
        var original = PackShot(margin: 0);
        var (data, _) = ReleasePhotoService.Trim(original)!.Value;
        Assert.Same(original, data);
    }

    [Fact]
    public void Something_that_isnt_a_picture_is_nothing()
    {
        Assert.Null(ReleasePhotoService.Trim("<html>302 Found</html>"u8.ToArray()));
    }

    [Theory]
    [InlineData("https://uk.static.webuy.com/product_images/DVD/Blu-Ray Movies/1_l.jpg", true)]
    [InlineData("http://uk.static.webuy.com/x.jpg", false)]
    [InlineData("https://webuy.com.example.org/x.jpg", false)]
    [InlineData("https://uk.static.webuy.com:8443/x.jpg", false)]
    [InlineData("https://127.0.0.1/x.jpg", false)]
    public void Only_CeXs_picture_server_is_fetched(string url, bool fetched)
    {
        Assert.Equal(fetched, ReleasePhotoService.IsCexPicture(url, out _));
    }
}

public class ReleasePhotoTests(TestApp app) : IClassFixture<TestApp>
{
    private sealed class PictureServer(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
    {
        public List<Uri> Asked { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Asked.Add(request.RequestUri!);
            return Task.FromResult(answer(request));
        }
    }

    private static HttpResponseMessage Picture(byte[] data) =>
        new(HttpStatusCode.OK) { Content = new ByteArrayContent(data) { Headers = { ContentType = new("image/jpeg") } } };

    private static HttpResponseMessage Placeholder() =>
        new(HttpStatusCode.Found) { Headers = { Location = new Uri("https://uk.static.webuy.com/images/default/defimg1_l.jpg") } };

    private async Task<int> ReleaseAsync(string name, string? imageUrl)
    {
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
        var r = new PhysicalRelease { Name = name, ImageUrl = imageUrl };
        db.Releases.Add(r);
        await db.SaveChangesAsync();
        return r.Id;
    }

    private async Task<PictureServer> FillAsync(Func<HttpRequestMessage, HttpResponseMessage> answer, bool live = true)
    {
        var server = new PictureServer(answer);
        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<MoviesDbContext>();
        await new ReleasePhotoService(db, new HttpClient(server), Microsoft.Extensions.Options.Options.Create(new CexOptions { LiveCalls = live }), NullLogger<ReleasePhotoService>.Instance).FillAsync(TimeSpan.Zero);
        return server;
    }

    private async Task<JsonElement> GetAsync(int id) =>
        await app.CreateClient().GetFromJsonAsync<JsonElement>($"/api/releases/{id}");

    [Fact]
    public async Task CeXs_picture_is_stored_trimmed_once_and_served_from_here()
    {
        var link = "https://uk.static.webuy.com/product_images/DVD/Blu-Ray Movies/trim-test_l.jpg";
        var id = await ReleaseAsync("Trim test", link);
        // until it's fetched, the page uses CeX's own link
        Assert.Equal(link, (await GetAsync(id)).GetProperty("photoUrl").GetString());

        var server = await FillAsync(r => r.RequestUri!.AbsolutePath.Contains("trim-test") ? Picture(ReleasePhotoTrimTests.PackShot()) : Placeholder());
        Assert.Contains(server.Asked, u => u.AbsolutePath.Contains("trim-test"));

        var photoUrl = (await GetAsync(id)).GetProperty("photoUrl").GetString()!;
        Assert.StartsWith($"/api/releases/{id}/photo?v=", photoUrl);
        var photo = await app.CreateClient().GetAsync(photoUrl);
        Assert.Equal(HttpStatusCode.OK, photo.StatusCode);
        Assert.Equal("image/jpeg", photo.Content.Headers.ContentType?.MediaType);
        using var stored = SKBitmap.Decode(await photo.Content.ReadAsByteArrayAsync());
        Assert.InRange(stored.Width, 216, 224); // trimmed

        // a second run leaves it alone
        var again = await FillAsync(_ => throw new InvalidOperationException("shouldn't be asked again"));
        Assert.DoesNotContain(again.Asked, u => u.AbsolutePath.Contains("trim-test"));
    }

    [Fact]
    public async Task With_live_calls_off_no_picture_is_fetched()
    {
        var link = "https://uk.static.webuy.com/product_images/DVD/Blu-Ray Movies/calls-off-test_l.jpg";
        var id = await ReleaseAsync("Calls off", link);
        var server = await FillAsync(_ => Picture(ReleasePhotoTrimTests.PackShot()), live: false);
        Assert.Empty(server.Asked);
        Assert.Equal(link, (await GetAsync(id)).GetProperty("photoUrl").GetString()); // still CeX's own link
    }

    [Fact]
    public async Task CeXs_placeholder_means_no_picture()
    {
        var id = await ReleaseAsync("No picture", "https://uk.static.webuy.com/product_images/DVD/Blu-Ray Kids/missing-test_l.jpg");
        await FillAsync(r => r.RequestUri!.AbsolutePath.Contains("missing-test") ? Placeholder() : Picture(ReleasePhotoTrimTests.PackShot()));
        Assert.Equal(JsonValueKind.Null, (await GetAsync(id)).GetProperty("photoUrl").ValueKind);
        Assert.Equal(HttpStatusCode.NotFound, (await app.CreateClient().GetAsync($"/api/releases/{id}/photo")).StatusCode);
    }

    [Fact]
    public async Task A_picture_from_anywhere_else_isnt_fetched()
    {
        var link = "https://pictures.example.org/elsewhere-test.jpg";
        var id = await ReleaseAsync("Elsewhere", link);
        var server = await FillAsync(_ => Picture(ReleasePhotoTrimTests.PackShot()));
        Assert.DoesNotContain(server.Asked, u => u.Host == "pictures.example.org");
        Assert.Equal(link, (await GetAsync(id)).GetProperty("photoUrl").GetString());
    }
}
