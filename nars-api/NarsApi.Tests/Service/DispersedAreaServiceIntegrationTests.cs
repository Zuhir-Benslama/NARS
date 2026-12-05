using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Moq;
using NarsApi.Data;
using NarsApi.Infrastructure;
using NarsApi.Models;
using NarsApi.Services;
using static NarsApi.Tests.TestData;
using Xunit;

namespace NarsApi.Tests.Service;

/// <summary>
/// Integration tests for <see cref="DispersedAreaService"/> against real
/// PostgreSQL + PostGIS (the recomputation is raw spatial SQL, so it cannot be
/// exercised with the InMemory provider).
/// </summary>
[Collection(PostgreSqlCollection.CollectionName)]
[Trait("Category", "Service")]
public class DispersedAreaServiceIntegrationTests(NarsDatabaseFixture fixture) : ServiceTestBase(fixture)
{
    private Guid _userId;

    protected override async Task SeedAsync()
    {
        await SeedData.SeedBasicLocationsAsync(Db);
        var user = await SeedData.CreateUserAsync(
            Db, UserRoles.CommuneUser, communeId: 1, name: "Dispersed Test User");
        _userId = user.Id;
    }

    private DispersedAreaService CreateService() => new(
        Fixture.CreateDbContextFactory(),
        Mock.Of<IDateTimeProvider>(x => x.UtcNow == FixedUtcNow),
        new MemoryCache(new MemoryCacheOptions()),
        Mock.Of<ILogger<DispersedAreaService>>());

    private async Task<List<Area>> LoadDispersedAreasAsync()
    {
        await using var db = Fixture.CreateDbContext();
        return await db.Areas
            .Where(a => a.UserId == _userId && a.Layer == FeatureTypes.AreaLayers.Dispersed)
            .ToListAsync();
    }

    private async Task AddUrbanAreaAsync(double minLng, double minLat, double maxLng, double maxLat)
    {
        Db.Areas.Add(new Area
        {
            Id = Guid.NewGuid(),
            UserId = _userId,
            Layer = FeatureTypes.AreaLayers.CentralUrban,
            Label = "Urban",
            Data = $$"""
                {"type":"areas","areaTypeKey":"central_urban","coordinates":[
                  {"lat":{{minLat}},"lng":{{minLng}}},
                  {"lat":{{minLat}},"lng":{{maxLng}}},
                  {"lat":{{maxLat}},"lng":{{maxLng}}},
                  {"lat":{{maxLat}},"lng":{{minLng}}}]}
                """,
            UpdatedAt = FixedUtcNow,
        });
        await Db.SaveChangesAsync();
    }

    [Fact]
    public async Task RefreshAsync_CommuneBoundary_ComputesAndStoresDispersedArea()
    {
        var service = CreateService();

        var geojson = await service.RefreshAsync(_userId, TestData.CommuneId1);

        Assert.NotNull(geojson);
        Assert.Contains("\"type\"", geojson);
        var area = Assert.Single(await LoadDispersedAreasAsync());
        Assert.Contains("geometry", area.Data);
        Assert.Null(service.GetLastError(_userId, TestData.CommuneId1));
    }

    [Fact]
    public async Task RefreshAsync_ExistingDispersedArea_IsReplacedNotDuplicated()
    {
        var service = CreateService();
        await service.RefreshAsync(_userId, TestData.CommuneId1);

        // Urban area covering the western half of the commune boundary: the
        // recomputed dispersed geometry differs from the full boundary.
        await AddUrbanAreaAsync(2.90, 36.70, 2.95, 36.80);
        var recomputed = await service.RefreshAsync(_userId, TestData.CommuneId1);

        Assert.NotNull(recomputed);
        var area = Assert.Single(await LoadDispersedAreasAsync());
        Assert.Contains("geometry", area.Data);
    }

    [Fact]
    public async Task RefreshAsync_UnknownCommune_ReturnsNullOrEmptyWithoutThrowing()
    {
        var service = CreateService();

        var geojson = await service.RefreshAsync(_userId, communeId: 999_999);

        // No boundary row: the LEFT JOIN yields a NULL geometry, so there is
        // nothing to store and no error is recorded.
        Assert.Null(geojson);
        Assert.Empty(await LoadDispersedAreasAsync());
        Assert.Null(service.GetLastError(_userId, 999_999));
    }
}
