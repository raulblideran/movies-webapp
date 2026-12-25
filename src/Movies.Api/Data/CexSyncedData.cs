namespace Movies.Api.Data;

/// <summary>
/// CeX data fetched by the NUC's cex-sync.py and loaded with `cex-import`, for when CeX won't answer the server
/// itself (its firewall blocks the VPS since Dec 2026): the store list (Key "stores") and a tracked item's stock
/// near a place (Key "stock:{sku}:{lat}:{lon}").
/// </summary>
public class CexSyncedData
{
    public required string Key { get; set; }
    public string? Sku { get; set; }
    public double? Latitude { get; set; }
    public double? Longitude { get; set; }
    /// <summary>A List&lt;CexStore&gt; or List&lt;CexStoreStock&gt; as JSON.</summary>
    public required string Json { get; set; }
    public DateTime FetchedAt { get; set; }
}
