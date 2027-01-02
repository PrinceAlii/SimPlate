using SimPlate.Contracts;
using Xunit;

namespace SimPlate.Contracts.Tests;

// The schemas embedded in the assembly must give the same answers as the files in contracts/schemas.
public class EmbeddedSchemasTests
{
    [Fact]
    public void Loads_every_schema()
    {
        foreach (var name in ContractValidator.SchemaNames)
            Assert.True(ContractSchemas.Validator.Validate(name, "{}").Code is not null, name);
    }

    [Theory]
    [MemberData(nameof(GoldenTests.ValidCases), MemberType = typeof(GoldenTests))]
    public void Accepts_valid_golden_document(string schema, string file) =>
        Assert.True(ContractSchemas.Validator.Validate(schema, ContractFiles.Read(schema, "valid", file)).IsValid);

    [Theory]
    [MemberData(nameof(GoldenTests.InvalidCases), MemberType = typeof(GoldenTests))]
    public void Rejects_invalid_golden_document(string schema, string file) =>
        Assert.False(ContractSchemas.Validator.Validate(schema, ContractFiles.Read(schema, "invalid", file)).IsValid);
}
