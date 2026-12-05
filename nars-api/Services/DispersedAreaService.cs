using System.Data;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using NarsApi.Data;
using NarsApi.Infrastructure;
using NarsApi.Models;

namespace NarsApi.Services;

public sealed class DispersedAreaService(
    IDbContextFactory<AppDbContext> dbFactory,
    IDateTimeProvider timeProvider,
    IMemoryCache cache,
    ILogger<DispersedAreaService> logger)
    : IDispersedAreaService
{
    private const string DefaultLabel = "Dispersed Area";
    private const string GenericErrorMessage = "An error occurred during dispersed area recomputation.";

    // TTL-based cache entries per (user, commune). Entries auto-expire after 1
    // hour instead of accumulating forever, bounded by IMemoryCache's internal
    // size limit and the sliding expiration.
    private static readonly TimeSpan ErrorCacheDuration = TimeSpan.FromHours(1);

    private static string ErrorCacheKey(Guid userId, int communeId) => $"dispersed-error:{userId}:{communeId}";

    private sealed record ErrorEntry(DateTimeOffset Timestamp, string Message);

    public (DateTimeOffset Timestamp, string Message)? GetLastError(Guid userId, int communeId)
    {
        if (cache.TryGetValue<ErrorEntry>(ErrorCacheKey(userId, communeId), out var entry) && entry is not null)
        {
            return (entry.Timestamp, entry.Message);
        }
        return null;
    }

    /// <summary>
    /// Recomputes dispersed areas for the given user and commune.
    /// Returns the recomputed dispersed-area GeoJSON, or <c>null</c> on failure.
    /// </summary>
    public async Task<string?> RefreshAsync(Guid userId, int communeId, CancellationToken cancellationToken = default)
    {
        cache.Remove(ErrorCacheKey(userId, communeId));

        try
        {
            await using var db = await dbFactory.CreateDbContextAsync(cancellationToken);
            var conn = db.Database.GetDbConnection();

            string? dispersedGeoJson = null;
            await using var handle = await conn.EnsureOpenAsync(cancellationToken);

            var areaTable = FeatureTypeRegistry.ValidateTableName(
                FeatureTypeRegistry.GetDescriptor(FeatureTypes.Area)?.TableName ?? "areas");
            await using var cmd = conn.CreateCommand();
#pragma warning disable S2077 // Table name is allowlist-validated; parameters used for values
            cmd.CommandText = $@"
                WITH
                boundary AS (
                    SELECT geometry AS geom
                    FROM communes_boundaries
                    WHERE commune_id = @cid
                ),
                urban AS (
                    SELECT ST_Union({SqlFragments.PolygonFromData}) AS geom
                    FROM {areaTable} f
                    WHERE f.user_id = @uid
                      AND f.layer  IN ({SqlFragments.UrbanAreaLayersSqlIn})
                )
                SELECT ST_AsGeoJSON(
                    ST_Difference(
                        boundary.geom,
                        COALESCE(urban.geom, ST_GeomFromText('GEOMETRYCOLLECTION EMPTY', 4326))
                    ),
                    6
                )
                FROM boundary LEFT JOIN urban ON true";
#pragma warning restore S2077

            SqlFragments.AddParam(cmd, "@cid", communeId);
            SqlFragments.AddParam(cmd, "@uid", userId);

            // CommandBehavior.SequentialAccess streams the large GeoJSON column
            // instead of buffering it in Npgsql's internal buffer.
            await using var reader = await cmd.ExecuteReaderAsync(CommandBehavior.SequentialAccess, cancellationToken);
            if (await reader.ReadAsync(cancellationToken) && !await reader.IsDBNullAsync(0, cancellationToken))
            {
                dispersedGeoJson = await reader.GetTextReader(0).ReadToEndAsync(cancellationToken);
            }

            if (dispersedGeoJson is null)
            {
                // Boundary exists but produced no dispersed geometry: recomputation
                // succeeded with an empty result. A null fallback also lets a
                // boundary-less commune return in a catch as a failure below.
                return dispersedGeoJson;
            }

            await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken);

            await db.Areas
                .Where(f => f.UserId == userId &&
                            f.Layer == FeatureTypes.AreaLayers.Dispersed)
                .ExecuteDeleteAsync(cancellationToken);

            // Extract per-polygon coordinate rings for SqlFragments.PolygonFromData
            // compatibility (reads f.data::jsonb->'coordinates').
            // For MultiPolygon results (common with Algerian communes), ALL rings are
            // stored so PostGIS spatial queries see the complete dispersed geometry.
            // The full GeoJSON is also kept in 'geometry' for frontend rendering.
            using var geoDoc = JsonDocument.Parse(dispersedGeoJson);
            var allRings = ExtractAllRings(geoDoc.RootElement);
            // coordinates = flat list of rings; for a simple Polygon this is a
            // single-element list, for MultiPolygon it has one ring per polygon.
            var coordinates = allRings.Count == 1 ? (object)allRings[0] : allRings;

            db.Areas.Add(new Area
            {
                UserId = userId,
                Layer = FeatureTypes.AreaLayers.Dispersed,
                Label = DefaultLabel,
                Data = JsonSerializer.Serialize(new
                {
                    type = FeatureTypes.Area,
                    label = DefaultLabel,
                    layer = "dispersed",
                    geometry = dispersedGeoJson,
                    coordinates,
                }),
            });
            await db.SaveChangesAsync(cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return dispersedGeoJson;
        }
        catch (Exception ex) when (ex is not OperationCanceledException
            and not OutOfMemoryException and not StackOverflowException)
        {
            RecordError(userId, communeId);

            logger.LogError(ex, "DispersedAreaService refresh failed for user {UserId}, commune {CommuneId}", userId, communeId);
            return null;
        }
    }

    private void RecordError(Guid userId, int communeId) => cache.Set(
            ErrorCacheKey(userId, communeId),
            new ErrorEntry(timeProvider.UtcNow, GenericErrorMessage),
            new MemoryCacheEntryOptions
            {
                AbsoluteExpirationRelativeToNow = ErrorCacheDuration,
            });

    /// <summary>
    /// Extracts polygon coordinates from a GeoJSON geometry as a list of
    /// {lat, lng} ring arrays — the format expected by
    /// <see cref="SqlFragments.PolygonFromData"/>.
    ///
    /// For Polygon: returns all rings (outer + interior holes).
    /// For MultiPolygon: returns all rings from ALL constituent polygons
    /// (outer + interior holes for each), so that spatial queries see the
    /// complete dispersed geometry including holes, not just the outer shells.
    /// </summary>
    internal static List<List<object>> ExtractAllRings(JsonElement geo)
    {
        var result = new List<List<object>>();
        if (!geo.TryGetProperty("type", out var typeProp))
        {
            return result;
        }

        var geomType = typeProp.GetString();

        if (geomType == "Polygon" && geo.TryGetProperty("coordinates", out var coords))
        {
            foreach (var ring in coords.EnumerateArray())
            {
                result.Add(RingToLatLngList(ring));
            }
        }
        else if (geomType == "MultiPolygon" && geo.TryGetProperty("coordinates", out var multiCoords))
        {
            foreach (var polygon in multiCoords.EnumerateArray())
            {
                foreach (var ring in polygon.EnumerateArray())
                {
                    result.Add(RingToLatLngList(ring));
                }
            }
        }

        return result;
    }

    private static List<object> RingToLatLngList(JsonElement ring)
    {
        var points = new List<object>();
        foreach (var point in ring.EnumerateArray())
        {
            var arr = point.EnumerateArray().ToArray();
            if (arr.Length >= 2)
            {
                points.Add(new { lng = arr[0].GetDouble(), lat = arr[1].GetDouble() });
            }
        }
        return points;
    }
}
