using System.Text.Json;
using Seyf.Core.Api;
using Xunit;

namespace Seyf.Core.Tests;

/// <summary>Request bodies in the exact form the API's DTOs accept (apps/api/src/storage/storage.dto.ts).</summary>
public sealed class WireFormatTests
{
    [Fact]
    public void FileModifiedAt_is_iso_utc_with_milliseconds()
    {
        var req = new CreateStorageRequest(Guid.NewGuid().ToString(), "k", new string('a', 64), "n", null, "text/plain", 3, 1, null,
            new DateTimeOffset(2026, 12, 6, 14, 30, 5, 123, TimeSpan.FromHours(4)).AddTicks(4567));
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(req, SeyfApi.Json));
        Assert.Equal("2026-12-06T10:30:05.123Z", doc.RootElement.GetProperty("fileModifiedAt").GetString());
        Assert.False(doc.RootElement.TryGetProperty("fileId", out _)); // null is left out, like the web client
    }

    [Fact]
    public void A_folder_request_without_a_date_leaves_it_out()
    {
        var req = new CreateStorageRequest(Guid.NewGuid().ToString(), "k", new string('a', 64), "n", null, "dir", null, null, null, null);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(req, SeyfApi.Json));
        Assert.False(doc.RootElement.TryGetProperty("fileModifiedAt", out _));
    }
}
