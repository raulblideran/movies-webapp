using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace Movies.Api.Tests;

/// <summary>A release's own barcode, for discs CeX has no listing for.</summary>
public class BarcodeTests : IClassFixture<TestApp>
{
    private readonly TestApp _app;
    public BarcodeTests(TestApp app) => _app = app;

    [Theory]
    [InlineData("4006381333931", "4006381333931")]
    [InlineData(" 4 006381-333931 ", "4006381333931")] // as it's printed
    [InlineData("036000291452", "036000291452")] // a US disc's 12
    [InlineData("96385074", "96385074")]
    [InlineData("4006381333932", null)] // one digit off
    [InlineData("400638133393", null)]
    [InlineData("abcdefghijklm", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void Only_whole_barcodes_count(string? text, string? expected) => Assert.Equal(expected, Barcode.Clean(text));

    [Fact]
    public async Task A_release_keeps_changes_and_loses_its_barcode()
    {
        await _app.CreateUserAsync("barcodes", "correct-horse-battery", "Editor");
        var client = await _app.SignedInWithMfaAsync("barcodes", "correct-horse-battery");
        object Body(string? barcode) => new { name = "Close", format = "BluRay", edition = "Standard", purchasedFrom = "Other", barcode };
        static async Task<JsonElement> Json(HttpResponseMessage r) => await r.Content.ReadFromJsonAsync<JsonElement>();

        var created = await client.PostAsJsonAsync("/api/releases", Body("4 006381 333931"));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var release = await Json(created);
        Assert.Equal("4006381333931", release.GetProperty("barcode").GetString());

        var url = $"/api/releases/{release.GetProperty("id").GetInt32()}";
        var bad = await client.PutAsJsonAsync(url, Body("4006381333932"));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
        Assert.True((await Json(bad)).GetProperty("errors").TryGetProperty("Barcode", out _));

        var cleared = await client.PutAsJsonAsync(url, Body(null));
        Assert.Equal(JsonValueKind.Null, (await Json(cleared)).GetProperty("barcode").ValueKind);
    }
}
