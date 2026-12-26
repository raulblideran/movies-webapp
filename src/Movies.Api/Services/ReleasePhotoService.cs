using System.Net;
using Microsoft.EntityFrameworkCore;
using Movies.Api.Data;
using SkiaSharp;

namespace Movies.Api.Services;

/// <summary>
/// Keeps our own copy of CeX's picture of each release (ReleasePhoto), with the white around CeX's pack shot
/// trimmed off so the cover fills its frame. It's fetched once per picture link: when a release is saved with a new
/// CeX link, and by the hourly CeX job for any it hasn't got yet (or whose link CeX changed). With Cex:LiveCalls off
/// nothing is fetched: copies already stored stay, and a release without one shows CeX's own link.
/// </summary>
public class ReleasePhotoService(MoviesDbContext db, HttpClient http, Microsoft.Extensions.Options.IOptions<CexOptions> options,
    ILogger<ReleasePhotoService> logger)
{
    public const int MaxBytes = 5 * 1024 * 1024;

    // After a 403 or 429 the picture server is left alone for a while, as the CeX price lookups are.
    private static DateTime _pausedUntil = DateTime.MinValue;
    public static bool Paused => DateTime.UtcNow < _pausedUntil;

    /// <summary>
    /// Makes sure the release's copy matches its CeX picture link: fetches and trims it when the link is new, and
    /// drops the copy when the link goes. Returns false when the picture server couldn't be reached or refused, so
    /// it's tried again later. The caller saves.
    /// </summary>
    public async Task<bool> RefreshAsync(PhysicalRelease r, CancellationToken ct = default)
    {
        if (r.ImageUrl is null)
        {
            if (r.PhotoSource is not null || r.PhotoUpdatedAt is not null) await ForgetAsync(r, ct);
            return true;
        }
        if (r.PhotoSource == r.ImageUrl) return true;
        if (Paused || !options.Value.LiveCalls) return false;
        if (!IsCexPicture(r.ImageUrl, out var uri))
        {
            // not one of CeX's: left to load from where it is
            logger.LogWarning("Release {Id}: not fetching a picture from {Url}", r.Id, r.ImageUrl);
            return true;
        }

        byte[]? data;
        try
        {
            using var resp = await http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ct);
            if (resp.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
            {
                _pausedUntil = DateTime.UtcNow.AddHours(6);
                logger.LogWarning("CeX's picture server answered {Status}: leaving it alone for 6 hours", (int)resp.StatusCode);
                return false;
            }
            // CeX redirects a missing picture to its "no image" placeholder; that's no picture, not one to keep
            if ((int)resp.StatusCode is >= 300 and < 400 || resp.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.Gone)
                data = null;
            else if (!resp.IsSuccessStatusCode)
                return false;
            else
                data = await ReadUpToAsync(resp, ct);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException && !ct.IsCancellationRequested)
        {
            logger.LogInformation("Release {Id}: couldn't fetch CeX's picture ({Message})", r.Id, ex.Message);
            return false;
        }

        var trimmed = data is null ? null : Trim(data);
        var photo = await db.ReleasePhotos.FirstOrDefaultAsync(p => p.ReleaseId == r.Id, ct);
        if (trimmed is null)
        {
            if (photo is not null) db.ReleasePhotos.Remove(photo);
            r.PhotoUpdatedAt = null;
        }
        else
        {
            if (photo is null) db.ReleasePhotos.Add(new ReleasePhoto { ReleaseId = r.Id, Release = r, ContentType = trimmed.Value.Type, Data = trimmed.Value.Data });
            else (photo.ContentType, photo.Data) = (trimmed.Value.Type, trimmed.Value.Data);
            r.PhotoUpdatedAt = DateTime.UtcNow;
        }
        r.PhotoSource = r.ImageUrl;
        return true;
    }

    /// <summary>
    /// Fetches the copies still missing (new links, or links CeX changed), a pause between each. Returns how many
    /// releases were brought up to date.
    /// </summary>
    public async Task<int> FillAsync(TimeSpan pause, CancellationToken ct = default)
    {
        var todo = await db.Releases
            .Where(r => (r.ImageUrl != null && r.ImageUrl != r.PhotoSource) || (r.ImageUrl == null && r.PhotoSource != null))
            .OrderBy(r => r.Id)
            .ToListAsync(ct);
        var done = 0;
        foreach (var r in todo)
        {
            var fetched = r.ImageUrl is not null;
            if (fetched && (Paused || !options.Value.LiveCalls)) continue; // dropping a copy needs no CeX
            if (await RefreshAsync(r, ct))
            {
                await db.SaveChangesAsync(ct);
                done++;
            }
            if (fetched && pause > TimeSpan.Zero) await Task.Delay(pause, ct);
        }
        if (todo.Count > 0) logger.LogInformation("Stored CeX's pictures for {Done}/{Total} releases", done, todo.Count);
        return done;
    }

    private async Task ForgetAsync(PhysicalRelease r, CancellationToken ct)
    {
        await db.ReleasePhotos.Where(p => p.ReleaseId == r.Id).ExecuteDeleteAsync(ct);
        r.PhotoSource = null;
        r.PhotoUpdatedAt = null;
    }

    /// <summary>Only CeX's own picture server, over https: the link comes from CeX's answers, but still.</summary>
    public static bool IsCexPicture(string url, out Uri uri) =>
        Uri.TryCreate(url.Replace(" ", "%20"), UriKind.Absolute, out uri!)
        && uri.Scheme == Uri.UriSchemeHttps
        && uri.IsDefaultPort
        && (uri.Host == "webuy.com" || uri.Host.EndsWith(".webuy.com", StringComparison.OrdinalIgnoreCase));

    private static async Task<byte[]?> ReadUpToAsync(HttpResponseMessage resp, CancellationToken ct)
    {
        if (resp.Content.Headers.ContentLength > MaxBytes) return null;
        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await stream.ReadAsync(chunk, ct)) > 0)
        {
            if (buffer.Length + read > MaxBytes) return null;
            buffer.Write(chunk, 0, read);
        }
        return buffer.ToArray();
    }

    // ---------- trimming ----------

    // A pixel is white when every channel is at least this (JPEG leaves a little noise in CeX's white).
    private const int White = 232;
    // A row or column still counts as margin with up to this share of pixels that aren't white.
    private const double Noise = 0.01;
    // Never more than this off any one side.
    private const double MaxSide = 0.35;

    /// <summary>
    /// The picture with the white margin around it trimmed off: whole rows and columns of white are peeled off each
    /// edge, stopping at the first one with anything else in it (the case's edge, banner or spine), so white inside
    /// the cover stays. Returns the original bytes when there's nothing to trim, and null when it isn't a picture.
    /// </summary>
    public static (byte[] Data, string Type)? Trim(byte[] data)
    {
        if (ReleaseCover.Sniff(data) is not { } type) return null;
        using var bitmap = SKBitmap.Decode(data);
        if (bitmap is null || bitmap.Width < 2 || bitmap.Height < 2) return null;
        var box = MarginBox(bitmap);
        if (box.Left == 0 && box.Top == 0 && box.Right == bitmap.Width && box.Bottom == bitmap.Height) return (data, type);

        using var cropped = new SKBitmap();
        if (!bitmap.ExtractSubset(cropped, box)) return (data, type);
        using var image = SKImage.FromBitmap(cropped);
        // JPEGs stay JPEGs; anything else (it may have transparency) becomes a PNG
        var jpeg = type == "image/jpeg";
        using var encoded = image.Encode(jpeg ? SKEncodedImageFormat.Jpeg : SKEncodedImageFormat.Png, 90);
        return encoded is null ? (data, type) : (encoded.ToArray(), jpeg ? "image/jpeg" : "image/png");
    }

    /// <summary>The part of the picture inside its white margin.</summary>
    public static SKRectI MarginBox(SKBitmap b)
    {
        int w = b.Width, h = b.Height;
        bool IsWhite(int x, int y)
        {
            var c = b.GetPixel(x, y);
            // see-through counts as white too
            return c.Alpha < 16 || (c.Red >= White && c.Green >= White && c.Blue >= White);
        }
        bool Row(int y, int x0, int x1)
        {
            int bad = 0, allowed = (int)((x1 - x0) * Noise);
            for (var x = x0; x < x1; x++) if (!IsWhite(x, y) && ++bad > allowed) return false;
            return true;
        }
        bool Column(int x, int y0, int y1)
        {
            int bad = 0, allowed = (int)((y1 - y0) * Noise);
            for (var y = y0; y < y1; y++) if (!IsWhite(x, y) && ++bad > allowed) return false;
            return true;
        }

        int top = 0, bottom = h, left = 0, right = w;
        while (top < h * MaxSide && Row(top, 0, w)) top++;
        while (h - bottom < h * MaxSide && Row(bottom - 1, 0, w)) bottom--;
        while (left < w * MaxSide && Column(left, top, bottom)) left++;
        while (w - right < w * MaxSide && Column(right - 1, top, bottom)) right--;
        return new SKRectI(left, top, right, bottom);
    }
}
