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

public class ValidationControllerTests
{
    private const double SharpTurnAngleDegrees = 45.0;
    private static ValidationController CreateController(
        AppDbContext db,
        IDbContextFactory<AppDbContext>? factory = null,
        IValidationService? validationService = null,
        ValidationOptions? options = null)
    {
        var ctrl = new ValidationController(
            Options.Create(options ?? new ValidationOptions()),
            validationService ?? new ValidationService(factory ?? new TestDbContextFactory(db)),
            Mock.Of<ILogger<ValidationController>>(),
            Mock.Of<IWebHostEnvironment>())
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext
                {
                    User = AuthTestHelper.CreateClaimsPrincipal(UserId, UserRoles.FieldWorker, communeId: 1)
                }
            }
        };

        return ctrl;
    }

    private static (AppDbContext db, IDbContextFactory<AppDbContext> factory) CreateDb() => CreateInMemoryDbPair("ValidationTest");

    // ── GET /api/validate/area/main-urban-exists ──────────────────────────

    [Fact]
    public async Task MainUrbanExists_WhenNoArea_ReturnsFalse()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var result = await ctrl.MainUrbanExists();
            var ok = Assert.IsType<OkObjectResult>(result);
            var payload = Assert.IsType<MainUrbanExistsResponse>(ok.Value);
            Assert.False(payload.Exists);
        }
    }

    [Fact]
    public async Task MainUrbanExists_WhenAreaExists_ReturnsTrue()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            db.Areas.Add(new Area
            {
                Id = Guid.NewGuid(),
                UserId = UserId,
                Layer = FeatureTypes.AreaLayers.CentralUrban,
                Data = "{}",
                Label = "urban",
                UpdatedAt = FixedUtcNow
            });
            await db.SaveChangesAsync();

            var ctrl = CreateController(db, factory);
            var result = await ctrl.MainUrbanExists();
            var ok = Assert.IsType<OkObjectResult>(result);
            var payload = Assert.IsType<MainUrbanExistsResponse>(ok.Value);
            Assert.True(payload.Exists);
        }
    }

    [Fact]
    public async Task SettlementsCoverage_NoCommuneContext_ReturnsCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = new ValidationController(
                Options.Create(new ValidationOptions()),
                new ValidationService(factory),
                Mock.Of<ILogger<ValidationController>>(),
                Mock.Of<IWebHostEnvironment>())
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext { User = AuthTestHelper.CreateClaimsPrincipal(UserId, UserRoles.FieldWorker, communeId: null) }
                }
            };

            var result = await ctrl.SettlementsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var payload = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.True(payload.Covered);
        }
    }

    [Fact]
    public async Task SettlementsCoverage_NoSettlements_ReturnsNotCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var result = await ctrl.SettlementsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var payload = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.False(payload.Covered);
        }
    }

    [Fact]
    public async Task SettlementsCoverage_ServiceReportsCovered_ReturnsCovered()
    {
        var svc = new Mock<IValidationService>();
        svc.Setup(s => s.CountUserSettlementsAsync(UserId, It.IsAny<CancellationToken>())).ReturnsAsync(1);
        svc.Setup(s => s.CheckSettlementCoverageAsync(UserId, 1, It.IsAny<double>(), It.IsAny<CancellationToken>())).ReturnsAsync(true);
        var (db, _) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, validationService: svc.Object);
            var result = await ctrl.SettlementsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var payload = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.True(payload.Covered);
        }
    }


    // ── POST /api/validate/road ───────────────────────────────────────────

    [Fact]
    public async Task ValidateRoad_LessThan2Points_Returns400()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateRoadRequest([new CoordDto(36.0, 3.0)]);
            var result = await ctrl.ValidateRoad(body);
            var bad = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, bad.StatusCode);
        }
    }

    [Fact]
    public async Task ValidateRoad_NaNCoordinate_Returns400()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(double.NaN, 3.0)
            ]);
            var result = await ctrl.ValidateRoad(body);
            var bad = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, bad.StatusCode);
        }
    }

    [Fact]
    public async Task ValidateRoad_InfinityCoordinate_Returns400()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(double.PositiveInfinity, 3.0)
            ]);
            var result = await ctrl.ValidateRoad(body);
            var bad = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, bad.StatusCode);
        }
    }

    [Fact]
    public async Task ValidateRoad_NoExistingRoads_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.1, 3.1)
            ]);
            var result = await ctrl.ValidateRoad(body);
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.True(resp.Valid);
        }
    }

    [Fact]
    public async Task ValidateRoad_SharpTurn_ReturnsInvalid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory, options: new ValidationOptions { RoadTurnAngleDegrees = SharpTurnAngleDegrees });

            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ]);
            var result = await ctrl.ValidateRoad(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.False(resp.Valid);
            Assert.NotNull(resp.Error);
            Assert.Contains("turn", resp.Error, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task ValidateRoad_AccumulatedTurn_ReturnsInvalid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory, options: new ValidationOptions { RoadTurnAngleDegrees = SharpTurnAngleDegrees });

            // Two 30° corners in opposite directions: each is under the 45° cap
            // and the start→end direction is unchanged, but the total is 60°.
            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.05, 3.186603),
                new CoordDto(36.05, 3.286603)
            ]);
            var result = await ctrl.ValidateRoad(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.False(resp.Valid);
            Assert.NotNull(resp.Error);
            Assert.Contains("total", resp.Error, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task ValidateRoad_DispersedRoadSharpTurn_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory, options: new ValidationOptions { RoadTurnAngleDegrees = SharpTurnAngleDegrees });

            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ], FeatureTypes.RoadLayers.CommunalRoad);
            var result = await ctrl.ValidateRoad(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.True(resp.Valid);
            Assert.Null(resp.Error);
        }
    }

    [Fact]
    public async Task ValidateRoad_UrbanScreenTurnOver90AtLatitude36_ReturnsInvalid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            // Default options (135°) must not rescue a manual urban road: the hard
            // cap is 90°, measured as rendered. This corner is 91° on screen but
            // only ~80.6° in raw lon/lat degrees.
            var ctrl = CreateController(db, factory);

            var body = new ValidateRoadRequest([
                new CoordDto(36.069422747222646, 7.35019019970602),
                new CoordDto(36.081, 7.375),
                new CoordDto(36.06074749636179, 7.388888772553728)
            ], FeatureTypes.RoadLayers.Street);
            var result = await ctrl.ValidateRoad(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.False(resp.Valid);
            Assert.NotNull(resp.Error);
            Assert.Contains("turn", resp.Error, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task ValidateRoad_NotConnected_ReturnsInvalid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserRoadsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckRoadConnectivityAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<double>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);

            var ctrl2 = CreateController(db, factory, validationService: validationMock.Object);

            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.1, 3.1)
            ]);
            var result = await ctrl2.ValidateRoad(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.False(resp.Valid);
            Assert.NotNull(resp.Error);
            Assert.Contains("connect", resp.Error, StringComparison.OrdinalIgnoreCase);
        }
    }

    // ── POST /api/validate/district ───────────────────────────────────────

    [Fact]
    public async Task ValidateDistrict_LessThan3Points_Returns400()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateDistrictRequest([new CoordDto(36.0, 3.0), new CoordDto(36.1, 3.1)], "residential");
            var result = await ctrl.ValidateDistrict(body);
            var bad = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, bad.StatusCode);
        }
    }

    [Fact]
    public async Task ValidateDistrict_NoExistingDistricts_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateDistrictRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ], "residential");
            var result = await ctrl.ValidateDistrict(body);
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateDistrictResponse>(ok.Value);
            Assert.True(resp.Valid);
        }
    }

    [Fact]
    public async Task ValidateDistrict_Overlap_ReturnsInvalid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserDistrictsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictOverlapAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            var ctrl2 = CreateController(db, factory, validationService: validationMock.Object);

            var body = new ValidateDistrictRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ], "residential");
            var result = await ctrl2.ValidateDistrict(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateDistrictResponse>(ok.Value);
            Assert.False(resp.Valid);
            Assert.NotNull(resp.Error);
            Assert.Contains("overlap", resp.Error, StringComparison.OrdinalIgnoreCase);
        }
    }

    // ── GET /api/validate/districts/coverage ──────────────────────────────

    [Fact]
    public async Task DistrictsCoverage_NoUrbanAreas_ReturnsCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var result = await ctrl.DistrictsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.True(resp.Covered);
        }
    }

    [Fact]
    public async Task ValidateRoad_OutOfRangeLatitude_Returns400()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(95.0, 3.0)
            ]);
            var result = await ctrl.ValidateRoad(body);
            var bad = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, bad.StatusCode);
        }
    }

    [Fact]
    public async Task ValidateRoad_NoRoads_TurnsWithinLimit_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.01),
                new CoordDto(36.0, 3.02),
                new CoordDto(36.0, 3.03)
            ]);
            var result = await ctrl.ValidateRoad(body);
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.True(resp.Valid);
        }
    }

    [Fact]
    public async Task ValidateRoad_Connected_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserRoadsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckRoadConnectivityAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<double>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            var ctrl = CreateController(db, factory, validationService: validationMock.Object);

            var body = new ValidateRoadRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.1, 3.1)
            ]);
            var result = await ctrl.ValidateRoad(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateRoadResponse>(ok.Value);
            Assert.True(resp.Valid);
        }
    }

    [Fact]
    public async Task ValidateDistrict_OutOfRangeLatitude_Returns400()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = CreateController(db, factory);
            var body = new ValidateDistrictRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(100.0, 3.1)
            ], "residential");
            var result = await ctrl.ValidateDistrict(body);
            var bad = Assert.IsType<ObjectResult>(result);
            Assert.Equal(400, bad.StatusCode);
        }
    }

    [Fact]
    public async Task ValidateDistrict_IndustryZone_SkipsAdjacency_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserDistrictsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictOverlapAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);

            var ctrl = CreateController(db, factory, validationService: validationMock.Object);

            var body = new ValidateDistrictRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ], FeatureTypes.DistrictLayers.IndustryZone);
            var result = await ctrl.ValidateDistrict(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateDistrictResponse>(ok.Value);
            Assert.True(resp.Valid);
        }
    }

    [Fact]
    public async Task ValidateDistrict_NoAdjacentSiblings_ReturnsValid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserDistrictsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictOverlapAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);
            validationMock.Setup(v => v.CountSiblingsInSameAreaAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(0);

            var ctrl = CreateController(db, factory, validationService: validationMock.Object);

            var body = new ValidateDistrictRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ], "residential");
            var result = await ctrl.ValidateDistrict(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateDistrictResponse>(ok.Value);
            Assert.True(resp.Valid);
        }
    }

    [Fact]
    public async Task ValidateDistrict_AdjacencyFails_ReturnsInvalid()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserDistrictsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictOverlapAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);
            validationMock.Setup(v => v.CountSiblingsInSameAreaAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictAdjacencyAsync(
                    It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);

            var ctrl = CreateController(db, factory, validationService: validationMock.Object);

            var body = new ValidateDistrictRequest([
                new CoordDto(36.0, 3.0),
                new CoordDto(36.0, 3.1),
                new CoordDto(36.1, 3.1)
            ], "residential");
            var result = await ctrl.ValidateDistrict(body);

            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<ValidateDistrictResponse>(ok.Value);
            Assert.False(resp.Valid);
            Assert.NotNull(resp.Error);
            Assert.Contains("connect", resp.Error, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task DistrictsCoverage_AnonymousUser_ReturnsCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var ctrl = new ValidationController(
                Options.Create(new ValidationOptions()),
                new ValidationService(new TestDbContextFactory(db)),
                Mock.Of<ILogger<ValidationController>>(),
                Mock.Of<IWebHostEnvironment>())
            {
                ControllerContext = new ControllerContext
                {
                    HttpContext = new DefaultHttpContext()
                }
            };

            var result = await ctrl.DistrictsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.True(resp.Covered);
        }
    }

    [Fact]
    public async Task DistrictsCoverage_AllCovered_ReturnsCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserUrbanAreasAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CountUserDistrictsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictCoverageAsync(
                    It.IsAny<Guid>(), It.IsAny<double>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            var ctrl = CreateController(db, factory, validationService: validationMock.Object);

            var result = await ctrl.DistrictsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.True(resp.Covered);
        }
    }

    [Fact]
    public async Task DistrictsCoverage_GapsRemain_ReturnsNotCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            var validationMock = new Mock<IValidationService>();
            validationMock.Setup(v => v.CountUserUrbanAreasAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CountUserDistrictsAsync(It.IsAny<Guid>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(1);
            validationMock.Setup(v => v.CheckDistrictCoverageAsync(
                    It.IsAny<Guid>(), It.IsAny<double>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);

            var ctrl = CreateController(db, factory, validationService: validationMock.Object);

            var result = await ctrl.DistrictsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.False(resp.Covered);
            Assert.Contains("gaps", resp.Message, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task DistrictsCoverage_NoDistricts_ReturnsNotCovered()
    {
        var (db, factory) = CreateDb();
        await using (db)
        {
            db.Areas.Add(new Area
            {
                Id = Guid.NewGuid(),
                UserId = UserId,
                Layer = FeatureTypes.AreaLayers.CentralUrban,
                Data = "{}",
                Label = "urban",
                UpdatedAt = FixedUtcNow
            });
            await db.SaveChangesAsync();

            var ctrl = CreateController(db, factory);
            var result = await ctrl.DistrictsCoverage();
            var ok = Assert.IsType<OkObjectResult>(result);
            var resp = Assert.IsType<DistrictCoverageResponse>(ok.Value);
            Assert.False(resp.Covered);
        }
    }
}

