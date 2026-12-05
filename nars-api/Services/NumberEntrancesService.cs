using System.Data.Common;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using NarsApi.Data;
using NarsApi.DTOs;
using NarsApi.Infrastructure;
using NarsApi.Models;

namespace NarsApi.Services;

/// <summary>
/// Raised when a side's parity series is exhausted (no collision-free number is
/// available up to <see cref="GeometryHelper"/>'s cap). The whole batch must be
/// rolled back so partial numbering cannot leave gaps/duplicates behind.
/// </summary>
public sealed class NumberSeriesExhaustedException : InvalidOperationException
{
    public NumberSeriesExhaustedException(string side)
        : base($"The entrance-number series for side '{side}' is exhausted; no collision-free number is available.")
    {
    }
}

/// <summary>
/// Atomically assigns a dense, collision-free sequence of entrance numbers to an
/// ordered list of house entrances on one road.
///
/// The whole batch runs inside a single database transaction that first takes a
/// row lock on the road (<c>SELECT ... FOR UPDATE</c>). That lock is the
/// serialization anchor: two concurrent numbering batches on the same road block
/// on it, so each sees the other's committed numbers and the two batches produce
/// disjoint sequences. Without this, two clients numbering the same road would
/// both start from the same "next free number" and write duplicates (the stored
/// data column carries no unique constraint on the number).
/// </summary>
public sealed class NumberEntrancesService(IDbContextFactory<AppDbContext> dbFactory) : INumberEntrancesService
{
    private static readonly string HeTable = FeatureTypeRegistry.ValidateTableName(
        FeatureTypeRegistry.GetDescriptor(FeatureTypes.HouseEntrance)?.TableName ?? "house_entrances");

    public async Task<IReadOnlyList<NumberedEntrance>?> NumberAsync(
        Guid userId, Guid roadId, IReadOnlyList<Guid> entranceIds, CancellationToken ct)
    {
        await using var db = await dbFactory.CreateDbContextAsync(ct);
        var conn = db.Database.GetDbConnection();
        await using var handle = await conn.EnsureOpenAsync(ct);
        // Success path commits explicitly; on failure the awaited transaction
        // disposal rolls back, so nothing is partially written.
        await using var tx = await conn.BeginTransactionAsync(ct);

        // entrance id -> (side, stored data) for the entrances being numbered.
        var targets = new Dictionary<Guid, (string Side, string Data)>();
        var usedNumbers = new Dictionary<string, HashSet<int>>
        {
            ["left"] = [],
            ["right"] = [],
        };

        // Lock the road as the serialization anchor and verify ownership. Any
        // concurrent NumberAsync for the same road blocks here until we commit,
        // which is what makes the read-compute-write below atomic. The road's
        // geometry is read under the same lock so every side below is judged
        // against the exact polyline the numbers are sequenced along.
        List<(double Lat, double Lng)>? roadCoords;
        await using (var lockCmd = conn.CreateCommand())
        {
            lockCmd.Transaction = tx;
            lockCmd.CommandText = "SELECT data FROM roads WHERE id = @rid AND user_id = @uid FOR UPDATE";
            SqlFragments.AddParam(lockCmd, "@rid", roadId);
            SqlFragments.AddParam(lockCmd, "@uid", userId);
            await using var lockReader = await lockCmd.ExecuteReaderAsync(ct);
            if (!await lockReader.ReadAsync(ct))
            {
                return null; // road missing or not owned
            }

            roadCoords = TryParseRoadCoordinates(lockReader.IsDBNull(0) ? null : lockReader.GetString(0));
        }

        // Load all of this user's main-layer entrances on the road under the
        // same lock, so a concurrent per-entrance write cannot slip a number in
        // mid-batch. Entrances being numbered feed the side lookup; the other
        // (already-numbered) rows seed the used-number sets.
        var roadLayer = string.Empty;
        await using (var roadLayerCmd = conn.CreateCommand())
        {
            roadLayerCmd.Transaction = tx;
            roadLayerCmd.CommandText = "SELECT layer FROM roads WHERE id = @rid AND user_id = @uid";
            SqlFragments.AddParam(roadLayerCmd, "@rid", roadId);
            SqlFragments.AddParam(roadLayerCmd, "@uid", userId);
            roadLayer = (await roadLayerCmd.ExecuteScalarAsync(ct)) as string ?? string.Empty;
        }
        var useDistanceBasedNumbering = FeatureTypes.RoadLayers.DispersedSettlement.Contains(roadLayer);

        await using (var rowsCmd = conn.CreateCommand())
        {
            rowsCmd.Transaction = tx;
#pragma warning disable S2077 // Table name is allowlist-validated; values are parameterized
            rowsCmd.CommandText =
                $"SELECT id, data FROM {HeTable} " +
                "WHERE user_id = @uid AND road_id = @rid AND layer = @layer FOR UPDATE";
#pragma warning restore S2077
            SqlFragments.AddParam(rowsCmd, "@uid", userId);
            SqlFragments.AddParam(rowsCmd, "@rid", roadId);
            SqlFragments.AddParam(rowsCmd, "@layer", FeatureTypes.HouseEntranceLayers.Main);

            await using var reader = await rowsCmd.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                var id = reader.GetGuid(0);
                var data = reader.GetString(1);
                if (entranceIds.Contains(id))
                {
                    if (ResolveSide(data, roadCoords) is { } side)
                    {
                        targets[id] = (side, data);
                    }
                }
                else
                {
                    AddUsedNumbers(data, usedNumbers);
                }
            }
        }

        // Reject duplicate IDs: the loop below iterates entranceIds in order
        // and would number the same entrance twice, overwriting the first
        // assignment. Every requested entrance must also exist, belong to the
        // user, be on the road, and carry a valid side.
        if (entranceIds.Count != entranceIds.Distinct().Count()
            || targets.Count != entranceIds.Distinct().Count())
        {
            return null;
        }

        var results = new List<NumberedEntrance>(entranceIds.Count);
        foreach (var id in entranceIds)
        {
            if (!targets.TryGetValue(id, out var target))
            {
                return null;
            }

            var (side, data) = target;
            var suggested = GeometryHelper.SuggestEntranceNumber(side, usedNumbers[side]);
            if (suggested < 0)
            {
                throw new NumberSeriesExhaustedException(side);
            }

            // For dispersed-settlement roads, numbering is distance-based:
            // road distance from the main urban area to the entrance projection
            // + perpendicular distance (entrance to road). Rounded, no decimal.
            var distanceNumber = useDistanceBasedNumbering
                ? await TryComputeDistanceBasedNumberAsync(conn, tx, userId, roadId, id, ct)
                : null;
            if (distanceNumber.HasValue)
            {
                suggested = distanceNumber.Value;
                // ensure parity and avoid collisions
                if ((string.Equals(side, "left", StringComparison.OrdinalIgnoreCase) && suggested % 2 == 0)
                    || (string.Equals(side, "right", StringComparison.OrdinalIgnoreCase) && suggested % 2 != 0))
                {
                    suggested += 1;
                }
                while (suggested <= 0 || usedNumbers[side].Contains(suggested))
                {
                    suggested += 2;
                }
            }

            usedNumbers[side].Add(suggested);
            var label = suggested.ToString(CultureInfo.InvariantCulture);
            // Persist the authoritative side together with the number so the two
            // can never disagree (odd = left, even = right).
            var newData = HouseEntranceData.SetSide(
                HouseEntranceData.SetEntranceNumber(data, suggested, label), side);

            await UpdateEntranceAsync(conn, tx, id, userId, roadId, newData, ct);
            results.Add(new NumberedEntrance(id.ToString(), side, suggested, label));
        }

        await tx.CommitAsync(ct);
        return results;
    }

    private static async Task UpdateEntranceAsync(
        DbConnection conn, DbTransaction tx, Guid id, Guid userId, Guid roadId, string data, CancellationToken ct)
    {
        await using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
#pragma warning disable S2077 // Table name is allowlist-validated; values are parameterized
        cmd.CommandText = $"UPDATE {HeTable} SET data = @data::jsonb WHERE id = @id AND user_id = @uid AND road_id = @rid";
#pragma warning restore S2077
        SqlFragments.AddParam(cmd, "@data", data);
        SqlFragments.AddParam(cmd, "@id", id);
        SqlFragments.AddParam(cmd, "@uid", userId);
        SqlFragments.AddParam(cmd, "@rid", roadId);
        var affected = await cmd.ExecuteNonQueryAsync(ct);
        if (affected == 0)
        {
            throw new InvalidOperationException($"Entrance {id} could not be updated.");
        }
    }

    /// <summary>
    /// The side an entrance is numbered on. When the road geometry and the
    /// entrance position are both usable it is computed here, against the true
    /// closest point of the whole polyline, so a stale or missing stored side
    /// (e.g. after the road was reversed or the marker was moved) cannot produce
    /// the wrong odd/even parity. Otherwise the stored side is used as-is.
    /// </summary>
    private static string? ResolveSide(string data, IReadOnlyList<(double Lat, double Lng)>? roadCoords)
    {
        if (roadCoords is not null && HouseEntranceData.TryGetLatLng(data, out var lat, out var lng))
        {
            return GeometryHelper.DetermineSideOnPolyline(lat, lng, roadCoords);
        }

        return HouseEntranceData.TryGetSide(data);
    }

    private static List<(double Lat, double Lng)>? TryParseRoadCoordinates(string? roadData)
    {
        if (roadData is null || JsonHelper.DeserializeSafe(roadData)?["coordinates"] is not { } coordsNode)
        {
            return null;
        }

        try
        {
            return GeometryHelper.ParseRoadCoordinates(coordsNode);
        }
        catch (ArgumentException)
        {
            return null; // unusable geometry: fall back to each entrance's stored side
        }
    }

    /// <summary>
    /// Distance-based numbering for dispersed settlements:
    /// road distance from main urban settlement boundary to the entrance projection
    /// on the road + perpendicular distance from entrance to road. Rounded to integer.
    /// Returns null when required geometry is missing (fallback to sequential numbering).
    /// </summary>
    private static async Task<int?> TryComputeDistanceBasedNumberAsync(
        DbConnection conn, DbTransaction tx, Guid userId, Guid roadId, Guid entranceId, CancellationToken ct)
    {
        await using var cmd = conn.CreateCommand();
        cmd.Transaction = tx;
        // Uses PostGIS geography for meter distances. Picks the closest main urban settlement
        // (central_urban layer) for the same user; if none exists, returns null.
#pragma warning disable S2077 // Table/fragment names are allowlist-validated; values are parameterized
        cmd.CommandText = $@"
WITH road AS (
    SELECT ({SqlFragments.LineStringFromDataWithAlias("r")}) AS geom
    FROM roads r
    WHERE r.id = @rid AND r.user_id = @uid
    LIMIT 1
),
entrance AS (
    SELECT ST_SetSRID(ST_MakePoint((e.data::jsonb->>'lng')::double precision, (e.data::jsonb->>'lat')::double precision), 4326) AS geom
    FROM {HeTable} e
    WHERE e.id = @eid AND e.user_id = @uid
    LIMIT 1
),
main_urban AS (
    SELECT ST_Union({SqlFragments.PolygonFromDataWithAlias("a")}) AS geom
    FROM areas a
    WHERE a.user_id = @uid AND a.layer = @mainLayer
),
proj AS (
    SELECT
        road.geom AS road_geom,
        entrance.geom AS ent_geom,
        ST_LineLocatePoint(road.geom, entrance.geom) AS entrance_frac,
        -- fraction of the road point closest to the main urban settlement (boundary)
        ST_LineLocatePoint(road.geom, ST_ClosestPoint(road.geom, main_urban.geom)) AS urban_frac
    FROM road, entrance, main_urban
)
SELECT
    CASE
        WHEN proj.road_geom IS NULL OR proj.ent_geom IS NULL THEN NULL
        ELSE
            (
                -- road distance from the main urban area to the entrance projection
                ST_Length(
                    ST_LineSubstring(
                        proj.road_geom,
                        LEAST(proj.urban_frac, proj.entrance_frac),
                        GREATEST(proj.urban_frac, proj.entrance_frac)
                    )::geography
                )
                +
                -- distance between the building entrance and the road (projection)
                ST_Distance(proj.ent_geom::geography, ST_ClosestPoint(proj.road_geom, proj.ent_geom)::geography)
            )
    END AS meters
FROM proj;";
#pragma warning restore S2077
        SqlFragments.AddParam(cmd, "@uid", userId);
        SqlFragments.AddParam(cmd, "@rid", roadId);
        SqlFragments.AddParam(cmd, "@eid", entranceId);
        SqlFragments.AddParam(cmd, "@mainLayer", FeatureTypes.AreaLayers.CentralUrban);

        try
        {
            var obj = await cmd.ExecuteScalarAsync(ct);
            if (obj is null || obj is DBNull) return null;
            var meters = Convert.ToDouble(obj, CultureInfo.InvariantCulture);
            if (!double.IsFinite(meters) || meters < 0) return null;
            var rounded = (int)Math.Round(meters, MidpointRounding.AwayFromZero);
            // Keep a minimum of 1 so 0 doesn't appear as a house number.
            return Math.Max(1, rounded);
        }
        catch
        {
            // Missing geometry/DB function issues should not break numbering; fall back.
            return null;
        }
    }

    private static void AddUsedNumbers(string data, Dictionary<string, HashSet<int>> usedNumbers)
    {
        // A null-island placeholder is not a real entrance. Letting it seed the
        // used set is exactly what makes the first real entrance on a side start
        // at 4 instead of 2, so such rows never reserve a number.
        if (HouseEntranceData.HasNullIslandPosition(data))
        {
            return;
        }

        var side = HouseEntranceData.TryGetSide(data);
        if (side is null)
        {
            // A malformed row (bad JSON or non-integer number) simply doesn't
            // contribute to the used set; the batch still proceeds safely.
            return;
        }

        if (HouseEntranceData.TryGetEntranceNumber(data, out var num))
        {
            usedNumbers[side].Add(num);
        }
    }
}
