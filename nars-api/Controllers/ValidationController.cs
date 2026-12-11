using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using NarsApi.DTOs;
using NarsApi.Infrastructure;
using NarsApi.Models;
using NarsApi.Services;

namespace NarsApi.Controllers;

[ApiController]
[Route("/api")]
[Tags("Validation")]
public class ValidationController(
    IOptions<ValidationOptions> validationOptions,
    IValidationService validationService,
    ILogger<ValidationController> logger,
    IWebHostEnvironment webHost) : NarsControllerBase(webHost)
{
    private double DistrictBoundaryToleranceMeters => validationOptions.Value.DistrictBoundaryToleranceMeters;

    private double MaxRoadTurnAngleDegrees => validationOptions.Value.RoadTurnAngleDegrees;

    /// <summary>
    /// Manual urban roads are capped hard at 90°; the configurable value can only
    /// lower that. Generation keeps <see cref="MaxRoadTurnAngleDegrees"/>.
    /// </summary>
    private double MaxManualUrbanRoadTurnDegrees =>
        Math.Min(MaxRoadTurnAngleDegrees, GeometryHelper.MaxUrbanRoadTurnDegrees);

    private double RoadConnectivityDistanceMeters => validationOptions.Value.RoadConnectivityMeters;

    private int MaxCoordinateCount => validationOptions.Value.MaxCoordinateCount;

    private static bool IsDispersedRoad(string? roadTypeKey) =>
        roadTypeKey is not null && FeatureTypes.RoadLayers.DispersedSettlement.Contains(roadTypeKey);

    /// <summary>Checks whether the user has already created a main urban area.</summary>
    [HttpGet("validate/area/main-urban-exists")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> MainUrbanExists(CancellationToken cancellationToken = default)
    {
        var exists = CurrentUserId.HasValue &&
            await validationService.UserHasCentralUrbanAreaAsync(CurrentUserId.Value, cancellationToken);
        return Ok(new MainUrbanExistsResponse(exists));
    }

    /// <summary>Checks whether the user's settlements fully cover the commune (municipal) boundary.</summary>
    [HttpGet("validate/settlements/coverage")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> SettlementsCoverage(CancellationToken cancellationToken = default)
    {
        if (CurrentUserId is null || CurrentCommuneId is null)
        {
            return Ok(new DistrictCoverageResponse(true, "No commune boundary to cover."));
        }

        var areaCount = await validationService.CountUserSettlementsAsync(CurrentUserId.Value, cancellationToken);
        if (areaCount == 0)
        {
            return Ok(new DistrictCoverageResponse(false, "No settlements have been drawn yet. Settlements must fully cover the municipal area."));
        }

        var covered = await validationService.CheckSettlementCoverageAsync(
            RequiredCurrentUserId, CurrentCommuneId.Value, DistrictBoundaryToleranceMeters, cancellationToken);

        return Ok(new DistrictCoverageResponse(
            covered,
            covered
                ? "The municipal area is fully covered by settlements."
                : "Settlements do not yet fully cover the municipal area. Please fill any remaining gaps before proceeding."));
    }

    /// <summary>Validates road geometry (turn angles, connectivity to existing roads).</summary>
    [HttpPost("validate/road")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> ValidateRoad([FromBody] ValidateRoadRequest body, CancellationToken cancellationToken = default)
    {
        if (body.Coordinates.Count < 2)
        {
            logger.LogDebug("Road validation rejected: only {Count} coordinates provided", body.Coordinates.Count);
            return Problem(detail: "A road must have at least 2 points.", statusCode: 400);
        }

        if (!CheckCoordinateBounds(body.Coordinates, MaxCoordinateCount, out var boundsError))
        {
            return Problem(detail: boundsError, statusCode: 400);
        }

        // Dispersed-settlement roads link sparse settlements across the
        // countryside and may turn more than 90°; urban road types keep the cap.
        if (!IsDispersedRoad(body.RoadTypeKey))
        {
            var totalTurn = 0.0;
            for (var i = 0; i < body.Coordinates.Count - 2; i++)
            {
                var p1 = body.Coordinates[i];
                var p2 = body.Coordinates[i + 1];
                var p3 = body.Coordinates[i + 2];

                var angle = GeometryHelper.ComputeTurnAngle(p1.Lat, p1.Lng, p2.Lat, p2.Lng, p3.Lat, p3.Lng);

                if (angle >= MaxManualUrbanRoadTurnDegrees)
                {
                    return Ok(new ValidateRoadResponse(false,
                        $"Road turn at point {i + 2} is {angle:F1}°, which exceeds the {MaxManualUrbanRoadTurnDegrees}° maximum."));
                }

                totalTurn += angle;
            }

            // Gentle corners can add up to a total turn of the maximum or more.
            if (totalTurn >= MaxManualUrbanRoadTurnDegrees)
            {
                return Ok(new ValidateRoadResponse(false,
                    $"Road turns {totalTurn:F1}° in total, which exceeds the {MaxManualUrbanRoadTurnDegrees}° maximum."));
            }

            // Whole-road turn: even gentle corners can add up to a change in
            // overall direction that exceeds the configured maximum.
            if (body.Coordinates.Count >= 3)
            {
                var overall = GeometryHelper.ComputeOverallTurnAngle(
                    (body.Coordinates[0].Lat, body.Coordinates[0].Lng),
                    (body.Coordinates[1].Lat, body.Coordinates[1].Lng),
                    (body.Coordinates[body.Coordinates.Count - 2].Lat, body.Coordinates[body.Coordinates.Count - 2].Lng),
                    (body.Coordinates[body.Coordinates.Count - 1].Lat, body.Coordinates[body.Coordinates.Count - 1].Lng));
                if (overall >= MaxManualUrbanRoadTurnDegrees)
                {
                    return Ok(new ValidateRoadResponse(false,
                        $"Road turn is {overall:F1}°, which exceeds the {MaxManualUrbanRoadTurnDegrees}° maximum."));
                }
            }
        }

        var userId = CurrentUserId;
        if (userId is null || await validationService.CountUserRoadsAsync(userId.Value, cancellationToken) == 0)
        {
            return Ok(new ValidateRoadResponse(true, null));
        }

        var wkt = GeometryHelper.BuildLineStringWkt(body.Coordinates);
        var connected = await validationService.CheckRoadConnectivityAsync(
            RequiredCurrentUserId, wkt, RoadConnectivityDistanceMeters, cancellationToken);

        if (!connected)
        {
            return Ok(new ValidateRoadResponse(false,
                $"This road must connect to at least one existing road (within {RoadConnectivityDistanceMeters:F0} m of an endpoint)."));
        }

        return Ok(new ValidateRoadResponse(true, null));
    }

    /// <summary>Validates district geometry (overlap, adjacency, coverage).</summary>
    [HttpPost("validate/district")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    public async Task<IActionResult> ValidateDistrict([FromBody] ValidateDistrictRequest body, CancellationToken cancellationToken = default)
    {
        if (body.Coordinates.Count < 3)
        {
            return Problem(detail: "A district must have at least 3 points.", statusCode: 400);
        }

        if (!CheckCoordinateBounds(body.Coordinates, MaxCoordinateCount, out var inputError))
        {
            return Problem(detail: inputError, statusCode: 400);
        }

        var userId = CurrentUserId;
        if (userId is null || await validationService.CountUserDistrictsAsync(userId.Value, cancellationToken) == 0)
        {
            return Ok(new ValidateDistrictResponse(true, null));
        }

        var wkt = GeometryHelper.BuildPolygonWkt(body.Coordinates);

        if (await validationService.CheckDistrictOverlapAsync(RequiredCurrentUserId, wkt, cancellationToken))
        {
            return Ok(new ValidateDistrictResponse(false,
                "This district overlaps an existing district. Districts must share edges but not overlap."));
        }

        var skipAdjacency = body.DistrictTypeKey is FeatureTypes.DistrictLayers.TradActivitiesZone or
                            FeatureTypes.DistrictLayers.IndustryZone;

        if (!skipAdjacency)
        {
            var siblings = await validationService.CountSiblingsInSameAreaAsync(RequiredCurrentUserId, wkt, cancellationToken);
            if (siblings > 0 && !await validationService.CheckDistrictAdjacencyAsync(RequiredCurrentUserId, wkt, cancellationToken))
            {
                return Ok(new ValidateDistrictResponse(false,
                    "This district does not connect to any existing district in this urban area. Districts must share a boundary (no gaps)."));
            }
        }

        return Ok(new ValidateDistrictResponse(true, null));
    }

    /// <summary>Checks whether the user's districts fully cover all urban areas.</summary>
    [HttpGet("validate/districts/coverage")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> DistrictsCoverage(CancellationToken cancellationToken = default)
    {
        if (CurrentUserId is null)
        {
            return Ok(new DistrictCoverageResponse(true, "No urban areas to cover."));
        }

        var urbanCount = await validationService.CountUserUrbanAreasAsync(CurrentUserId.Value, cancellationToken);
        if (urbanCount == 0)
        {
            return Ok(new DistrictCoverageResponse(true, "No urban areas to cover."));
        }

        var districtCount = await validationService.CountUserDistrictsAsync(CurrentUserId.Value, cancellationToken);

        if (districtCount == 0)
        {
            return Ok(new DistrictCoverageResponse(false,
                "No districts have been drawn yet. Districts must fully cover all urban areas."));
        }

        var covered = await validationService.CheckDistrictCoverageAsync(
            RequiredCurrentUserId, DistrictBoundaryToleranceMeters, cancellationToken);

        return Ok(new DistrictCoverageResponse(
            covered,
            covered
                ? "All urban areas are fully covered by districts."
                : "Districts do not yet fully cover all urban areas. Please fill any remaining gaps before proceeding."));
    }

    private static bool CheckCoordinateBounds(List<CoordDto> coords, int maxCoordinateCount, out string? error)
    {
        if (coords.Count > maxCoordinateCount) { error = $"Too many coordinates (max {maxCoordinateCount:N0})."; return false; }
        if (coords.Any(c => double.IsNaN(c.Lat) || double.IsInfinity(c.Lat) ||
                            double.IsNaN(c.Lng) || double.IsInfinity(c.Lng)))
        {
            error = "Invalid coordinate values (NaN or Infinity).";
            return false;
        }
        if (coords.Any(c => c.Lat < -90 || c.Lat > 90 || c.Lng < -180 || c.Lng > 180))
        {
            error = "Coordinate out of range (lat must be -90..90, lng must be -180..180).";
            return false;
        }
        error = null;
        return true;
    }
}
