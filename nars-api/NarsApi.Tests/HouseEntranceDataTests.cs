using NarsApi.Infrastructure;
using Xunit;

namespace NarsApi.Tests;

/// <summary>
/// Unit tests for <see cref="HouseEntranceData"/>: the JSONB helpers that read
/// and rewrite entrance side, number, position and special-numbering metadata.
/// Malformed rows must degrade to "absent" instead of throwing.
/// </summary>
public class HouseEntranceDataTests
{
    // ── TryGetSide ───────────────────────────────────────────────────────────

    [Theory]
    [InlineData("""{"side":"left"}""", "left")]
    [InlineData("""{"side":"right"}""", "right")]
    [InlineData("""{"side":"up"}""", null)]
    [InlineData("""{"side":1}""", null)]
    [InlineData("""{"other":"left"}""", null)]
    [InlineData("not json", null)]
    public void TryGetSide_ParsesValidSideOnly(string data, string? expected)
    {
        Assert.Equal(expected, HouseEntranceData.TryGetSide(data));
    }

    // ── TryGetEntranceNumber ────────────────────────────────────────────────

    [Fact]
    public void TryGetEntranceNumber_PresentInteger_ReturnsTrue()
    {
        Assert.True(HouseEntranceData.TryGetEntranceNumber("""{"entranceNumber":7}""", out var number));
        Assert.Equal(7, number);
    }

    [Theory]
    [InlineData("""{"other":7}""")]
    [InlineData("""{"entranceNumber":"seven"}""")]
    [InlineData("not json")]
    public void TryGetEntranceNumber_AbsentOrInvalid_ReturnsFalse(string data)
    {
        Assert.False(HouseEntranceData.TryGetEntranceNumber(data, out var number));
        Assert.Equal(0, number);
    }

    // ── TryGetLatLng ────────────────────────────────────────────────────────

    [Fact]
    public void TryGetLatLng_ValidPosition_ReturnsTrue()
    {
        Assert.True(HouseEntranceData.TryGetLatLng("""{"lat":36.4,"lng":2.9}""", out var lat, out var lng));
        Assert.Equal(36.4, lat);
        Assert.Equal(2.9, lng);
    }

    [Theory]
    [InlineData("""{"lat":36.4}""")]
    [InlineData("""{"lng":2.9}""")]
    [InlineData("""{"lat":0,"lng":0}""")]
    [InlineData("""{"lat":"north","lng":2.9}""")]
    [InlineData("not json")]
    public void TryGetLatLng_MissingInvalidOrNullIsland_ReturnsFalse(string data)
    {
        Assert.False(HouseEntranceData.TryGetLatLng(data, out var lat, out var lng));
        Assert.Equal(0, lat);
        Assert.Equal(0, lng);
    }

    // ── HasNullIslandPosition ───────────────────────────────────────────────

    [Theory]
    [InlineData("""{"lat":0,"lng":0}""")]
    [InlineData("""{"coordinates":[[0,0]]}""")]
    [InlineData("""{"coordinates":[{"lat":0,"lng":0}]}""")]
    [InlineData("""{"coordinates":[[0,0],[1,1]]}""")]
    public void HasNullIslandPosition_ZeroCoordinates_ReturnsTrue(string data)
    {
        Assert.True(HouseEntranceData.HasNullIslandPosition(data));
    }

    [Theory]
    [InlineData("""{"lat":36.4,"lng":2.9}""")]
    [InlineData("""{"coordinates":[[2.9,36.4]]}""")]
    [InlineData("""{"coordinates":[{"lat":36.4,"lng":2.9}]}""")]
    [InlineData("""{"coordinates":[]}""")]
    [InlineData("""{"coordinates":[[0]]}""")]
    [InlineData("""{"coordinates":[["a","b"]]}""")]
    [InlineData("""{"lat":0}""")]
    [InlineData("null")]
    [InlineData("not json")]
    public void HasNullIslandPosition_NonZeroOrUnusable_ReturnsFalse(string data)
    {
        Assert.False(HouseEntranceData.HasNullIslandPosition(data));
    }

    // ── TryReadEntranceNumber ──────────────────────────────────────────────

    [Fact]
    public void TryReadEntranceNumber_MatchingSide_ReturnsNumber()
    {
        Assert.True(HouseEntranceData.TryReadEntranceNumber("""{"side":"left","entranceNumber":3}""", "left", out var number));
        Assert.Equal(3, number);
    }

    [Theory]
    [InlineData("""{"side":"right","entranceNumber":3}""", "left")]
    [InlineData("""{"side":"left"}""", "left")]
    public void TryReadEntranceNumber_MismatchedSideOrNoNumber_ReturnsFalse(string data, string side)
    {
        Assert.False(HouseEntranceData.TryReadEntranceNumber(data, side, out _));
    }

    // ── TryGetNumberSuffix ─────────────────────────────────────────────────

    [Fact]
    public void TryGetNumberSuffix_Present_ReturnsSuffix()
    {
        Assert.Equal("A", HouseEntranceData.TryGetNumberSuffix("""{"numberSuffix":"A"}"""));
    }

    [Theory]
    [InlineData("""{"other":"A"}""")]
    [InlineData("not json")]
    public void TryGetNumberSuffix_AbsentOrInvalid_ReturnsNull(string data)
    {
        Assert.Null(HouseEntranceData.TryGetNumberSuffix(data));
    }

    // ── SetNumberSuffix ────────────────────────────────────────────────────

    [Fact]
    public void SetNumberSuffix_Null_RemovesExistingSuffix()
    {
        var result = HouseEntranceData.SetNumberSuffix("""{"numberSuffix":"A","side":"left"}""", null);

        Assert.DoesNotContain("numberSuffix", result);
        Assert.Contains("\"left\"", result);
    }

    [Fact]
    public void SetNumberSuffix_Value_SetsSuffix()
    {
        var result = HouseEntranceData.SetNumberSuffix("""{"side":"left"}""", "B");

        Assert.Contains("\"numberSuffix\":\"B\"", result);
    }

    [Fact]
    public void SetNumberSuffix_NullJson_StartsFromEmptyObject()
    {
        var result = HouseEntranceData.SetNumberSuffix("null", "C");

        Assert.Contains("\"numberSuffix\":\"C\"", result);
    }

    // ── TryGetMainEntranceDbId ─────────────────────────────────────────────

    [Fact]
    public void TryGetMainEntranceDbId_ValidGuid_ReturnsTrue()
    {
        var id = Guid.NewGuid();
        Assert.True(HouseEntranceData.TryGetMainEntranceDbId(
            $$"""{"mainEntranceDbId":"{{id}}"}""", out var parsed));
        Assert.Equal(id, parsed);
    }

    [Theory]
    [InlineData("""{"mainEntranceDbId":"not-a-guid"}""")]
    [InlineData("""{"mainEntranceDbId":42}""")]
    [InlineData("""{"other":"x"}""")]
    [InlineData("not json")]
    public void TryGetMainEntranceDbId_MissingOrInvalid_ReturnsFalse(string data)
    {
        Assert.False(HouseEntranceData.TryGetMainEntranceDbId(data, out var id));
        Assert.Equal(Guid.Empty, id);
    }

    // ── SetSpecialNumberingMetadata ───────────────────────────────────────

    [Fact]
    public void SetSpecialNumberingMetadata_WithStartPoint_StoresAllFields()
    {
        var featureId = Guid.NewGuid();
        var result = HouseEntranceData.SetSpecialNumberingMetadata(
            "{}", "cite", featureId, (36.4, 2.9));

        Assert.Contains("\"numberingMode\":\"cite\"", result);
        Assert.Contains($"\"numberingFeatureId\":\"{featureId}\"", result);
        Assert.Contains("\"numberingStart\"", result);
        Assert.Contains("\"lat\":36.4", result);
        Assert.Contains("\"lng\":2.9", result);
    }

    [Fact]
    public void SetSpecialNumberingMetadata_NoStartPoint_RemovesExistingStart()
    {
        var result = HouseEntranceData.SetSpecialNumberingMetadata(
            """{"numberingStart":{"lat":1,"lng":2}}""", "lotissement", Guid.NewGuid(), null);

        Assert.DoesNotContain("numberingStart", result);
    }

    [Fact]
    public void SetSpecialNumberingMetadata_NullJson_StartsFromEmptyObject()
    {
        var result = HouseEntranceData.SetSpecialNumberingMetadata(
            "null", "cite", Guid.NewGuid(), null);

        Assert.Contains("\"numberingMode\":\"cite\"", result);
    }
}
