using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using NarsApi.Controllers;
using NarsApi.Data;
using NarsApi.DTOs;
using NarsApi.Infrastructure;
using NarsApi.Models;
using NarsApi.Services;
using static NarsApi.Tests.TestData;
using Xunit;

namespace NarsApi.Tests;

public class FeaturesControllerTests
{
    private static FeaturesController CreateController(
        AppDbContext db,
        IDateTimeProvider? timeProvider = null,
        IFeatureStatsService? featureStatsService = null,
        IFeatureService? featureService = null,
        IDbContextFactory<AppDbContext>? factory = null)
    {
        var ctrl = new FeaturesController(
            featureService ?? new FeatureService(factory ?? new TestDbContextFactory(db), Mock.Of<IBackgroundTaskQueue>(), Mock.Of<IFeatureCleanupService>(), Mock.Of<ILogger<FeatureService>>()),
            Options.Create(new FeatureDefaultsOptions()),
            Options.Create(new ValidationOptions()),
            timeProvider ?? Mock.Of<IDateTimeProvider>(x => x.UtcNow == FixedUtcNow),
            featureStatsService ?? Mock.Of<IFeatureStatsService>(),
            Mock.Of<INumberEntrancesService>(),
            Mock.Of<ISpecialNumberingService>(),
            Mock.Of<ILogger<FeaturesController>>(),
            Mock.Of<IWebHostEnvironment>())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext()
            }
        };
        AuthTestHelper.SetUser(ctrl, UserId, UserRoles.FieldWorker, communeId: 1);

        return ctrl;
    }

    private static JsonElement Json(string raw) => System.Text.Json.JsonSerializer.Deserialize<JsonElement>(raw);

    // ── POST /api/save ────────────────────────────────────────────────────

    [Fact]
    public async Task SaveFeature_UnknownType_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var body = new FeatureSaveRequest("invalid_type", "main", "label", Json("{}"));
            var result = await ctrl.SaveFeature(body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task SaveFeature_InvalidLayerForType_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var body = new FeatureSaveRequest(FeatureTypes.Road, "invalid_layer", "label", Json("{}"));
            var result = await ctrl.SaveFeature(body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task SaveFeature_DispersedArea_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var body = new FeatureSaveRequest(FeatureTypes.Area, FeatureTypes.AreaLayers.Dispersed, "label", Json("{}"));
            var result = await ctrl.SaveFeature(body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task SaveFeature_LegacyScatteredArea_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var body = new FeatureSaveRequest(FeatureTypes.Area, FeatureTypes.AreaLayers.Scattered, "label", Json("{}"));
            var result = await ctrl.SaveFeature(body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task SaveFeature_DataTooLarge_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var largeData = new string('x', OversizedDataLength);
            var body = new FeatureSaveRequest(FeatureTypes.Road, FeatureTypes.RoadLayers.Street, "label", Json($"\"{largeData}\""));
            var result = await ctrl.SaveFeature(body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task SaveFeature_RoadRefNotFound_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var data = Json($$"""{"coordinates":[{"lat":36.0,"lng":3.0}],"roadDbId":"{{Guid.NewGuid()}}"}""");
            var body = new FeatureSaveRequest(FeatureTypes.HouseEntrance, FeatureTypes.HouseEntranceLayers.Main, "label", data);
            var result = await ctrl.SaveFeature(body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task SaveFeature_ValidRoad_Returns201()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var roadId = Guid.NewGuid();
            db.Roads.Add(new Road
            {
                Id = roadId,
                UserId = UserId,
                Layer = FeatureTypes.RoadLayers.Street,
                Data = "{}",
                Label = "road",
                UpdatedAt = FixedUtcNow
            });
            await db.SaveChangesAsync();

            var ctrl = CreateController(db, factory: factory);
            var data = Json($$"""{"coordinates":[{"lat":36.0,"lng":3.0}],"roadDbId":"{{roadId}}"}""");
            var body = new FeatureSaveRequest(FeatureTypes.HouseEntrance, FeatureTypes.HouseEntranceLayers.Main, "entrance", data);

            var result = await ctrl.SaveFeature(body);

            var created = Assert.IsType<ObjectResult>(result);
            Assert.Equal(201, created.StatusCode);
            Assert.Equal(1, await db.HouseEntrances.CountAsync());
        }
    }

    [Fact]
    public async Task SaveFeature_UrbanRoadSharpTurn_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            // A U-turn at the middle vertex: 180°, above the default 135° cap.
            var data = Json("""
                {"coordinates":[{"lat":36.0,"lng":3.0},{"lat":36.0,"lng":3.1},{"lat":36.0,"lng":3.0}],"roadTypeKey":"street"}
                """);
            var body = new FeatureSaveRequest(FeatureTypes.Road, FeatureTypes.RoadLayers.Street, "road", data);

            var result = await ctrl.SaveFeature(body);

            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
            var problem = Assert.IsType<ProblemDetails>(objResult.Value);
            Assert.Contains("turn", problem.Detail, StringComparison.OrdinalIgnoreCase);
            Assert.Empty(db.Roads);
        }
    }

    [Fact]
    public async Task SaveFeature_UrbanRoadScreenTurnOver90AtLatitude36_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            // Default options allow 135°, but manual urban roads are hard-capped at
            // 90°. This corner is 91° as rendered (Web-Mercator); in raw lon/lat
            // degrees it is only ~80.6°, so degree-space measurement let it save.
            var ctrl = CreateController(db, factory: factory);
            var data = Json("""
                {"coordinates":[
                  {"lat":36.069422747222646,"lng":7.35019019970602},
                  {"lat":36.081,"lng":7.375},
                  {"lat":36.06074749636179,"lng":7.388888772553728}
                ],"roadTypeKey":"street"}
                """);
            var body = new FeatureSaveRequest(FeatureTypes.Road, FeatureTypes.RoadLayers.Street, "road", data);

            var result = await ctrl.SaveFeature(body);

            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
            var problem = Assert.IsType<ProblemDetails>(objResult.Value);
            Assert.Contains("turn", problem.Detail, StringComparison.OrdinalIgnoreCase);
            Assert.Empty(db.Roads);
        }
    }

    [Fact]
    public async Task SaveFeature_UrbanRoadAccumulatedTurn_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            // Two 80° corners in opposite directions: each is under the default
            // 135° cap and the start→end direction is unchanged, but the total
            // turn is 160°.
            var data = Json("""
                {"coordinates":[
                  {"lat":36.0,"lng":3.0},
                  {"lat":36.0,"lng":3.1},
                  {"lat":36.09848,"lng":3.11736},
                  {"lat":36.09848,"lng":3.21736}
                ],"roadTypeKey":"street"}
                """);
            var body = new FeatureSaveRequest(FeatureTypes.Road, FeatureTypes.RoadLayers.Street, "road", data);

            var result = await ctrl.SaveFeature(body);

            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
            var problem = Assert.IsType<ProblemDetails>(objResult.Value);
            Assert.Contains("total", problem.Detail, StringComparison.OrdinalIgnoreCase);
            Assert.Empty(db.Roads);
        }
    }

    [Theory]
    [InlineData(FeatureTypes.RoadLayers.HighSpeedMotorway)]
    [InlineData(FeatureTypes.RoadLayers.NationalRoad)]
    [InlineData(FeatureTypes.RoadLayers.WilayaRoad)]
    [InlineData(FeatureTypes.RoadLayers.CommunalRoad)]
    [InlineData(FeatureTypes.RoadLayers.DirtRoad)]
    public async Task SaveFeature_DispersedRoadSharpTurn_Returns201(string roadLayer)
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            // The same U-turn is allowed for every dispersed-settlement road type.
            var data = Json($$"""
                {"coordinates":[{"lat":36.0,"lng":3.0},{"lat":36.0,"lng":3.1},{"lat":36.0,"lng":3.0}],"roadTypeKey":"{{roadLayer}}"}
                """);
            var body = new FeatureSaveRequest(FeatureTypes.Road, roadLayer, "road", data);

            var result = await ctrl.SaveFeature(body);

            var created = Assert.IsType<ObjectResult>(result);
            Assert.Equal(201, created.StatusCode);
            Assert.Equal(1, await db.Roads.CountAsync());
        }
    }

    [Fact]
    public async Task SaveFeature_NullIslandEntrance_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var roadId = Guid.NewGuid();
            db.Roads.Add(new Road
            {
                Id = roadId,
                UserId = UserId,
                Layer = FeatureTypes.RoadLayers.Street,
                Data = "{}",
                Label = "road",
                UpdatedAt = FixedUtcNow
            });
            await db.SaveChangesAsync();

            var ctrl = CreateController(db, factory: factory);
            var data = Json($$"""{"lat":0,"lng":0,"coordinates":[{"lat":0,"lng":0}],"roadDbId":"{{roadId}}"}""");
            var body = new FeatureSaveRequest(FeatureTypes.HouseEntrance, FeatureTypes.HouseEntranceLayers.Main, "entrance", data);

            var result = await ctrl.SaveFeature(body);

            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
            Assert.Empty(db.HouseEntrances);
        }
    }

    [Fact]
    public async Task SaveFeature_ValidArea_Returns201()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);

            var data = Json("""{"coordinates":[[{"lat":36.0,"lng":3.0}]]}""");
            var body = new FeatureSaveRequest(FeatureTypes.Area, FeatureTypes.AreaLayers.CentralUrban, "area", data);

            var result = await ctrl.SaveFeature(body);

            var created = Assert.IsType<ObjectResult>(result);
            Assert.Equal(201, created.StatusCode);
            Assert.Equal(1, await db.Areas.CountAsync());
        }
    }

    [Fact]
    public async Task SaveFeature_ValidRoundabouts_Returns201AndPersists()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);

            var data = Json("""{"type":"roundabouts","lat":36.0,"lng":3.0,"radius":500,"roundaboutsTypeKey":"city_center"}""");
            var body = new FeatureSaveRequest(
                FeatureTypes.Roundabouts,
                FeatureTypes.RoundaboutsLayers.Default,
                "City Center",
                data);

            var result = await ctrl.SaveFeature(body);

            var created = Assert.IsType<ObjectResult>(result);
            Assert.Equal(201, created.StatusCode);
            var saved = Assert.Single(db.Roundabouts);
            Assert.Equal("City Center", saved.Label);
            Assert.Contains("\"roundaboutsTypeKey\":\"city_center\"", saved.Data);
        }
    }

    [Fact]
    public async Task SaveFeature_Area_QueuesDispersedRefresh()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var data = Json("""{"coordinates":[[{"lat":36.0,"lng":3.0}]]}""");
            var body = new FeatureSaveRequest(FeatureTypes.Area, FeatureTypes.AreaLayers.CentralUrban, "area", data);

            await ctrl.SaveFeature(body);

            featureServiceMock.Verify(
                s => s.QueueDispersedRefreshAsync(UserId, 1),
                Times.Once);
        }
    }

    [Fact]
    public async Task SaveFeature_NonArea_DoesNotQueueDispersedRefresh()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var data = Json("""{"coordinates":[{"lat":36.0,"lng":3.0}]}""");
            var body = new FeatureSaveRequest(FeatureTypes.Road, FeatureTypes.RoadLayers.Street, "road", data);

            await ctrl.SaveFeature(body);

            featureServiceMock.Verify(
                s => s.QueueDispersedRefreshAsync(It.IsAny<Guid>(), It.IsAny<int?>()),
                Times.Never);
        }
    }

    // ── POST /api/clear ───────────────────────────────────────────────────

    [Fact]
    public async Task ClearFeatures_NotConfirmed_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var result = await ctrl.ClearFeatures(new ClearFeaturesRequest(Confirm: false));
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task ClearFeatures_Confirmed_Returns200()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.ClearAllFeaturesAsync(UserId, It.IsAny<CancellationToken>()))
            .ReturnsAsync(2);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);

            var result = await ctrl.ClearFeatures(new ClearFeaturesRequest(Confirm: true));
            var ok = Assert.IsType<OkObjectResult>(result);
            Assert.Equal(200, ok.StatusCode);
            featureServiceMock.Verify(
                s => s.ClearAllFeaturesAsync(UserId, It.IsAny<CancellationToken>()), Times.Once);
        }
    }

    // ── POST /api/clear-roads ─────────────────────────────────────────────

    [Fact]
    public async Task ClearRoads_NotConfirmed_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var result = await ctrl.ClearRoads(new ClearFeaturesRequest(Confirm: false));
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task ClearRoads_Confirmed_Returns200()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.ClearAllRoadsAsync(UserId, It.IsAny<CancellationToken>()))
            .ReturnsAsync(3);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);

            var result = await ctrl.ClearRoads(new ClearFeaturesRequest(Confirm: true));
            var ok = Assert.IsType<OkObjectResult>(result);
            Assert.Equal(200, ok.StatusCode);
            featureServiceMock.Verify(
                s => s.ClearAllRoadsAsync(UserId, It.IsAny<CancellationToken>()), Times.Once);
        }
    }

    // ── POST /api/update/{id} ─────────────────────────────────────────────

    [Fact]
    public async Task UpdateFeature_NotFound_Returns404()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var body = new FeatureUpdateRequest(Label: "new", Data: null);
            var result = await ctrl.UpdateFeature(Guid.NewGuid(), body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(404, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task UpdateFeature_NotOwned_Returns404()
    {
        // Ownership is enforced by UpdateFeatureAsync's WHERE user_id clause
        // (there is no dedicated ownership check in the controller), so a
        // feature belonging to another user is invisible: the update reports
        // "not found". Mock the service to model that scoping.
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.GetFeatureTypeAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(FeatureTypes.Road);
        featureServiceMock.Setup(s => s.UpdateFeatureAsync(It.IsAny<UpdateFeatureCommand>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var body = new FeatureUpdateRequest(Label: "new_label", Data: null);
            var result = await ctrl.UpdateFeature(Guid.NewGuid(), body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(404, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task UpdateFeature_DataTooLarge_Returns400()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var fid = Guid.NewGuid();
            db.Roads.Add(new Road
            {
                Id = fid,
                UserId = UserId,
                Layer = FeatureTypes.RoadLayers.Street,
                Data = "{}",
                Label = "road",
                UpdatedAt = FixedUtcNow
            });
            db.FeatureRegistry.Add(new FeatureRegistry { Id = fid, FeatureType = FeatureTypes.Road });
            await db.SaveChangesAsync();

            var ctrl = CreateController(db, factory: factory);
            var largeData = new string('x', OversizedDataLength);
            var body = new FeatureUpdateRequest(Label: null, Data: System.Text.Json.JsonSerializer.Deserialize<JsonElement>($"\"{largeData}\""));
            var result = await ctrl.UpdateFeature(fid, body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
        }
    }

    [Fact]
    public async Task UpdateFeature_HouseEntranceRoadRefNotFound_Returns400()
    {
        // House-entrance updates can relink via roadDbId in the payload; a road
        // the user does not own (or that does not exist) must be rejected with
        // 400, mirroring the Save path.
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.GetFeatureTypeAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(FeatureTypes.HouseEntrance);
        featureServiceMock.Setup(s => s.RoadExistsAsync(It.IsAny<Guid>(), It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(false);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var data = Json($$"""{"coordinates":[{"lat":36.0,"lng":3.0}],"roadDbId":"{{Guid.NewGuid()}}"}""");
            var body = new FeatureUpdateRequest(Label: "new_label", Data: data);
            var result = await ctrl.UpdateFeature(Guid.NewGuid(), body);
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
            featureServiceMock.Verify(
                s => s.RoadExistsAsync(It.IsAny<Guid>(), UserId, It.IsAny<CancellationToken>()), Times.Once);
        }
    }

    [Fact]
    public async Task UpdateFeature_HouseEntranceRoadRefOk_ReachesService()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.GetFeatureTypeAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(FeatureTypes.HouseEntrance);
        featureServiceMock.Setup(s => s.RoadExistsAsync(It.IsAny<Guid>(), It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        featureServiceMock.Setup(s => s.UpdateFeatureAsync(It.IsAny<UpdateFeatureCommand>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var roadId = Guid.NewGuid();
            var data = Json($$"""{"coordinates":[{"lat":36.0,"lng":3.0}],"roadDbId":"{{roadId}}"}""");
            var body = new FeatureUpdateRequest(Label: "new_label", Data: data);
            var result = await ctrl.UpdateFeature(Guid.NewGuid(), body);
            Assert.IsType<OkObjectResult>(result);
            featureServiceMock.Verify(
                s => s.RoadExistsAsync(roadId, UserId, It.IsAny<CancellationToken>()), Times.Once);
            featureServiceMock.Verify(
                s => s.UpdateFeatureAsync(It.IsAny<UpdateFeatureCommand>(), It.IsAny<CancellationToken>()), Times.Once);
        }
    }

    [Fact]
    public async Task UpdateFeature_UrbanRoadSharpTurn_Returns400()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.GetFeatureTypeAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(FeatureTypes.Road);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var data = Json("""
                {"coordinates":[{"lat":36.0,"lng":3.0},{"lat":36.0,"lng":3.1},{"lat":36.0,"lng":3.0}],"roadTypeKey":"street"}
                """);
            var body = new FeatureUpdateRequest(Label: "road", Data: data);

            var result = await ctrl.UpdateFeature(Guid.NewGuid(), body);

            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, objResult.StatusCode);
            featureServiceMock.Verify(
                s => s.UpdateFeatureAsync(It.IsAny<UpdateFeatureCommand>(), It.IsAny<CancellationToken>()), Times.Never);
        }
    }

    [Fact]
    public async Task UpdateFeature_DispersedRoadSharpTurn_ReachesService()
    {
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.GetFeatureTypeAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(FeatureTypes.Road);
        featureServiceMock.Setup(s => s.UpdateFeatureAsync(It.IsAny<UpdateFeatureCommand>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);
            var data = Json("""
                {"coordinates":[{"lat":36.0,"lng":3.0},{"lat":36.0,"lng":3.1},{"lat":36.0,"lng":3.0}],"roadTypeKey":"communal_road"}
                """);
            var body = new FeatureUpdateRequest(Label: "road", Data: data);

            var result = await ctrl.UpdateFeature(Guid.NewGuid(), body);

            Assert.IsType<OkObjectResult>(result);
            featureServiceMock.Verify(
                s => s.UpdateFeatureAsync(It.IsAny<UpdateFeatureCommand>(), It.IsAny<CancellationToken>()), Times.Once);
        }
    }

    // ── DELETE /api/delete/{id} ───────────────────────────────────────────

    [Fact]
    public async Task DeleteFeature_HappyPath_Returns204()
    {
        var fid = Guid.NewGuid();
        var featureServiceMock = new Mock<IFeatureService>();
        featureServiceMock.Setup(s => s.GetFeatureTypeAsync(fid, It.IsAny<CancellationToken>()))
            .ReturnsAsync(FeatureTypes.Area);
        featureServiceMock.Setup(s => s.DeleteFeatureAsync(fid, UserId, FeatureTypes.Area, It.IsAny<CancellationToken>()))
            .ReturnsAsync(true);
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureService: featureServiceMock.Object, factory: factory);

            var result = await ctrl.DeleteFeature(fid);
            Assert.IsType<NoContentResult>(result);
            featureServiceMock.Verify(
                s => s.GetFeatureTypeAsync(fid, It.IsAny<CancellationToken>()), Times.Once);
            featureServiceMock.Verify(
                s => s.DeleteFeatureAsync(fid, UserId, FeatureTypes.Area, It.IsAny<CancellationToken>()), Times.Once);
        }
    }

    [Fact]
    public async Task DeleteFeature_NotFound_Returns404()
    {
        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, factory: factory);
            var result = await ctrl.DeleteFeature(Guid.NewGuid());
            var objResult = Assert.IsType<ObjectResult>(result);
            Assert.Equal(404, objResult.StatusCode);
        }
    }

    // ── GET /api/stats ────────────────────────────────────────────────────

    [Fact]
    public async Task GetStats_ReturnsCounts()
    {
        var statsMock = new Mock<IFeatureStatsService>();
        statsMock.Setup(s => s.GetFeatureCountsAsync(UserId, It.IsAny<CancellationToken>()))
            .ReturnsAsync(new Dictionary<string, long>
            {
                [FeatureTypes.Area] = 2,
                [FeatureTypes.Road] = 3
            });

        var (db, factory) = CreateInMemoryDbPair("FeaturesTest");
        await using (db)
        {
            var ctrl = CreateController(db, featureStatsService: statsMock.Object, factory: factory);

            var result = await ctrl.GetStats();

            var ok = Assert.IsType<OkObjectResult>(result);
            var stats = Assert.IsType<FeatureStatsResponse>(ok.Value);
            Assert.Equal(2, stats.Area);
            Assert.Equal(3, stats.Road);
            Assert.Equal(5, stats.Total);
        }
    }

}
