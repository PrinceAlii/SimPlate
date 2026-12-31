using SimPlate.Contracts;

namespace SimPlate.Contracts.Tests;

/// <summary>
/// Locates <c>contracts/</c> by walking up from the test binary, or from SIMPLATE_CONTRACTS_DIR.
/// The golden files are read in place and never copied.
/// </summary>
internal static class ContractFiles
{
    public static readonly string Dir = Locate();

    public static readonly ContractValidator Validator =
        ContractValidator.FromDirectory(Path.Combine(Dir, "schemas"));

    private static string Locate()
    {
        var env = Environment.GetEnvironmentVariable("SIMPLATE_CONTRACTS_DIR");
        if (!string.IsNullOrEmpty(env)) return env;
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d is not null; d = d.Parent)
        {
            var candidate = Path.Combine(d.FullName, "contracts");
            if (Directory.Exists(Path.Combine(candidate, "golden"))) return candidate;
        }
        throw new DirectoryNotFoundException("contracts/golden not found above " + AppContext.BaseDirectory);
    }

    public static string[] Files(string schema, string kind)
    {
        var dir = Path.Combine(Dir, "golden", schema, kind);
        return Directory.Exists(dir)
            ? Directory.GetFiles(dir, "*.json").Select(Path.GetFileName).OfType<string>().Order(StringComparer.Ordinal).ToArray()
            : [];
    }

    public static string Read(string schema, string kind, string file) =>
        File.ReadAllText(Path.Combine(Dir, "golden", schema, kind, file));
}
