using System.Globalization;

namespace SimPlate.Adapter.Protocol;

/// <summary>The timestamp form used in every contract document: RFC 3339 in UTC with milliseconds.</summary>
public static class WireTime
{
    private const string Format3339 = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";

    public static string Format(DateTimeOffset t) => t.UtcDateTime.ToString(Format3339, CultureInfo.InvariantCulture);

    public static bool TryParse(string s, out DateTimeOffset t) =>
        DateTimeOffset.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out t);
}
