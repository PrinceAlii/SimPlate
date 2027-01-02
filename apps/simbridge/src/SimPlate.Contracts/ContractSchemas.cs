using System.Text.Json.Nodes;

namespace SimPlate.Contracts;

/// <summary>
/// The schemas from <c>contracts/schemas</c>, embedded at build time. Runtime code that validates a
/// document uses <see cref="Validator"/>, so it never depends on where the repository is checked out.
/// </summary>
public static class ContractSchemas
{
    private static readonly Lazy<ContractValidator> Instance = new(Load);

    public static ContractValidator Validator => Instance.Value;

    private static ContractValidator Load()
    {
        var assembly = typeof(ContractSchemas).Assembly;
        var docs = new List<JsonNode?>();
        foreach (var name in assembly.GetManifestResourceNames().Where(n => n.EndsWith(".schema.json", StringComparison.Ordinal)).Order(StringComparer.Ordinal))
        {
            using var stream = assembly.GetManifestResourceStream(name)
                ?? throw new ContractSchemaException($"embedded schema {name} cannot be read");
            docs.Add(JsonNode.Parse(stream));
        }
        return new ContractValidator(docs);
    }
}
