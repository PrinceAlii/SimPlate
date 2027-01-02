using System.Text;
using SimPlate.Adapter.Protocol;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.Adapter.Protocol.Tests;

// Security review I2: malformed payloads are protocol errors, whatever the parser throws internally.
public class MalformedInputTests
{
    private static ProtocolFailure Fail(byte[] payload, AdapterDirection from = AdapterDirection.AdapterToCore) =>
        Assert.Throws<ProtocolException>(() => AdapterMessageCodec.Decode(payload, from)).Failure;

    [Fact]
    public void A_duplicate_key_is_not_json_we_accept()
    {
        Assert.Equal(ProtocolFailure.NotJson, Fail("{\"type\":\"heartbeat\",\"type\":\"heartbeat\"}"u8.ToArray()));
        Assert.Equal(ProtocolFailure.NotJson, Fail("{\"type\":\"hello\",\"protocolVersion\":1,\"adapter\":\"a\",\"adapter\":\"b\"}"u8.ToArray()));
    }

    [Fact]
    public void Invalid_utf8_is_not_json_we_accept()
    {
        byte[] payload = [.. "{\"type\":\"hello\",\"protocolVersion\":1,\"adapter\":\""u8, 0xFF, 0xC0, 0x80, .. "\"}"u8];
        Assert.Equal(ProtocolFailure.NotJson, Fail(payload));
        Assert.Equal(ProtocolFailure.NotJson, Fail([0xFF, 0xFE, 0xFD]));
    }

    [Fact]
    public void A_truncated_multibyte_sequence_is_not_json_we_accept()
    {
        byte[] payload = [.. "{\"type\":\"heartbeat\",\"x\":\""u8, 0xE2, 0x82, .. "\"}"u8];
        Assert.Equal(ProtocolFailure.NotJson, Fail(payload));
    }

    [Fact]
    public void Mutated_messages_only_ever_fail_as_protocol_errors()
    {
        var sim = new FakeSimulatorSource(new ManualTimeProvider());
        AdapterMessage[] seeds =
        [
            new Hello(1, "fake", Simulator.Msfs2024),
            new Heartbeat(),
            new TelemetryMessage(sim.Tick()),
            new AdapterFault("simulator_disconnected", "retry"),
        ];
        var rng = new Random(20260101);
        var outcomes = new Dictionary<string, int>();

        for (var i = 0; i < 20_000; i++)
        {
            var bytes = AdapterMessageCodec.Encode(seeds[rng.Next(seeds.Length)]);
            for (var m = rng.Next(1, 4); m > 0; m--)
            {
                switch (rng.Next(4))
                {
                    case 0:
                        bytes[rng.Next(bytes.Length)] = (byte)rng.Next(256);
                        break;
                    case 1:
                        bytes = bytes[..rng.Next(bytes.Length)];
                        break;
                    case 2:
                        var at = rng.Next(bytes.Length);
                        bytes = [.. bytes[..at], .. bytes[at..Math.Min(bytes.Length, at + rng.Next(1, 12))], .. bytes[at..]];
                        break;
                    default:
                        var key = Encoding.UTF8.GetBytes("\"type\":\"heartbeat\",");
                        bytes = [.. bytes[..1], .. key, .. bytes[1..]];
                        break;
                }
                if (bytes.Length == 0) break;
            }

            try
            {
                AdapterMessageCodec.Decode(bytes, AdapterDirection.AdapterToCore);
            }
            catch (ProtocolException)
            {
                // The only failure a peer can cause.
            }
            catch (Exception e)
            {
                outcomes[e.GetType().Name] = outcomes.GetValueOrDefault(e.GetType().Name) + 1;
            }
        }

        Assert.Empty(outcomes);
    }
}
