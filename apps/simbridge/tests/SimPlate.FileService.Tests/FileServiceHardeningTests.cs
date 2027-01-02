using SimPlate.Core;
using SimPlate.Core.Pairing;
using SimPlate.FileService;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.FileService.Tests;

// Security review M2 (file side) and M3.
public sealed class FileServiceRevocationTests : IDisposable
{
    private const string Lan = "lan-a";

    private readonly Tree _tree = new();
    private readonly ManualTimeProvider _clock = new();
    private readonly PairingService _pairing;
    private readonly ChartFileService _files;
    private readonly SharedFolder _folder;

    public FileServiceRevocationTests()
    {
        _pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), _clock);
        _files = new ChartFileService(_pairing);
        _folder = _files.AddFolder(_tree.Charts).Value!;
    }

    public void Dispose() => _tree.Dispose();

    private FileReadHandle Open(IssuedCredential device) =>
        _files.Open(device.Credential, Lan, _folder.Id, "a.pdf").Value!;

    [Fact]
    public void A_file_a_device_has_open_stops_reading_when_the_device_is_revoked()
    {
        var device = PairingTestFlow.Pair(_pairing, "Lost iPad");
        using var handle = Open(device);
        var buffer = new byte[10];
        Assert.Equal(10, handle.Content.Read(buffer));

        _pairing.Revoke(device.DeviceId);

        Assert.Throws<ObjectDisposedException>(() => handle.Content.Read(buffer));
    }

    [Fact]
    public void Revoking_one_device_leaves_the_open_files_of_another_device_alone()
    {
        var lost = PairingTestFlow.Pair(_pairing, "Lost iPad");
        var kept = PairingTestFlow.Pair(_pairing, "Laptop");
        using var lostHandle = Open(lost);
        using var keptHandle = Open(kept);

        _pairing.Revoke(lost.DeviceId);

        Assert.Equal(10, keptHandle.Content.Read(new byte[10]));
        Assert.False(keptHandle.Revoked.IsCancellationRequested);
        Assert.True(lostHandle.Revoked.IsCancellationRequested);
    }

    [Fact]
    public void The_holder_of_a_file_is_told_of_the_revocation_before_the_file_closes()
    {
        var device = PairingTestFlow.Pair(_pairing, "Lost iPad");
        using var handle = Open(device);
        bool? stillOpenWhenTold = null;
        using var registration = handle.Revoked.Register(() => stillOpenWhenTold = handle.Content.CanRead);

        _pairing.Revoke(device.DeviceId);

        Assert.True(stillOpenWhenTold);
        Assert.False(handle.Content.CanRead);
    }

    [Fact]
    public void Closing_a_file_normally_is_not_reported_as_a_revocation()
    {
        var device = PairingTestFlow.Pair(_pairing);
        var handle = Open(device);

        handle.Dispose();

        Assert.False(handle.Revoked.IsCancellationRequested);
    }

    [Fact]
    public void A_holder_callback_that_throws_does_not_leave_the_file_open_or_skip_the_next_file()
    {
        var device = PairingTestFlow.Pair(_pairing);
        using var first = Open(device);
        using var second = Open(device);
        using var bad = first.Revoked.Register(() => throw new InvalidOperationException("holder failed"));

        _pairing.Revoke(device.DeviceId);

        Assert.False(first.Content.CanRead);
        Assert.False(second.Content.CanRead);
        Assert.True(second.Revoked.IsCancellationRequested);
    }

    [Fact]
    public void A_handle_already_disposed_by_the_device_is_not_a_problem_at_revocation()
    {
        var device = PairingTestFlow.Pair(_pairing);
        Open(device).Dispose();

        Assert.True(_pairing.Revoke(device.DeviceId));
    }

    /// <summary>Authenticates, then lets the device be revoked before the caller continues, as a revocation in that gap would.</summary>
    private sealed class RevokesAfterAuthenticating(PairingService inner) : IDeviceAuthenticator, IRevocationSource
    {
        public event Action<string>? DeviceRevoked;

        public AuthResult Authenticate(string? credential, string sourceKey)
        {
            var result = inner.Authenticate(credential, sourceKey);
            if (result.Device is { } device)
            {
                inner.Revoke(device.DeviceId);
                DeviceRevoked?.Invoke(device.DeviceId);
            }
            return result;
        }
    }

    [Fact]
    public void A_revocation_between_authentication_and_open_does_not_leave_a_readable_file()
    {
        var device = PairingTestFlow.Pair(_pairing);
        var files = new ChartFileService(new RevokesAfterAuthenticating(_pairing));
        var folder = files.AddFolder(_tree.Charts).Value!;

        var result = files.Open(device.Credential, Lan, folder.Id, "a.pdf");

        Assert.Equal(BridgeError.DeviceRevoked, result.Error);
    }
}

public sealed class FileServiceRaceTests : IDisposable
{
    private const string Lan = "lan-a";

    private readonly Tree _tree = new();
    private readonly ManualTimeProvider _clock = new();
    private readonly PairingService _pairing;
    private readonly IssuedCredential _device;

    public FileServiceRaceTests()
    {
        _pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), _clock);
        _device = PairingTestFlow.Pair(_pairing);
    }

    public void Dispose() => _tree.Dispose();

    // M3: the folder inside the chart folder is swapped for a link to an outside folder just before the open, and
    // swapped back just after it. Checking the path again after the open cannot see that.
    [Fact]
    public void A_folder_swapped_for_an_outside_link_only_while_the_file_is_opened_does_not_leak_the_outside_file()
    {
        File.WriteAllBytes(Path.Combine(_tree.Outside, "b.pdf"), [9, 9, 9, 9]);
        var probe = Path.Combine(_tree.Root, "probe");
        if (!_tree.TryLink(probe, _tree.Outside, directory: true)) return;
        Directory.Delete(probe);
        var aside = _tree.In("sub.real");
        var options = new FileServiceOptions
        {
            BeforeOpen = () =>
            {
                Directory.Move(_tree.In("sub"), aside);
                Directory.CreateSymbolicLink(_tree.In("sub"), _tree.Outside);
            },
            AfterOpen = () =>
            {
                Directory.Delete(_tree.In("sub"));
                Directory.Move(aside, _tree.In("sub"));
            },
        };
        var files = new ChartFileService(_pairing, options);
        var folder = files.AddFolder(_tree.Charts).Value!;

        var result = files.Open(_device.Credential, Lan, folder.Id, "sub/b.pdf");

        if (result.IsSuccess)
        {
            using var handle = result.Value!;
            using var copy = new MemoryStream();
            handle.Content.CopyTo(copy);
            Assert.Fail("the open handle reads " + string.Join(",", copy.ToArray()) + " from " + _tree.Outside);
        }
        Assert.Equal(BridgeError.PermissionDenied, result.Error);
    }

    [Fact]
    public void A_file_inside_the_folder_still_opens_when_nothing_is_swapped()
    {
        var files = new ChartFileService(_pairing, new FileServiceOptions { BeforeOpen = () => { }, AfterOpen = () => { } });
        var folder = files.AddFolder(_tree.Charts).Value!;

        using var handle = files.Open(_device.Credential, Lan, folder.Id, "sub/b.pdf").Value!;

        Assert.Equal(3, handle.Length);
    }

    [Fact]
    public void A_link_to_a_file_inside_the_folder_still_opens_through_the_handle_check()
    {
        if (!_tree.TryLink(_tree.In("alias.pdf"), _tree.In("a.pdf"), directory: false)) return;
        var files = new ChartFileService(_pairing);
        var folder = files.AddFolder(_tree.Charts).Value!;

        using var handle = files.Open(_device.Credential, Lan, folder.Id, "alias.pdf").Value!;

        Assert.Equal(Tree.PdfBytes.Length, handle.Length);
    }
}

public sealed class HandlePathTests : IDisposable
{
    private readonly Tree _tree = new();

    public void Dispose() => _tree.Dispose();

    [Fact]
    public void The_platform_reports_the_file_an_open_handle_refers_to()
    {
        var (resolved, real) = PathGuard.Resolve(_tree.In("a.pdf"));
        Assert.Equal(ResolveStatus.Ok, resolved);
        using var stream = new FileStream(real, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

        var (status, path) = HandlePath.Get(stream.SafeFileHandle);

        Assert.Equal(HandlePathStatus.Found, status);
        Assert.Equal(real, path, ignoreCase: PathGuard.PathComparison == StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void The_reported_path_follows_the_handle_not_the_name()
    {
        var (_, real) = PathGuard.Resolve(_tree.In("a.pdf"));
        using var stream = new FileStream(real, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var moved = Path.Combine(Path.GetDirectoryName(real)!, "moved.pdf");
        File.Move(real, moved);
        File.WriteAllBytes(real, [7, 7, 7]); // the old name now leads to a different file

        var (status, path) = HandlePath.Get(stream.SafeFileHandle);

        Assert.Equal(HandlePathStatus.Found, status);
        Assert.Equal(moved, path, ignoreCase: PathGuard.PathComparison == StringComparison.OrdinalIgnoreCase);
    }
}
