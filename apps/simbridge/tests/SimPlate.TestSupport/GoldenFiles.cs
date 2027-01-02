namespace SimPlate.TestSupport;

/// <summary>
/// Reads the golden documents in <c>contracts/golden</c> in place, found by walking up from the test binary or from SIMPLATE_CONTRACTS_DIR.
/// A test that drives the bridge with these files checks the bridge against the same files the TypeScript, Swift and .NET validators read.
/// </summary>
public static class GoldenFiles
{
    public static readonly string ContractsDirectory = Locate();

    /// <summary>File names in <c>golden/{schema}/{kind}</c>, where <paramref name="kind"/> is <c>valid</c> or <c>invalid</c>. Empty when the folder is missing.</summary>
    public static IReadOnlyList<string> Names(string schema, string kind)
    {
        var directory = Path.Combine(ContractsDirectory, "golden", schema, kind);
        return Directory.Exists(directory)
            ? [.. Directory.GetFiles(directory, "*.json").Select(Path.GetFileName).OfType<string>().Order(StringComparer.Ordinal)]
            : [];
    }

    public static string Read(string schema, string kind, string file) =>
        File.ReadAllText(Path.Combine(ContractsDirectory, "golden", schema, kind, file));

    /// <summary>A shared test vector file under <c>contracts/testdata</c>, read in place. <paramref name="relativePath"/> uses forward slashes.</summary>
    public static string ReadTestData(string relativePath) =>
        File.ReadAllText(Path.Combine(ContractsDirectory, "testdata", Path.Combine(relativePath.Split('/'))));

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
}
