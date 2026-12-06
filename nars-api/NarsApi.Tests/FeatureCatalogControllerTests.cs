using System.Security.Claims;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Moq;
using NarsApi.Controllers;
using NarsApi.DTOs;
using NarsApi.Infrastructure;
using NarsApi.Models;
using NarsApi.Services;
using static NarsApi.Tests.TestData;
using Xunit;

namespace NarsApi.Tests;

public class FeatureCatalogControllerTests
{
    private static FeatureCatalogController CreateController(
        IFeatureStatsService? featureStatsService = null,
        Guid? authenticatedUserId = null)
    {
        var ctrl = new FeatureCatalogController(
            featureStatsService ?? Mock.Of<IFeatureStatsService>(),
            Mock.Of<IWebHostEnvironment>());

        var claims = new List<Claim>();
        if (authenticatedUserId.HasValue)
        {
            claims.Add(new Claim(ClaimNames.UserId, authenticatedUserId.Value.ToString()));
        }

        ctrl.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, "TestAuth")),
            }
        };

        return ctrl;
    }

    // ── GetFeatureTypes ─────────────────────────────────────────────────

    [Fact]
    public void GetFeatureTypes_ReturnsAllTypes()
    {
        var ctrl = CreateController();

        var result = ctrl.GetFeatureTypes();

        var ok = Assert.IsType<OkObjectResult>(result);
        var types = Assert.IsType<List<FeatureTypeDefinition>>(ok.Value);
        var keys = types.Select(t => t.Key).OrderBy(k => k, StringComparer.Ordinal).ToArray();
        Assert.Equal(ExpectedFeatureTypeCount, keys.Length);
        Assert.Equal(keys.Length, keys.Distinct().Count());
        Assert.Equal(
            FeatureTypeRegistry.GetAllTypes().OrderBy(k => k, StringComparer.Ordinal),
            keys);
    }

    [Fact]
    public void GetFeatureTypes_ExposesEverySelectableAreaAndRoadLayer()
    {
        var types = FeatureCatalog.GetCatalog().ToDictionary(t => t.Key);

        var areaLayers = types[FeatureTypes.Area].Layers.Select(l => l.Key).ToHashSet();
        Assert.Empty(FeatureTypes.AreaLayers.Selectable.Except(areaLayers));

        var roadLayers = types[FeatureTypes.Road].Layers.Select(l => l.Key).ToHashSet();
        Assert.Empty(FeatureTypes.RoadLayers.All.Except(roadLayers));
    }

    [Fact]
    public void GetFeatureTypes_ExposesSingleRoundaboutsLayer()
    {
        var ok = Assert.IsType<OkObjectResult>(CreateController().GetFeatureTypes());
        var types = Assert.IsType<List<FeatureTypeDefinition>>(ok.Value);
        var roundabouts = Assert.Single(types, t => t.Key == FeatureTypes.Roundabouts);

        var layer = Assert.Single(roundabouts.Layers);
        Assert.Equal(FeatureTypes.RoundaboutsLayers.Default, layer.Key);
    }

    // ── LoadByLayer ─────────────────────────────────────────────────────

    [Fact]
    public async Task LoadByLayer_ValidLayer_ReturnsFeatures()
    {
        var userId = Guid.NewGuid();
        var features = new List<FeatureResult>
        {
            new("id-1", FeatureTypes.Area, FeatureTypes.AreaLayers.CentralUrban, "Area 1",
                ToJsonElement("{}"), "2025-06-01T12:00:00Z"),
        };
        var mock = new Mock<IFeatureStatsService>();
        mock.Setup(s => s.LoadByLayerAsync(
                userId, FeatureTypes.AreaLayers.CentralUrban, 0, 100, It.IsAny<CancellationToken>()))
            .ReturnsAsync((features, 1));

        var ctrl = CreateController(featureStatsService: mock.Object, authenticatedUserId: userId);

        var result = await ctrl.LoadByLayer(FeatureTypes.AreaLayers.CentralUrban, 0, 100);

        var ok = Assert.IsType<OkObjectResult>(result);
        var resp = Assert.IsType<LoadFeaturesResponse<FeatureResult>>(ok.Value);
        Assert.Single(resp.Features);
        Assert.Equal(1, resp.Count);
    }

    [Fact]
    public async Task LoadByLayer_TakeClampedTo500()
    {
        var userId = Guid.NewGuid();
        var mock = new Mock<IFeatureStatsService>();
        mock.Setup(s => s.LoadByLayerAsync(
                userId, FeatureTypes.RoadLayers.Boulevard, 0, It.IsAny<int>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(([], 0));

        var ctrl = CreateController(featureStatsService: mock.Object, authenticatedUserId: userId);

        var result = await ctrl.LoadByLayer(FeatureTypes.RoadLayers.Boulevard, 0, 9999);

        var ok = Assert.IsType<OkObjectResult>(result);
        var resp = Assert.IsType<LoadFeaturesResponse<FeatureResult>>(ok.Value);
        Assert.Equal(500, resp.Take);

        // The clamped page size must be what reaches the service, not just
        // what the response echoes back.
        mock.Verify(s => s.LoadByLayerAsync(
            userId, FeatureTypes.RoadLayers.Boulevard, 0, 500, It.IsAny<CancellationToken>()), Times.Once);
    }

    [Fact]
    public void GetFeatureTypes_EachTypeHasLayers()
    {
        var ctrl = CreateController();

        var result = ctrl.GetFeatureTypes();

        var ok = Assert.IsType<OkObjectResult>(result);
        var types = Assert.IsType<List<FeatureTypeDefinition>>(ok.Value);
        foreach (var type in types)
        {
            Assert.NotEmpty(type.Layers);
            Assert.NotEmpty(type.Label);
            Assert.NotEmpty(type.Icon);
        }
    }
}
