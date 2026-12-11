using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;
using NarsApi.DTOs;
using NarsApi.Infrastructure;
using NarsApi.Models;
using NarsApi.Services;

namespace NarsApi.Controllers;

[ApiController]
[Route("/api/features")]
[Tags("Features")]
public class FeaturesController(
    IFeatureService featureService,
    IOptions<FeatureDefaultsOptions> featureDefaults,
    IOptions<ValidationOptions> validationOptions,
    IDateTimeProvider timeProvider,
    IFeatureStatsService featureStatsService,
    INumberEntrancesService numberEntrancesService,
    ISpecialNumberingService specialNumberingService,
    ILogger<FeaturesController> logger,
    IWebHostEnvironment webHost) : NarsControllerBase(webHost)
{
    private readonly int _maxFeatureDataSize = featureDefaults.Value.MaxFeatureDataSize;
    private double MaxRoadTurnAngleDegrees => validationOptions.Value.RoadTurnAngleDegrees;
    // Manual urban roads are capped hard at 90° (the front-end UX rule); the
    // configurable value is only an upper bound and can lower it further.
    private double MaxManualUrbanRoadTurnDegrees =>
        Math.Min(MaxRoadTurnAngleDegrees, GeometryHelper.MaxUrbanRoadTurnDegrees);

    // Mirrors FeatureSaveRequest's [MaxLength(500)] on Label, which is dropped
    // on the nullable FeatureUpdateRequest record param by the C# compiler.
    private const int MaxLabelLength = 500;

    /// <summary>Creates a new geographic feature (road, area, district, building, etc.).</summary>
    [HttpPost("")]
    [ProducesResponseType(StatusCodes.Status201Created)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status401Unauthorized)]
    public async Task<IActionResult> SaveFeature([FromBody] FeatureSaveRequest body, CancellationToken cancellationToken = default)
    {
        if (!FeatureTypes.AllTypes.Contains(body.Type))
        {
            return Problem(detail: $"Unknown feature type '{body.Type}'.", statusCode: 400);
        }

        if (!FeatureTypes.IsValidLayer(body.Type, body.Layer))
        {
            return Problem(detail: $"Layer '{body.Layer}' is not valid for type '{body.Type}'.", statusCode: 400);
        }

        if (body.Type == FeatureTypes.Area
            && (body.Layer == FeatureTypes.AreaLayers.Dispersed || body.Layer == FeatureTypes.AreaLayers.Scattered))
        {
            return Problem(detail: "Dispersed settlements are auto-computed and cannot be saved manually.", statusCode: 400);
        }

        var dataJson = body.Data.GetRawText();
        if (dataJson.Length > _maxFeatureDataSize)
        {
            return Problem(detail: $"Feature data is too large (max {_maxFeatureDataSize / 1024} KB).", statusCode: 400);
        }

        if (body.Type == FeatureTypes.Road && !TryValidateRoadTurnAngle(body.Data, body.Layer, out var turnError))
        {
            return Problem(detail: turnError!, statusCode: 400);
        }

        // A (0,0) position is a placeholder, not a map location. House entrances
        // saved with it used to occupy a parity series slot and push the first
        // real entrance on that side from 2 to 4, so reject them at the door.
        if (body.Type == FeatureTypes.HouseEntrance && HouseEntranceData.HasNullIslandPosition(dataJson))
        {
            return Problem(detail: "House entrance has no valid map position (coordinates are 0,0).", statusCode: 400);
        }

        var roadId = TryExtractRoadId(body);

        if (roadId.HasValue && !await featureService.RoadExistsAsync(roadId.Value, RequiredCurrentUserId, cancellationToken))
        {
            return Problem(detail: "Referenced road not found.", statusCode: 400);
        }

        var newId = Guid.CreateVersion7();

        var entity = FeatureTypeRegistry.CreateEntity(body.Type, newId, RequiredCurrentUserId, body.Layer, body.Label, dataJson)!;

        if (entity is HouseEntrance entrance)
        {
            entrance.RoadId = roadId;
        }

        await featureService.SaveFeatureAsync(entity, body.Type, cancellationToken);

        var safeTypeForLog = body.Type.Replace("\r", " ").Replace("\n", " ");
        logger.LogInformation("[Features] User {UserId} created {Type} {Id}", CurrentUserId, safeTypeForLog, newId);

        await MaybeQueueDispersedRefreshAsync(body.Type);

        return StatusCode(201, new CreateResponse(Success: true, Id: newId.ToString(), Message: "Feature saved successfully"));
    }

    /// <summary>Loads the authenticated user's features with pagination (page size capped by Pagination.Clamp).</summary>
    [HttpGet("")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> LoadFeatures([FromQuery] int skip = 0, [FromQuery] int take = 500, CancellationToken cancellationToken = default)
    {
        (skip, take) = Pagination.Clamp(skip, take);

        var (features, totalCount) = await featureStatsService.LoadAllFeaturesAsync(
            RequiredCurrentUserId, skip, take, cancellationToken);

        return Ok(new LoadFeaturesResponse<FeatureResult>(
            Features: features,
            Count: totalCount,
            Skip: skip,
            Take: take
        ));
    }

    /// <summary>Deletes all features owned by the authenticated user.</summary>
    [HttpPost("clear")]
    [EnableRateLimiting(RateLimitPolicies.Clear)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status429TooManyRequests)]
    public async Task<IActionResult> ClearFeatures([FromBody] ClearFeaturesRequest body, CancellationToken cancellationToken = default)
    {
        if (!body.Confirm)
        {
            return Problem(detail: "Set \"confirm\": true to delete all features.", statusCode: 400);
        }

        var total = await featureService.ClearAllFeaturesAsync(RequiredCurrentUserId, cancellationToken);

        logger.LogInformation("[Features] User {UserId} cleared all features ({Total} deleted)", CurrentUserId, total);

        return Ok(ApiResponse.Ok($"Deleted {total} features"));
    }

    /// <summary>Deletes all roads owned by the authenticated user, including their house entrances.</summary>
    [HttpPost("clear-roads")]
    [EnableRateLimiting(RateLimitPolicies.Clear)]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status429TooManyRequests)]
    public async Task<IActionResult> ClearRoads([FromBody] ClearFeaturesRequest body, CancellationToken cancellationToken = default)
    {
        if (!body.Confirm)
        {
            return Problem(detail: "Set \"confirm\": true to delete all roads.", statusCode: 400);
        }

        var total = await featureService.ClearAllRoadsAsync(RequiredCurrentUserId, cancellationToken);

        logger.LogInformation("[Features] User {UserId} cleared all roads ({Total} deleted)", CurrentUserId, total);

        return Ok(ApiResponse.Ok($"Deleted {total} roads"));
    }

    /// <summary>Returns feature count breakdown by type for the authenticated user.</summary>
    [HttpGet("stats")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    public async Task<IActionResult> GetStats(CancellationToken cancellationToken = default)
    {
        var counts = await featureStatsService.GetFeatureCountsAsync(RequiredCurrentUserId, cancellationToken);

        long GetCount(string key) => counts.TryGetValue(key, out var v) ? v : 0;
        var total = counts.Values.Sum();

        return Ok(new FeatureStatsResponse(
            Area: GetCount(FeatureTypes.Area),
            District: GetCount(FeatureTypes.District),
            Roundabouts: GetCount(FeatureTypes.Roundabouts),
            Road: GetCount(FeatureTypes.Road),
            HouseEntrance: GetCount(FeatureTypes.HouseEntrance),
            PublicBuilding: GetCount(FeatureTypes.PublicBuilding),
            PublicSpace: GetCount(FeatureTypes.PublicSpace),
            NamingPanel: GetCount(FeatureTypes.NamingPanel),
            Total: total
        ));
    }

    /// <summary>Atomically assigns entrance numbers to an ordered batch of house entrances on a road.</summary>
    [HttpPost("number-entrances")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> NumberEntrances([FromBody] NumberEntrancesRequest body, CancellationToken cancellationToken = default)
    {
        if (body.EntranceIds.Count == 0)
        {
            return Problem(detail: "At least one entrance is required.", statusCode: 400);
        }

        if (body.EntranceIds.Count > NumberEntrancesRequest.MaxBatchSize)
        {
            return Problem(detail: $"At most {NumberEntrancesRequest.MaxBatchSize} entrances can be numbered per request.", statusCode: 400);
        }

        if (body.EntranceIds.Count != body.EntranceIds.Distinct().Count())
        {
            return Problem(detail: "Duplicate entrance IDs are not allowed.", statusCode: 400);
        }

        try
        {
            var numbered = await numberEntrancesService.NumberAsync(
                RequiredCurrentUserId, body.RoadId, body.EntranceIds, cancellationToken);

            if (numbered is null)
            {
                return Problem(detail: "Road or entrance not found.", statusCode: 404);
            }

            return Ok(new NumberEntrancesResponse(Success: true, Entrances: numbered));
        }
        catch (NumberSeriesExhaustedException ex)
        {
            logger.LogWarning(ex, "Entrance-number series exhausted for user {UserId}: {Reason}", CurrentUserId, ex.Message);
            return Problem(detail: ex.Message, statusCode: 409);
        }
    }

    /// <summary>Atomically numbers entrances around a cité, roundabout or square.</summary>
    [HttpPost("number-entrances-special")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    [ProducesResponseType(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> NumberEntrancesSpecial([FromBody] SpecialNumberingRequest body, CancellationToken cancellationToken = default)
    {
        if (!FeatureTypes.SpecialNumberingModes.All.Contains(body.Mode))
        {
            return Problem(detail: $"Unknown numbering mode '{body.Mode}'.", statusCode: 400);
        }

        if (body.EntranceIds.Count == 0
            || body.EntranceIds.Count > SpecialNumberingRequest.MaxBatchSize)
        {
            return Problem(detail: $"Between 1 and {SpecialNumberingRequest.MaxBatchSize} entrances are required.", statusCode: 400);
        }

        if (body.EntranceIds.Count != body.EntranceIds.Distinct().Count())
        {
            return Problem(detail: "Duplicate entrance IDs are not allowed.", statusCode: 400);
        }

        if (body.Mode == FeatureTypes.SpecialNumberingModes.Cite && body.StartPoint is null)
        {
            return Problem(detail: "A start point is required for cité numbering.", statusCode: 400);
        }

        try
        {
            var startPoint = body.StartPoint is { } point ? (point.Lat, point.Lng) : ((double, double)?)null;
            var numbered = await specialNumberingService.NumberAsync(
                RequiredCurrentUserId, body.Mode, body.FeatureId, body.EntranceIds, startPoint, cancellationToken);

            if (numbered is null)
            {
                return Problem(detail: "Feature or entrance not found, or outside the feature's numbering scope.", statusCode: 404);
            }

            return Ok(new NumberEntrancesResponse(Success: true, Entrances: numbered));
        }
        catch (NumberSeriesExhaustedException ex)
        {
            logger.LogWarning(ex, "Special entrance-number series exhausted for user {UserId}: {Reason}", CurrentUserId, ex.Message);
            return Problem(detail: ex.Message, statusCode: 409);
        }
    }

    /// <summary>Updates an existing feature's label and/or data payload.</summary>
    [HttpPut("{featureId:guid}")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> UpdateFeature(Guid featureId, [FromBody] FeatureUpdateRequest body, CancellationToken cancellationToken = default)
    {
        var featureType = await featureService.GetFeatureTypeAsync(featureId, cancellationToken);
        if (featureType is null)
        {
            return Problem(detail: "Feature not found", statusCode: 404);
        }

        // House-entrance updates can relink the entrance to a road via the
        // roadDbId in the payload (post-update action in FeatureTypeRegistry).
        // Validate the target road the same way the Save path does so users
        // cannot point an entrance at a road they do not own or that does not
        // exist. (Ownership/existence of the feature itself is enforced by
        // UpdateFeatureAsync's WHERE user_id clause.)
        if (featureType == FeatureTypes.HouseEntrance
            && body.Data is JsonElement entranceData
            && FeatureTypeRegistry.TryGetRoadDbId(entranceData, out var roadId)
            && !await featureService.RoadExistsAsync(roadId, RequiredCurrentUserId, cancellationToken))
        {
            return Problem(detail: "Referenced road not found.", statusCode: 400);
        }

        if (body.Data is JsonElement dataElement)
        {
            var rawJson = dataElement.GetRawText();
            if (rawJson.Length > _maxFeatureDataSize)
            {
                return Problem(detail: $"Feature data is too large (max {_maxFeatureDataSize / 1024} KB).", statusCode: 400);
            }

            if (featureType == FeatureTypes.Road
                && !TryValidateRoadTurnAngle(dataElement, TryGetRoadTypeKey(dataElement), out var turnError))
            {
                return Problem(detail: turnError!, statusCode: 400);
            }
        }

        var labelError = UserFieldValidator.ValidateMaxLength(body.Label, MaxLabelLength, "Label");
        if (labelError is not null)
        {
            return Problem(detail: labelError, statusCode: 400);
        }

        var descriptor = FeatureTypeRegistry.GetDescriptor(featureType);
        if (descriptor is null)
        {
            return Problem(detail: $"Unknown feature type in registry: {featureType}", statusCode: 400);
        }

        var updatedAt = timeProvider.UtcNow;
        var command = new UpdateFeatureCommand(descriptor, featureId, RequiredCurrentUserId, body, updatedAt);
        if (!await featureService.UpdateFeatureAsync(command, cancellationToken))
        {
            return Problem(detail: "Feature not found", statusCode: 404);
        }

        await MaybeQueueDispersedRefreshAsync(featureType);

        return Ok(new UpdateFeatureResponse(Success: true, Id: featureId.ToString(), UpdatedAt: updatedAt));
    }

    /// <summary>Deletes a single feature owned by the authenticated user.</summary>
    [HttpDelete("{featureId:guid}")]
    [ProducesResponseType(StatusCodes.Status204NoContent)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> DeleteFeature(Guid featureId, CancellationToken cancellationToken = default)
    {
        var featureType = await featureService.GetFeatureTypeAsync(featureId, cancellationToken);
        if (featureType is null)
        {
            return Problem(detail: "Feature not found", statusCode: 404);
        }

        if (!await featureService.DeleteFeatureAsync(featureId, RequiredCurrentUserId, featureType, cancellationToken))
        {
            return Problem(detail: "Feature not found", statusCode: 404);
        }

        logger.LogInformation("[Features] User {UserId} deleted {Type} {Id}", CurrentUserId, featureType.ReplaceLineEndings(" "), featureId);

        await MaybeQueueDispersedRefreshAsync(featureType);

        return NoContent();
    }

    private bool TryValidateRoadTurnAngle(JsonElement data, string? roadTypeKey, out string? error)
    {
        error = null;

        // Dispersed-settlement roads (high-speed motorway, national, wilaya and
        // communal roads) link sparse settlements across the countryside, so
        // their geometry legitimately turns more than 90°. Urban road types keep
        // the configured cap.
        if (roadTypeKey is not null && FeatureTypes.RoadLayers.DispersedSettlement.Contains(roadTypeKey))
        {
            return true;
        }

        if (!data.TryGetProperty("coordinates", out var coordsEl) || coordsEl.ValueKind != JsonValueKind.Array)
        {
            return true;
        }

        var coords = new List<(double Lat, double Lng)>();
        foreach (var c in coordsEl.EnumerateArray())
        {
            if (!c.TryGetProperty("lat", out var latEl) || !latEl.TryGetDouble(out var lat) ||
                !c.TryGetProperty("lng", out var lngEl) || !lngEl.TryGetDouble(out var lng))
            {
                continue;
            }
            coords.Add((lat, lng));
        }

        if (coords.Count < 2)
        {
            return true;
        }

        var totalTurn = 0.0;
        for (var i = 0; i < coords.Count - 2; i++)
        {
            var angle = GeometryHelper.ComputeTurnAngle(
                coords[i].Lat, coords[i].Lng,
                coords[i + 1].Lat, coords[i + 1].Lng,
                coords[i + 2].Lat, coords[i + 2].Lng);

            if (angle >= MaxManualUrbanRoadTurnDegrees)
            {
                error = $"Road turn at point {i + 2} is {angle:F1}°, which exceeds the {MaxManualUrbanRoadTurnDegrees}° maximum.";
                return false;
            }

            totalTurn += angle;
        }

        // Gentle corners can accumulate to a total turn of the maximum or more
        // even when no single corner and the overall direction stay below it.
        if (totalTurn >= MaxManualUrbanRoadTurnDegrees)
        {
            error = $"Road turns {totalTurn:F1}° in total, which exceeds the {MaxManualUrbanRoadTurnDegrees}° maximum.";
            return false;
        }

        // Whole-road turn.
        if (coords.Count >= 3)
        {
            var overall = GeometryHelper.ComputeOverallTurnAngle(
                coords[0], coords[1], coords[coords.Count - 2], coords[coords.Count - 1]);
            if (overall >= MaxManualUrbanRoadTurnDegrees)
            {
                error = $"Road turn is {overall:F1}°, which exceeds the {MaxManualUrbanRoadTurnDegrees}° maximum.";
                return false;
            }
        }

        return true;
    }

    /// <summary>
    /// Reads the road sub-type from a feature data payload. Updates do not carry
    /// the DB layer, so the stored <c>roadTypeKey</c> is the only discriminator
    /// available when re-validating edited geometry.
    /// </summary>
    private static string? TryGetRoadTypeKey(JsonElement data)
    {
        if (data.ValueKind == JsonValueKind.Object
            && data.TryGetProperty("roadTypeKey", out var roadTypeEl)
            && roadTypeEl.ValueKind == JsonValueKind.String)
        {
            return roadTypeEl.GetString();
        }

        return null;
    }

    private static Guid? TryExtractRoadId(FeatureSaveRequest body)
    {
        if (body.Type != FeatureTypes.HouseEntrance || body.Layer != FeatureTypes.HouseEntranceLayers.Main)
        {
            return null;
        }

        return FeatureTypeRegistry.TryGetRoadDbId(body.Data, out var rid) ? rid : null;
    }

    private ValueTask MaybeQueueDispersedRefreshAsync(string featureType)
    {
        if (featureType != FeatureTypes.Area)
        {
            return ValueTask.CompletedTask;
        }

        return featureService.QueueDispersedRefreshAsync(RequiredCurrentUserId, CurrentCommuneId);
    }
}
