using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Xunit;
using static SimPlate.Host.Tests.LanHarness;

namespace SimPlate.Host.Tests;

// Authenticated, read-only chart file endpoints (R3.6, R12.1).
public class LanServerChartTests
{
    private static byte[] Bytes(int length, int seed = 7)
    {
        var bytes = new byte[length];
        new Random(seed).NextBytes(bytes);
        return bytes;
    }

    private static async Task<(LanHarness Lan, string Credential, string FolderId)> SetUpAsync(Func<Host.Lan.LanServerOptions, Host.Lan.LanServerOptions>? configure = null)
    {
        var lan = await LanHarness.StartAsync(configure);
        Directory.CreateDirectory(Path.Combine(lan.ChartRoot, "YSSY"));
        var folder = lan.Files.AddFolder(lan.ChartRoot).Value!;
        var credential = await lan.PairOverHttpAsync();
        return (lan, credential, folder.Id);
    }

    [Fact]
    public async Task The_folder_list_and_entries_show_only_what_the_pilot_selected_and_the_allowed_types()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "YSSY", "ils-34l.pdf"), Bytes(2048));
        File.WriteAllText(Path.Combine(lan.ChartRoot, "notes.txt"), "not a chart");
        using var client = lan.NewHttpClient();

        var folders = JsonNode.Parse((await GetAsync(client, "v1/folders", credential)).Text)!;
        var root = JsonNode.Parse((await GetAsync(client, $"v1/folders/{folderId}/entries", credential)).Text)!;
        var sub = JsonNode.Parse((await GetAsync(client, $"v1/folders/{folderId}/entries?path=YSSY", credential)).Text)!;

        Assert.Equal(folderId, folders["folders"]![0]!["id"]!.GetValue<string>());
        Assert.DoesNotContain(lan.ChartRoot, folders.ToJsonString());
        Assert.Equal(["YSSY"], root["entries"]!.AsArray().Select(e => e!["name"]!.GetValue<string>()));
        Assert.True(root["entries"]![0]!["isDirectory"]!.GetValue<bool>());
        var file = sub["entries"]![0]!;
        Assert.Equal("ils-34l.pdf", file["name"]!.GetValue<string>());
        Assert.Equal(2048, file["length"]!.GetValue<long>());
    }

    [Fact]
    public async Task A_file_downloads_byte_for_byte_with_no_sniffing_and_as_a_download()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        var content = Bytes(300_000);
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "YSSY", "plate.pdf"), content);
        using var client = lan.NewHttpClient();

        var (status, _, response) = await GetAsync(client, $"v1/folders/{folderId}/files/YSSY/plate.pdf", credential);
        using var again = new HttpRequestMessage(HttpMethod.Get, $"v1/folders/{folderId}/files/YSSY/plate.pdf");
        again.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);
        var body = await (await client.SendAsync(again)).Content.ReadAsByteArrayAsync();

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(SHA256.HashData(content), SHA256.HashData(body));
        Assert.Equal("application/pdf", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("attachment", response.Content.Headers.ContentDisposition!.DispositionType);
        Assert.Contains("bytes", response.Headers.AcceptRanges);
        Assert.NotNull(response.Headers.ETag);
    }

    [Fact]
    public async Task A_range_request_returns_206_with_exactly_the_bytes_asked_for()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        var content = Bytes(100_000);
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "plate.pdf"), content);
        using var client = lan.NewHttpClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, $"v1/folders/{folderId}/files/plate.pdf");
        request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);
        request.Headers.Range = new RangeHeaderValue(1000, 1999);

        var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.PartialContent, response.StatusCode);
        Assert.Equal(new ContentRangeHeaderValue(1000, 1999, 100_000), response.Content.Headers.ContentRange);
        Assert.Equal(content[1000..2000], await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task A_range_past_the_end_is_refused_and_HEAD_returns_the_headers_only()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "plate.pdf"), Bytes(1000));
        using var client = lan.NewHttpClient();

        using var beyond = new HttpRequestMessage(HttpMethod.Get, $"v1/folders/{folderId}/files/plate.pdf");
        beyond.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);
        beyond.Headers.Range = new RangeHeaderValue(5000, 6000);
        using var head = new HttpRequestMessage(HttpMethod.Head, $"v1/folders/{folderId}/files/plate.pdf");
        head.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);

        var beyondResponse = await client.SendAsync(beyond);
        var headResponse = await client.SendAsync(head);

        Assert.Equal(HttpStatusCode.RequestedRangeNotSatisfiable, beyondResponse.StatusCode);
        Assert.Equal(HttpStatusCode.OK, headResponse.StatusCode);
        Assert.Equal(1000, headResponse.Content.Headers.ContentLength);
        Assert.Empty(await headResponse.Content.ReadAsByteArrayAsync());
    }

    [Theory]
    [InlineData("PUT")]
    [InlineData("POST")]
    [InlineData("DELETE")]
    [InlineData("PATCH")]
    public async Task There_is_no_way_to_write_rename_or_delete(string method)
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        var path = Path.Combine(lan.ChartRoot, "plate.pdf");
        File.WriteAllBytes(path, Bytes(100));
        var before = File.ReadAllBytes(path);
        using var client = lan.NewHttpClient();

        foreach (var target in new[] { $"v1/folders/{folderId}/files/plate.pdf", $"v1/folders/{folderId}/files/new.pdf", $"v1/folders/{folderId}/entries", "v1/folders" })
        {
            using var request = new HttpRequestMessage(new HttpMethod(method), target) { Content = new ByteArrayContent(Bytes(10)) };
            request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);
            var response = await client.SendAsync(request);
            Assert.Equal(HttpStatusCode.MethodNotAllowed, response.StatusCode);
        }

        Assert.Equal(before, File.ReadAllBytes(path));
        Assert.False(File.Exists(Path.Combine(lan.ChartRoot, "new.pdf")));
    }

    [Theory]
    [InlineData("v1/folders")]
    [InlineData("v1/folders/{f}/entries")]
    [InlineData("v1/folders/{f}/files/plate.pdf")]
    public async Task The_chart_endpoints_need_a_credential(string template)
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "plate.pdf"), Bytes(100));
        using var client = lan.NewHttpClient();
        var path = template.Replace("{f}", folderId);

        var none = await GetAsync(client, path);
        var wrong = await GetAsync(client, path, credential + "x");
        var malformed = await GetAsync(client, path, configure: r => r.Headers.TryAddWithoutValidation("Authorization", "Basic " + credential));

        foreach (var response in new[] { none, wrong, malformed })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, response.Status);
            Assert.Equal("device_not_approved", ErrorCode(response.Text));
        }
    }

    [Fact]
    public async Task A_revoked_device_is_refused_on_every_chart_endpoint()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "plate.pdf"), Bytes(100));
        using var client = lan.NewHttpClient();
        lan.Pairing.Revoke(lan.Pairing.Devices.Single().DeviceId);

        foreach (var path in new[] { "v1/folders", $"v1/folders/{folderId}/entries", $"v1/folders/{folderId}/files/plate.pdf" })
        {
            var response = await GetAsync(client, path, credential);
            Assert.Equal(HttpStatusCode.Forbidden, response.Status);
            Assert.Equal("device_revoked", ErrorCode(response.Text));
        }
    }

    [Theory]
    [InlineData("../secret.pdf")]
    [InlineData("YSSY/../../secret.pdf")]
    [InlineData("%2e%2e/secret.pdf")]
    [InlineData("..%2fsecret.pdf")]
    [InlineData("%2e%2e%2fsecret.pdf")]
    [InlineData("YSSY%5c..%5c..%5csecret.pdf")]
    [InlineData("YSSY\\..\\..\\secret.pdf")]
    [InlineData("C:/Windows/win.ini")]
    [InlineData("/etc/passwd")]
    [InlineData("YSSY//plate.pdf")]
    [InlineData("secret.pdf%00.txt")]
    public async Task Path_tricks_do_not_leave_the_selected_folder(string relative)
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        var secret = Path.Combine(Directory.GetParent(lan.ChartRoot)!.FullName, "secret.pdf");
        File.WriteAllText(secret, "outside the selected folder");
        using var client = lan.NewHttpClient();

        var response = await GetAsync(client, $"v1/folders/{folderId}/files/{relative}", credential);

        Assert.NotEqual(HttpStatusCode.OK, response.Status);
        Assert.DoesNotContain("outside the selected folder", response.Text);
    }

    [Fact]
    public async Task A_link_that_leaves_the_folder_is_refused_over_HTTP()
    {
        if (OperatingSystem.IsWindows()) return; // Creating a symbolic link there needs a privilege. The Windows path is unverified.
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        var outside = Path.Combine(Directory.GetParent(lan.ChartRoot)!.FullName, "outside.pdf");
        File.WriteAllText(outside, "outside the selected folder");
        File.CreateSymbolicLink(Path.Combine(lan.ChartRoot, "link.pdf"), outside);
        using var client = lan.NewHttpClient();

        var response = await GetAsync(client, $"v1/folders/{folderId}/files/link.pdf", credential);
        var listing = await GetAsync(client, $"v1/folders/{folderId}/entries", credential);

        Assert.Equal(HttpStatusCode.Forbidden, response.Status);
        Assert.DoesNotContain("outside the selected folder", response.Text);
        Assert.DoesNotContain("link.pdf", listing.Text);
    }

    [Fact]
    public async Task A_type_that_is_not_allowed_and_a_missing_file_are_refused_with_codes()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        File.WriteAllText(Path.Combine(lan.ChartRoot, "notes.txt"), "text");
        using var client = lan.NewHttpClient();

        var notAllowed = await GetAsync(client, $"v1/folders/{folderId}/files/notes.txt", credential);
        var missing = await GetAsync(client, $"v1/folders/{folderId}/files/missing.pdf", credential);
        var unknownFolder = await GetAsync(client, "v1/folders/unknownFolder/files/plate.pdf", credential);
        var badQuery = await GetAsync(client, $"v1/folders/{folderId}/entries?path=a&path=b", credential);

        Assert.Equal("permission_denied", ErrorCode(notAllowed.Text));
        Assert.Equal(HttpStatusCode.NotFound, missing.Status);
        Assert.Equal("asset_missing", ErrorCode(missing.Text));
        Assert.Equal(HttpStatusCode.NotFound, unknownFolder.Status);
        Assert.Equal(HttpStatusCode.BadRequest, badQuery.Status);
    }

    [Fact]
    public async Task Chart_bytes_are_served_from_the_chart_service_even_while_no_simulator_is_connected()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        File.WriteAllBytes(Path.Combine(lan.ChartRoot, "plate.pdf"), Bytes(500));
        lan.Hub.AdapterDown();
        using var client = lan.NewHttpClient();

        var response = await GetAsync(client, $"v1/folders/{folderId}/files/plate.pdf", credential);

        Assert.Equal(HttpStatusCode.OK, response.Status);
    }

    private const int LargeFileSize = 96 * 1024 * 1024;

    // Every wait in the two revocation tests below is bounded, so a connection that is not cut fails the test instead of hanging the run.
    private static readonly TimeSpan NetworkBound = TimeSpan.FromSeconds(20);

    private static async Task WriteLargeFileAsync(string path)
    {
        await using var stream = File.Create(path);
        var chunk = Bytes(1024 * 1024);
        for (var i = 0; i < LargeFileSize / chunk.Length; i++) await stream.WriteAsync(chunk);
    }

    /// <summary>Starts a download of the large file with a tiny receive buffer and reads at least <paramref name="atLeast"/> bytes of it.</summary>
    private static async Task<(HttpResponseMessage Response, Stream Body, long Read)> StartLargeDownloadAsync(HttpClient client, string folderId, string credential, long atLeast, CancellationToken token)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, $"v1/folders/{folderId}/files/large.pdf");
        request.Headers.TryAddWithoutValidation("Authorization", "Bearer " + credential);
        var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        var body = await response.Content.ReadAsStreamAsync(token);
        var buffer = new byte[64 * 1024];
        var total = 0L;
        while (total < atLeast)
        {
            var read = await body.ReadAsync(buffer, token);
            if (read == 0) throw new IOException("the download ended early");
            total += read;
        }
        return (response, body, total);
    }

    [Fact]
    public async Task Revoking_a_device_cuts_a_download_in_progress()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        await WriteLargeFileAsync(Path.Combine(lan.ChartRoot, "large.pdf"));
        using var bound = new CancellationTokenSource(NetworkBound);
        using var client = lan.NewHttpClient(receiveBuffer: 4096);
        var (response, body, total) = await StartLargeDownloadAsync(client, folderId, credential, 256 * 1024, bound.Token);
        using var _response = response;
        await using var _body = body;

        lan.Pairing.Revoke(lan.Pairing.Devices.Single().DeviceId);

        var buffer = new byte[64 * 1024];
        var cut = false;
        try
        {
            int read;
            while ((read = await body.ReadAsync(buffer, bound.Token)) > 0) total += read;
            cut = total < LargeFileSize;
        }
        catch (Exception e) when (e is IOException or HttpRequestException)
        {
            cut = true;
        }
        catch (OperationCanceledException)
        {
            Assert.Fail($"the transfer was neither finished nor cut within {NetworkBound.TotalSeconds:0} s: {total} of {LargeFileSize} bytes");
        }
        Assert.True(cut, $"the transfer completed: {total} of {LargeFileSize} bytes");
        Assert.True(total < LargeFileSize);
    }

    // The download is stalled on purpose: the client stops reading, so the server's write is blocked and it never reads the file again.
    // Closing the file alone then changes nothing. Only aborting the connection ends the transfer, and the server must do that itself,
    // without waiting for the client to read or for Kestrel's minimum data rate check (240 bytes a second after a 5 second grace).
    [Fact]
    public async Task Revoking_a_device_aborts_the_connection_of_a_download_whose_client_has_stopped_reading()
    {
        var (lan, credential, folderId) = await SetUpAsync();
        await using var _ = lan;
        await WriteLargeFileAsync(Path.Combine(lan.ChartRoot, "large.pdf"));
        using var bound = new CancellationTokenSource(NetworkBound);
        using var client = lan.NewHttpClient(receiveBuffer: 4096);
        var idleConnections = lan.Server.OpenConnections; // the pairing client's connection stays open
        var (response, body, total) = await StartLargeDownloadAsync(client, folderId, credential, 64 * 1024, bound.Token);
        using var _response = response;
        await using var _body = body;
        Assert.Equal(idleConnections + 1, lan.Server.OpenConnections);
        // The client reads nothing more, so everything the server can send has gone into the socket buffers and its write is blocked.
        await Task.Delay(500, bound.Token);

        lan.Pairing.Revoke(lan.Pairing.Devices.Single().DeviceId);

        // The server side must be gone well inside Kestrel's 5 second grace period, with the client still not reading.
        var deadline = Environment.TickCount64 + 2500;
        while (lan.Server.OpenConnections > idleConnections && Environment.TickCount64 < deadline) await Task.Delay(10, bound.Token);
        Assert.True(lan.Server.OpenConnections == idleConnections, "the server still holds the connection of a revoked device's download");
        Assert.True(total < LargeFileSize);
    }
}
