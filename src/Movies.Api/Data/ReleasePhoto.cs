namespace Movies.Api.Data;

/// <summary>
/// Our copy of CeX's picture of a release (PhysicalRelease.ImageUrl), with the white around the pack shot trimmed
/// off, so the page doesn't load it from CeX and every cover fills its frame. A table of its own, like ReleaseCover,
/// so listing releases never loads the pictures. Your own cover (ReleaseCover) still shows instead of it.
/// </summary>
public class ReleasePhoto
{
    public int ReleaseId { get; set; }
    public PhysicalRelease Release { get; set; } = null!;
    public required string ContentType { get; set; }
    public required byte[] Data { get; set; }
}
