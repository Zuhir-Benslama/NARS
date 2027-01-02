namespace NarsApi.Models;

/// <summary>
/// Defines the complete feature-type hierarchy used across NARS.
///
/// Top-level types (Feature.Type):
///   area | road | district | house_entrance | public_building | public_space | roundabouts
///
/// Sub-types / layers (Feature.Layer) per top-level type:
///   area            → central_urban | secondary_urban | dispersed (auto-computed)
///                     + settlement types (isolated_dwelling, hamlet, village, large_village, small_town, town, city)
///   road            → boulevard | avenue | street | drive | lane | cul_de_sac | way
///                     + dispersed-settlement roads: high_speed_motorway | national_road | wilaya_road | communal_road | dirt_road
///   district        → housing_estate | cite | urban_pole | district
///   house_entrance  → main_entrance | secondary_entrance
///   public_building → public_building
///   public_space    → garden | square
///   roundabouts     → roundabouts                 (one DB layer)
/// </summary>
///
/// The plain city center is a subtype of `roundabouts`, stored in
/// Feature.Data.roundaboutsTypeKey rather than in a separate layer/table.
public static class FeatureTypes
{
    // ── Top-level type keys ────────────────────────────────────
    public const string Area = "area";
    public const string Road = "road";
    public const string District = "district";
    public const string HouseEntrance = "house_entrance";
    public const string PublicBuilding = "public_building";
    public const string PublicSpace = "public_space";
    public const string Roundabouts = "roundabouts";
    public const string NamingPanel = "naming_panel";

    public static readonly IReadOnlySet<string> AllTypes = new HashSet<string>
    {
        Area, Road, District, HouseEntrance, PublicBuilding, PublicSpace, Roundabouts, NamingPanel
    };

    // ── Layer keys per type ────────────────────────────────────

    public static class AreaLayers
    {
        // Urban settlement subtypes (kept layer keys for backward compat)
        public const string CentralUrban = "central_urban";
        public const string SecondaryUrban = "secondary_urban";

        // Auto-computed dispersed (legacy key kept for stored data)
        public const string Dispersed = "dispersed";
        public const string Scattered = "scattered";  // legacy alias

        // Settlement types (urban classification noted in comments)
        public const string IsolatedDwelling = "isolated_dwelling"; // dispersed
        public const string Hamlet = "hamlet"; // dispersed
        public const string Village = "village"; // dispersed
        public const string LargeVillage = "large_village"; // dispersed
        public const string SmallTown = "small_town"; // dispersed
        public const string Town = "town"; // urban
        public const string City = "city"; // urban

        public static readonly IReadOnlySet<string> SettlementTypes = new HashSet<string>
        {
            IsolatedDwelling, Hamlet, Village, LargeVillage, SmallTown, Town, City
        };

        public static readonly IReadOnlySet<string> DispersedSettlementTypes = new HashSet<string>
        {
            IsolatedDwelling, Hamlet, Village, LargeVillage, SmallTown
        };

        public static readonly IReadOnlySet<string> UrbanSettlementTypes = new HashSet<string>
        {
            Town, City
        };

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            CentralUrban, SecondaryUrban, Dispersed, Scattered,
            IsolatedDwelling, Hamlet, Village, LargeVillage, SmallTown, Town, City
        };

        /// <summary>Layers considered "urban" for containment/validation (subtypes of urban areas + urban settlement types).</summary>
        public static readonly IReadOnlySet<string> Urban = new HashSet<string>
        {
            CentralUrban, SecondaryUrban, Town, City
        };

        /// <summary>All user-drawable/selectable area layers (excludes auto-computed dispersed/scattered).</summary>
        public static readonly IReadOnlySet<string> Selectable = new HashSet<string>
        {
            CentralUrban, SecondaryUrban,
            IsolatedDwelling, Hamlet, Village, LargeVillage, SmallTown, Town, City
        };
    }

    public static class RoadLayers
    {
        public const string Boulevard = "boulevard";
        public const string Avenue = "avenue";
        public const string Street = "street";
        public const string Drive = "drive";
        public const string Lane = "lane";
        public const string CulDeSac = "cul_de_sac";
        public const string Way = "way";

        // Dispersed-settlement road types
        public const string HighSpeedMotorway = "high_speed_motorway";
        public const string NationalRoad = "national_road";
        public const string WilayaRoad = "wilaya_road";
        public const string CommunalRoad = "communal_road";
        public const string DirtRoad = "dirt_road";

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            Boulevard, Avenue, Street, Drive, Lane, CulDeSac, Way,
            HighSpeedMotorway, NationalRoad, WilayaRoad, CommunalRoad, DirtRoad
        };

        public static readonly IReadOnlySet<string> Primary = new HashSet<string> { Boulevard, Avenue };
        public static readonly IReadOnlySet<string> Secondary = new HashSet<string> { Street };
        public static readonly IReadOnlySet<string> Tertiary = new HashSet<string> { Drive, Lane, CulDeSac, Way };
        public static readonly IReadOnlySet<string> DispersedSettlement = new HashSet<string>
        {
            HighSpeedMotorway, NationalRoad, WilayaRoad, CommunalRoad, DirtRoad
        };
    }

    public static class DistrictLayers
    {
        public const string HousingEstate = "housing_estate";
        public const string Cite = "cite";
        public const string UrbanPole = "urban_pole";
        public const string DistrictLayer = "district";
        public const string TradActivitiesZone = "trad_activities_zone";
        public const string IndustryZone = "industry_zone";

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            HousingEstate, Cite, UrbanPole, District, TradActivitiesZone, IndustryZone
        };
    }

    public static class HouseEntranceLayers
    {
        public const string Main = "main_entrance";
        public const string Secondary = "secondary_entrance";

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            Main, Secondary
        };
    }

    public static class PublicBuildingLayers
    {
        public const string Default = "public_building"; // legacy / fallback

        // Banking & Postal
        public const string Bank = "bank";
        public const string PostOffice = "post_office";

        // Commerce
        public const string TradeCentre = "trade_centre";
        public const string WeeklyMarket = "weekly_market";
        public const string NeighbourhoodMarket = "neighbourhood_market";

        // Culture
        public const string Library = "library";
        public const string Museum = "museum";
        public const string Theater = "theater";

        // Defence and Security
        public const string BordersGuard = "borders_guard";
        public const string Customs = "customs";
        public const string FireStation = "fire_station";
        public const string Gendarmes = "gendarmes";
        public const string MilitaryBarrack = "military_barrack";
        public const string PoliceStation = "police_station";

        // Government & Law
        public const string AdministrativeBranch = "administrative_branch";

        // Healthcare
        public const string PublicHospital = "public_hospital";
        public const string NeighborhoodHealth = "neighborhood_health";
        public const string SpecializedHospital = "specialized_hospital";
        public const string TreatmentRoom = "treatment_room";
        public const string UniversityHospital = "university_hospital";

        // Higher Education
        public const string ResearchInstitute = "research_institute";
        public const string University = "university";
        public const string UniversityDormitory = "university_dormitory";

        // National Education
        public const string College = "college";
        public const string PrimarySchool = "primary_school";
        public const string HighSchool = "high_school";

        // Religious
        public const string Cemetery = "cemetery";
        public const string Mosque = "mosque";

        // Tourism
        public const string Hostel = "hostel";
        public const string Hotel = "hotel";
        public const string Motel = "motel";

        // Transport
        public const string Airport = "airport";
        public const string BusStation = "bus_station";
        public const string TrainStation = "train_station";

        // Vocational Training and Education
        public const string SpecializedVocationalInstitute = "specialized_vocational_institute";
        public const string VocationalEducationInstitute = "vocational_education_institute";
        public const string VocationalApprenticeshipCenter = "vocational_apprenticeship_center";
        public const string VocationalTrainingInstitute = "vocational_training_institute";

        // Youth & Sports
        public const string SportsHall = "sports_hall";
        public const string LeisureCenter = "leisure_center";
        public const string SportsComplex = "sports_complex";
        public const string Stadium = "stadium";
        public const string SwimmingPool = "swimming_pool";
        public const string YouthClubs = "youth_clubs";
        public const string YouthHostel = "youth_hostel";

        // Legacy layers kept valid so features saved before the type renames
        // can still be edited. They are no longer offered in the UI.
        public const string LegacyConventionCentre = "convention_centre";
        public const string LegacyPublicMarket = "public_market";
        public const string LegacySchool = "school";
        public const string LegacySchoolLibrary = "school_library";
        public const string LegacyIndoorArena = "indoor_arena";

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            Default,
            Bank, PostOffice,
            TradeCentre, WeeklyMarket, NeighbourhoodMarket,
            Library, Museum, Theater,
            BordersGuard, Customs, FireStation, Gendarmes, MilitaryBarrack, PoliceStation,
            AdministrativeBranch,
            PublicHospital, NeighborhoodHealth, SpecializedHospital, TreatmentRoom, UniversityHospital,
            ResearchInstitute, University, UniversityDormitory,
            College, PrimarySchool, HighSchool,
            Cemetery, Mosque,
            Hostel, Hotel, Motel,
            Airport, BusStation, TrainStation,
            SpecializedVocationalInstitute, VocationalEducationInstitute,
            VocationalApprenticeshipCenter, VocationalTrainingInstitute,
            SportsHall, LeisureCenter, SportsComplex, Stadium, SwimmingPool, YouthClubs, YouthHostel,
            LegacyConventionCentre, LegacyPublicMarket, LegacySchool, LegacySchoolLibrary, LegacyIndoorArena,
        };
    }

    public static class PublicSpaceLayers
    {
        public const string Garden = "garden";
        public const string Square = "square";

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            Garden, Square
        };
    }

    public static class RoundaboutsLayers
    {
        public const string Default = "roundabouts";
        public static readonly IReadOnlySet<string> All = new HashSet<string> { Default };
    }

    /// <summary>
    /// Subtypes stored in Feature.Data.roundaboutsTypeKey. The plain city
    /// center is a special kind of roundabout and shares the same DB layer.
    /// </summary>
    public static class RoundaboutsSubtypes
    {
        public const string CityCenter = "city_center";
        public const string Roundabout = "roundabout";
        public static readonly IReadOnlySet<string> All = new HashSet<string> { CityCenter, Roundabout };
    }

    /// <summary>
    /// Numbering modes keyed by the feature layer they apply to. Kept here so
    /// the API and the client agree on the wire values.
    /// </summary>
    public static class SpecialNumberingModes
    {
        public const string Cite = "cite";
        public const string Roundabout = "roundabout";
        public const string Square = "square";

        public static readonly IReadOnlySet<string> All = new HashSet<string>
        {
            Cite, Roundabout, Square
        };
    }

    public static class NamingPanelLayers
    {
        public const string Default = "naming_panel";
        public static readonly IReadOnlySet<string> All = new HashSet<string> { Default };
    }

    // ── Validation helper ──────────────────────────────────────

    public static bool IsValidLayer(string type, string layer) => type switch
    {
        Area => AreaLayers.All.Contains(layer),
        Road => RoadLayers.All.Contains(layer),
        District => DistrictLayers.All.Contains(layer),
        HouseEntrance => HouseEntranceLayers.All.Contains(layer),
        PublicBuilding => PublicBuildingLayers.All.Contains(layer),
        PublicSpace => PublicSpaceLayers.All.Contains(layer),
        Roundabouts => RoundaboutsLayers.All.Contains(layer),
        NamingPanel => NamingPanelLayers.All.Contains(layer),
        _ => false,
    };
}
