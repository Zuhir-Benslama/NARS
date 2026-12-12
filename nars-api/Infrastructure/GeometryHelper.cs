using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using NarsApi.DTOs;

namespace NarsApi.Infrastructure;

/// <summary>
/// Pure geometry math utilities — no state, no DI, independently testable.
/// </summary>
public static class GeometryHelper
{
    private const double DegToRad = Math.PI / 180.0;

    /// <summary>
    /// Hard upper bound for an urban road's turn. The front-end enforces this on
    /// every draw/edit; the API repeats it so a client cannot save a 90°+ bend.
    /// Generation keeps its own (relaxed) <see cref="ValidationOptions.RoadTurnAngleDegrees"/>.
    /// </summary>
    public const double MaxUrbanRoadTurnDegrees = 90.0;

    /// <summary>
    /// Projects a coordinate to Web-Mercator. Straight segments stay straight in
    /// this space, so angles measured here match what MapLibre renders. Measuring
    /// raw lon/lat degrees under-reports turns away from the equator (at ~36° a
    /// screen 90° corner can read ~79°), which used to let sharp roads through.
    /// </summary>
    private static (double X, double Y) ToMercator(double lat, double lng)
    {
        var clampedLat = Math.Clamp(lat, -85.05112878, 85.05112878);
        return (lng * DegToRad, Math.Log(Math.Tan(Math.PI / 4 + clampedLat * DegToRad / 2)));
    }

    /// <summary>
    /// Finds the nearest road segment to a marker point using cosine-corrected Euclidean distance.
    /// Returns the index of the nearest segment in <paramref name="roadCoords"/>.
    /// </summary>
    public static int FindNearestSegmentIndex(
        double markerLat, double markerLng, IReadOnlyList<(double Lat, double Lng)> roadCoords)
    {
        if (roadCoords.Count < 2)
        {
            throw new ArgumentException("Road must have at least 2 coordinates to find a segment.", nameof(roadCoords));
        }

        var cosLat = Math.Cos(markerLat * DegToRad);
        var minDist = double.MaxValue;
        var nearestIdx = 0;

        for (var i = 0; i < roadCoords.Count - 1; i++)
        {
            var midLat = (roadCoords[i].Lat + roadCoords[i + 1].Lat) / 2;
            var midLng = (roadCoords[i].Lng + roadCoords[i + 1].Lng) / 2;
            var dLat = markerLat - midLat;
            var dLng = (markerLng - midLng) * cosLat;
            var d = Math.Sqrt(dLat * dLat + dLng * dLng);
            if (d < minDist)
            {
                minDist = d;
                nearestIdx = i;
            }
        }

        return nearestIdx;
    }

    /// <summary>
    /// Determines which side of a directed segment the point lies on using the cross product.
    /// Returns "left" if cross product ≥ 0, "right" otherwise.
    /// </summary>
    public static string DetermineSide(
        double markerLat, double markerLng,
        double segStartLat, double segStartLng,
        double segEndLat, double segEndLng)
    {
        var cross = (segEndLng - segStartLng) * (markerLat - segStartLat)
                  - (segEndLat - segStartLat) * (markerLng - segStartLng);
        return cross >= 0 ? "left" : "right";
    }

    /// <summary>
    /// Determines the side of a whole road polyline a point lies on, correctly on curves.
    /// Unlike <see cref="DetermineSide"/> (one segment picked by nearest midpoint), this
    /// finds the true closest point on the polyline (clamped per-segment projection) and,
    /// when that point is a shared vertex, uses the vertex pseudo-normal (sum of the two
    /// adjoining segments' left normals) so inner/outer bend positions get one stable side.
    /// Works in a local equirectangular plane around the point. "left" when the signed
    /// offset is ≥ 0, matching <see cref="DetermineSide"/>.
    /// </summary>
    public static string DetermineSideOnPolyline(
        double markerLat, double markerLng, IReadOnlyList<(double Lat, double Lng)> roadCoords)
    {
        if (roadCoords.Count < 2)
        {
            throw new ArgumentException("Road must have at least 2 coordinates to determine a side.", nameof(roadCoords));
        }

        var cosLat = Math.Cos(markerLat * DegToRad);
        (double X, double Y) ToXy((double Lat, double Lng) c) => ((c.Lng - markerLng) * cosLat, c.Lat - markerLat);

        const double eps = 1e-12;
        var bestDist = double.MaxValue;
        var bestIdx = 0;
        var bestT = 0.0;

        for (var i = 0; i < roadCoords.Count - 1; i++)
        {
            var (ax, ay) = ToXy(roadCoords[i]);
            var (bx, by) = ToXy(roadCoords[i + 1]);
            double dx = bx - ax, dy = by - ay;
            var len2 = dx * dx + dy * dy;
            if (len2 < eps * eps)
            {
                continue; // degenerate segment
            }

            var t = Math.Clamp(-(ax * dx + ay * dy) / len2, 0.0, 1.0); // marker is the origin
            double px = ax + t * dx, py = ay + t * dy;
            var d = px * px + py * py;
            if (d < bestDist - eps)
            {
                bestDist = d;
                bestIdx = i;
                bestT = t;
            }
        }

        var (sx, sy) = ToXy(roadCoords[bestIdx]);
        var (ex, ey) = ToXy(roadCoords[bestIdx + 1]);
        var (nx, ny) = LeftNormal(ex - sx, ey - sy);
        // Vector from the closest point on the road to the marker (origin).
        var (qx, qy) = (-(sx + bestT * (ex - sx)), -(sy + bestT * (ey - sy)));

        // Closest point is a vertex shared with a neighbour: blend both normals.
        if (bestT <= 0.0 && bestIdx > 0)
        {
            var (px0, py0) = ToXy(roadCoords[bestIdx - 1]);
            var (pnx, pny) = LeftNormal(sx - px0, sy - py0);
            nx += pnx;
            ny += pny;
        }
        else if (bestT >= 1.0 && bestIdx + 2 < roadCoords.Count)
        {
            var (nx2, ny2) = ToXy(roadCoords[bestIdx + 2]);
            var (nnx, nny) = LeftNormal(nx2 - ex, ny2 - ey);
            nx += nnx;
            ny += nny;
        }

        // (nx, ny) points to the road's left, (qx, qy) from the road to the marker:
        // a non-negative dot product means the marker is on the left of travel.
        return nx * qx + ny * qy >= 0 ? "left" : "right";
    }

    private static (double X, double Y) LeftNormal(double dx, double dy)
    {
        var len = Math.Sqrt(dx * dx + dy * dy);
        return len < 1e-12 ? (0, 0) : (-dy / len, dx / len);
    }

    /// <summary>
    /// Averages the vertices of a feature ring to get its centre. The closing
    /// vertex (equal to the first) is ignored so it does not skew the result.
    /// </summary>
    public static (double Lat, double Lng)? ComputeCentroid(IReadOnlyList<(double Lat, double Lng)> ring)
    {
        if (ring.Count == 0)
        {
            return null;
        }

        var count = ring.Count;
        if (count > 1 && Math.Abs(ring[0].Lat - ring[^1].Lat) < 1e-12
            && Math.Abs(ring[0].Lng - ring[^1].Lng) < 1e-12)
        {
            count--;
        }

        if (count == 0)
        {
            return null;
        }

        double lat = 0, lng = 0;
        for (var i = 0; i < count; i++)
        {
            lat += ring[i].Lat;
            lng += ring[i].Lng;
        }

        return (lat / count, lng / count);
    }

    /// <summary>
    /// Angle of a point around <paramref name="center"/>, measured from true
    /// north and increasing counter-clockwise (0° north, 90° west, 180° south,
    /// 270° east). When a reference point is given the angle is relative to it,
    /// which lets a cité start numbering at its user-picked gate instead of north.
    /// </summary>
    public static double AngleFromNorthCounterClockwise(
        double lat, double lng, double centerLat, double centerLng,
        (double Lat, double Lng)? reference = null)
    {
        static double Raw(double lat, double lng, double centerLat, double centerLng)
        {
            var cosLat = Math.Cos(centerLat * DegToRad);
            var east = (lng - centerLng) * cosLat;
            var north = lat - centerLat;
            var degrees = Math.Atan2(-east, north) * (180.0 / Math.PI);
            return (degrees + 360.0) % 360.0;
        }

        var angle = Raw(lat, lng, centerLat, centerLng);
        if (reference is { } gate)
        {
            angle = (angle - Raw(gate.Lat, gate.Lng, centerLat, centerLng) + 360.0) % 360.0;
        }

        return angle;
    }

    /// <summary>
    /// Ray-casting point-in-polygon test in a local equirectangular plane around
    /// the point. Works for any ring winding and treats boundary as inside.
    /// </summary>
    public static bool IsPointInPolygon(
        double lat, double lng, IReadOnlyList<(double Lat, double Lng)> ring)
    {
        if (ring.Count < 3)
        {
            return false;
        }

        var cosLat = Math.Cos(lat * DegToRad);
        (double X, double Y) ToXy((double Lat, double Lng) c) => ((c.Lng - lng) * cosLat, c.Lat - lat);

        var inside = false;
        for (int i = 0, j = ring.Count - 1; i < ring.Count; j = i++)
        {
            var (xi, yi) = ToXy(ring[i]);
            var (xj, yj) = ToXy(ring[j]);

            if ((yi > 0) != (yj > 0) && 0.0 < (xj - xi) * (-yi) / (yj - yi) + xi)
            {
                inside = !inside;
            }
        }

        return inside;
    }

    /// <summary>
    /// Shortest distance in metres from a point to the boundary of a polygon
    /// ring, used to decide whether an entrance is close enough to a square to
    /// be numbered with it.
    /// </summary>
    public static double DistanceToPolygonBoundaryM(
        double lat, double lng, IReadOnlyList<(double Lat, double Lng)> ring)
    {
        if (ring.Count == 0)
        {
            return double.PositiveInfinity;
        }

        const double metersPerDegree = 111_320.0;
        var cosLat = Math.Cos(lat * DegToRad);
        (double X, double Y) ToXy((double Lat, double Lng) c) =>
            ((c.Lng - lng) * cosLat * metersPerDegree, (c.Lat - lat) * metersPerDegree);

        var minSq = double.PositiveInfinity;
        for (int i = 0, j = ring.Count - 1; i < ring.Count; j = i++)
        {
            var (ax, ay) = ToXy(ring[j]);
            var (bx, by) = ToXy(ring[i]);
            double dx = bx - ax, dy = by - ay;
            var len2 = dx * dx + dy * dy;
            var t = len2 < 1e-12 ? 0.0 : Math.Clamp(-(ax * dx + ay * dy) / len2, 0.0, 1.0);
            double px = ax + t * dx, py = ay + t * dy;
            minSq = Math.Min(minSq, px * px + py * py);
        }

        return Math.Sqrt(minSq);
    }

    /// <summary>
    /// Computes the turn angle (in degrees) at the middle point of three consecutive coordinates.
    /// Measured in Web-Mercator space so it matches the angle drawn on the map.
    /// Returns 0 if segments are degenerate (length ≈ 0).
    /// </summary>
    public static double ComputeTurnAngle(
        double lat1, double lng1,
        double lat2, double lng2,
        double lat3, double lng3)
    {
        var (x1, y1) = ToMercator(lat1, lng1);
        var (x2, y2) = ToMercator(lat2, lng2);
        var (x3, y3) = ToMercator(lat3, lng3);

        double v1x = x2 - x1, v1y = y2 - y1;
        double v2x = x3 - x2, v2y = y3 - y2;

        var len1 = Math.Sqrt(v1x * v1x + v1y * v1y);
        var len2 = Math.Sqrt(v2x * v2x + v2y * v2y);

        if (len1 < 1e-12 || len2 < 1e-12)
        {
            return 0;
        }

        var dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
        return Math.Acos(Math.Clamp(dot, -1.0, 1.0)) * (180.0 / Math.PI);
    }

    /// <summary>
    /// Direction change (in degrees) from a polyline's first segment to its last
    /// segment, measured in Web-Mercator space. Returns 0 for degenerate segments.
    /// </summary>
    public static double ComputeOverallTurnAngle(
        (double Lat, double Lng) firstStart,
        (double Lat, double Lng) firstEnd,
        (double Lat, double Lng) lastStart,
        (double Lat, double Lng) lastEnd)
    {
        var (x1, y1) = ToMercator(firstStart.Lat, firstStart.Lng);
        var (x2, y2) = ToMercator(firstEnd.Lat, firstEnd.Lng);
        var (x3, y3) = ToMercator(lastStart.Lat, lastStart.Lng);
        var (x4, y4) = ToMercator(lastEnd.Lat, lastEnd.Lng);

        double v1x = x2 - x1, v1y = y2 - y1;
        double v2x = x4 - x3, v2y = y4 - y3;
        var len1 = Math.Sqrt(v1x * v1x + v1y * v1y);
        var len2 = Math.Sqrt(v2x * v2x + v2y * v2y);
        if (len1 < 1e-12 || len2 < 1e-12)
        {
            return 0;
        }

        var dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
        return Math.Acos(Math.Clamp(dot, -1.0, 1.0)) * (180.0 / Math.PI);
    }

    /// <summary>
    /// Returns why an urban road's turns break <paramref name="maxDegrees"/>, or
    /// null when they do not. Three checks, all against the limit: a single
    /// corner, the accumulated turn of every corner, and the overall
    /// first-segment → last-segment direction change.
    ///
    /// The checks run on the path with repeated vertices removed. A zero-length
    /// segment has no direction, so <see cref="ComputeTurnAngle"/> returns 0 for
    /// both corners that touch it — a vertex repeated at a sharp corner (snapping
    /// produces these when the same point is clicked twice) used to hide that
    /// corner from every check and let a 90°+ road through. Reported point
    /// numbers refer to the coordinates as sent (1-based).
    /// </summary>
    public static string? FindRoadTurnViolation(
        IReadOnlyList<(double Lat, double Lng)> coordinates, double maxDegrees)
    {
        var points = new List<(double Lat, double Lng)>(coordinates.Count);
        var originalIndex = new List<int>(coordinates.Count);
        for (var i = 0; i < coordinates.Count; i++)
        {
            if (points.Count > 0 && IsSameMercatorPoint(points[^1], coordinates[i]))
            {
                continue;
            }

            points.Add(coordinates[i]);
            originalIndex.Add(i);
        }

        if (points.Count < 3)
        {
            return null;
        }

        // Closed rings (a road saved from a polygon) are treated cyclically so the
        // corner at the shared start/end vertex is checked too. A gentle closure
        // corner can push the accumulated turn over the limit even when the linear
        // corners and the overall direction change each stay under it.
        var closed = points.Count > 3 && IsSameMercatorPoint(points[0], points[^1]);
        var ring = closed ? points.GetRange(0, points.Count - 1) : points;
        var ringOriginalIndex = closed ? originalIndex.GetRange(0, originalIndex.Count - 1) : originalIndex;
        var count = ring.Count;
        if (count < 3)
        {
            return null;
        }

        var totalTurn = 0.0;
        var cornerCount = closed ? count : count - 2;
        for (var k = 0; k < cornerCount; k++)
        {
            var i0 = k % count;
            var i1 = (k + 1) % count;
            var i2 = (k + 2) % count;
            var angle = ComputeTurnAngle(
                ring[i0].Lat, ring[i0].Lng,
                ring[i1].Lat, ring[i1].Lng,
                ring[i2].Lat, ring[i2].Lng);

            if (angle >= maxDegrees)
            {
                return $"Road turn at point {ringOriginalIndex[i1] + 1} is {angle:F1}°, which exceeds the {maxDegrees}° maximum.";
            }

            totalTurn += angle;
        }

        // Gentle corners can accumulate to a total turn of the maximum or more
        // even when no single corner stays above it.
        if (totalTurn >= maxDegrees)
        {
            return $"Road turns {totalTurn:F1}° in total, which exceeds the {maxDegrees}° maximum.";
        }

        var overall = ComputeOverallTurnAngle(points[0], points[1], points[^2], points[^1]);
        if (overall >= maxDegrees)
        {
            return $"Road turn is {overall:F1}°, which exceeds the {maxDegrees}° maximum.";
        }

        return null;
    }

    private static bool IsSameMercatorPoint((double Lat, double Lng) a, (double Lat, double Lng) b)
    {
        var (ax, ay) = ToMercator(a.Lat, a.Lng);
        var (bx, by) = ToMercator(b.Lat, b.Lng);
        var dx = ax - bx;
        var dy = ay - by;
        // Same threshold ComputeTurnAngle uses to call a segment degenerate.
        return Math.Sqrt(dx * dx + dy * dy) < 1e-12;
    }

    /// <summary>
    /// Upper bound for entrance numbers. Preserves parity: odd numbers for left
    /// side, even for right. Beyond this limit, the opposite parity series would
    /// collide if numbers wrapped around.
    /// </summary>
    private const int MaxEntranceNumber = 100_000;

    /// <summary>
    /// Suggests the next available entrance number (odd for left, even for right).
    /// Parity is preserved even past 10,000 so an exhausted series never collides
    /// with the opposite parity (e.g. 10000 must not be reused by the odd series).
    /// Returns -1 when the entire parity series up to <see cref="MaxEntranceNumber"/>
    /// is exhausted, signalling the caller that no collision-free number exists.
    /// </summary>
    public static int SuggestEntranceNumber(string side, HashSet<int> usedNumbers)
    {
        var start = side == "left" ? 1 : 2;
        var suggested = start;
        while (suggested <= MaxEntranceNumber && usedNumbers.Contains(suggested))
        {
            suggested += 2;
        }

        // The loop above stops at the first free number, or once suggested exceeds
        // the cap (meaning the parity series is exhausted). In that case return -1
        // instead of a value past the cap or one whose parity collides with the
        // opposite series.
        return suggested > MaxEntranceNumber ? -1 : suggested;
    }

    public static string FormatDoubleInvariant(double v) => v.ToString(CultureInfo.InvariantCulture);

    public static void AppendWktCoords(StringBuilder sb, List<CoordDto> coords)
    {
        for (var i = 0; i < coords.Count; i++)
        {
            if (i > 0)
            {
                sb.Append(',');
            }

            sb.Append(FormatDoubleInvariant(coords[i].Lng));
            sb.Append(' ');
            sb.Append(FormatDoubleInvariant(coords[i].Lat));
        }
    }

    public static string BuildLineStringWkt(List<CoordDto> coords)
    {
        var sb = new StringBuilder("LINESTRING(");
        AppendWktCoords(sb, coords);
        sb.Append(')');
        return sb.ToString();
    }

    public static string BuildPolygonWkt(List<CoordDto> coords)
    {
        if (coords.Count < 3)
        {
            throw new ArgumentException("Polygon requires at least 3 coordinates.");
        }

        var sb = new StringBuilder("POLYGON((");
        AppendWktCoords(sb, coords);
        var first = $"{FormatDoubleInvariant(coords[0].Lng)} {FormatDoubleInvariant(coords[0].Lat)}";
        var last = $"{FormatDoubleInvariant(coords[^1].Lng)} {FormatDoubleInvariant(coords[^1].Lat)}";
        if (first != last)
        {
            sb.Append(',');
            sb.Append(first);
        }
        sb.Append("))");
        return sb.ToString();
    }

    public static List<(double Lat, double Lng)> ParseRoadCoordinates(JsonNode coordsNode)
    {
        if (coordsNode is not JsonArray coordsArr || coordsArr.Count < 2)
        {
            throw new ArgumentException("Road data is missing coordinates.");
        }

        var roadCoords = new List<(double Lat, double Lng)>(coordsArr.Count);
        foreach (var c in coordsArr)
        {
            if (c is not JsonObject obj ||
                !obj.TryGetPropertyValue("lat", out var latNode) ||
                !obj.TryGetPropertyValue("lng", out var lngNode) ||
                latNode is not JsonValue latVal || !latVal.TryGetValue(out double lat) ||
                lngNode is not JsonValue lngVal || !lngVal.TryGetValue(out double lng))
            {
                throw new ArgumentException("Road coordinate entry is missing 'lat' or 'lng' or has invalid values.");
            }
            roadCoords.Add((lat, lng));
        }

        if (roadCoords.Count < 2)
        {
            throw new ArgumentException("Road has insufficient coordinates.");
        }

        return roadCoords;
    }
}
