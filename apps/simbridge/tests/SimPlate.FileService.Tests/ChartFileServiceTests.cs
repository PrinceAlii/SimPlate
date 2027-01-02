using System.Reflection;
using SimPlate.Adapter.Protocol;
using SimPlate.Core;
using SimPlate.Core.Pairing;
using SimPlate.Core.Supervision;
using SimPlate.Core.Telemetry;
using SimPlate.FileService;
using SimPlate.TestSupport;
using Xunit;

namespace SimPlate.FileService.Tests;

/// <summary>A temporary tree: <c>root/charts</c> is selected, <c>root/outside</c> is not.</summary>
public sealed class Tree : IDisposable
{
    public Tree()
    {
        Root = Path.Combine(Path.GetTempPath(), "simplate-files-" + Guid.NewGuid().ToString("N")[..10]);
        Charts = Path.Combine(Root, "charts");
        Outside = Path.Combine(Root, "outside");
        Directory.CreateDirectory(Path.Combine(Charts, "sub"));
        Directory.CreateDirectory(Outside);
        File.WriteAllBytes(Path.Combine(Charts, "a.pdf"), PdfBytes);
        File.WriteAllBytes(Path.Combine(Charts, "sub", "b.pdf"), [1, 2, 3]);
        File.WriteAllText(Path.Combine(Charts, "notes.txt"), "notes");
        File.WriteAllText(Path.Combine(Outside, "secret.txt"), "SECRET");
        File.WriteAllBytes(Path.Combine(Outside, "secret.pdf"), [9, 9, 9]);
    }

    public static readonly byte[] PdfBytes = [.. "%PDF-1.7\n"u8, .. Enumerable.Range(0, 5000).Select(i => (byte)(i % 251))];

    public string Root { get; }

    public string Charts { get; }

    public string Outside { get; }

    public string In(string relative) => Path.Combine(Charts, relative);

    /// <summary>Creates a link. Returns false when the platform or user rights do not allow it.</summary>
    public bool TryLink(string linkPath, string target, bool directory)
    {
        try
        {
            if (directory) Directory.CreateSymbolicLink(linkPath, target);
            else File.CreateSymbolicLink(linkPath, target);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or PlatformNotSupportedException)
        {
            return false;
        }
    }

    public void Dispose()
    {
        try
        {
            Directory.Delete(Root, recursive: true);
        }
        catch (IOException)
        {
            // A test left a file open. The temporary folder is cleaned up by the system later.
        }
    }
}

// VC-WIN-6: folder boundaries, traversal, symlink and unauthorized device.
public sealed class ChartFileServiceTests : IDisposable
{
    private const string Lan = "lan-a";

    private readonly Tree _tree = new();
    private readonly ManualTimeProvider _clock = new();
    private readonly PairingService _pairing;
    private readonly ChartFileService _files;
    private readonly IssuedCredential _device;
    private readonly SharedFolder _folder;

    public ChartFileServiceTests()
    {
        _pairing = new PairingService(new string('a', 64), new InMemoryPairingStore(), _clock);
        _device = Pair(_pairing, "Laptop");
        _files = new ChartFileService(_pairing);
        _folder = _files.AddFolder(_tree.Charts).Value!;
    }

    public void Dispose() => _tree.Dispose();

    internal static IssuedCredential Pair(PairingService pairing, string name)
    {
        var invite = pairing.CreateInvite();
        var ticket = pairing.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, name, DevicePlatform.Web, "kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk"), Lan).Value!;
        PairingTestFlow.Approve(pairing, ticket);
        return pairing.CollectCredential(ticket.RequestId, ticket.ClaimToken, Lan).Value!;
    }

    private BridgeResult<FileReadHandle> Open(string path, string? credential = null) =>
        _files.Open(credential ?? _device.Credential, Lan, _folder.Id, path);

    private BridgeResult<IReadOnlyList<FileEntry>> List(string path, string? credential = null) =>
        _files.List(credential ?? _device.Credential, Lan, _folder.Id, path);

    private static byte[] ReadAll(FileReadHandle handle)
    {
        using (handle)
        {
            using var copy = new MemoryStream();
            handle.Content.CopyTo(copy);
            return copy.ToArray();
        }
    }

    // Reading

    [Fact]
    public void An_authorized_device_reads_a_file_byte_for_byte()
    {
        var result = Open("a.pdf");
        Assert.True(result.IsSuccess);
        Assert.Equal(Tree.PdfBytes.Length, result.Value!.Length);
        Assert.Equal("a.pdf", result.Value.Name);
        Assert.Equal(Tree.PdfBytes, ReadAll(result.Value));
    }

    [Fact]
    public void Reads_a_file_in_a_subfolder()
    {
        Assert.Equal<byte>([1, 2, 3], ReadAll(Open("sub/b.pdf").Value!));
    }

    [Fact]
    public void The_file_can_be_read_in_ranges_through_the_stream()
    {
        using var handle = Open("a.pdf").Value!;
        handle.Content.Seek(10, SeekOrigin.Begin);
        var buffer = new byte[20];
        handle.Content.ReadExactly(buffer);
        Assert.Equal(Tree.PdfBytes[10..30], buffer);
    }

    [Fact]
    public void A_file_the_pilot_is_editing_can_still_be_read_and_replaced()
    {
        using var writer = new FileStream(_tree.In("a.pdf"), FileMode.Open, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
        using var handle = Open("a.pdf").Value!;
        Assert.Equal(Tree.PdfBytes.Length, handle.Length);
    }

    [Fact]
    public void Lists_the_folder_and_a_subfolder()
    {
        var root = List("").Value!;
        Assert.Equal(["a.pdf", "notes.txt", "sub"], root.Select(e => e.Name).ToArray());
        Assert.True(root.Single(e => e.Name == "sub").IsDirectory);
        Assert.Equal(Tree.PdfBytes.Length, root.Single(e => e.Name == "a.pdf").Length);
        Assert.Equal(["b.pdf"], List("sub").Value!.Select(e => e.Name).ToArray());
    }

    [Fact]
    public void Devices_see_folder_ids_and_names_and_never_the_location()
    {
        var folders = _files.ListFolders(_device.Credential, Lan).Value!;
        var folder = Assert.Single(folders);
        Assert.Equal("charts", folder.Name);
        Assert.DoesNotContain(_tree.Root, folder.Id + folder.Name);
        Assert.DoesNotContain(Path.DirectorySeparatorChar, folder.Id);
    }

    [Fact]
    public void A_missing_file_and_a_missing_folder_are_reported_as_missing()
    {
        Assert.Equal(BridgeError.AssetMissing, Open("nope.pdf").Error);
        Assert.Equal(BridgeError.AssetMissing, Open("sub").Error);
        Assert.Equal(BridgeError.AssetMissing, List("nope").Error);
        Assert.Equal(BridgeError.AssetMissing, List("a.pdf").Error);
        Assert.Equal(BridgeError.AssetMissing, _files.Open(_device.Credential, Lan, "unknown-folder", "a.pdf").Error);
    }

    // Authorization

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("garbage")]
    [InlineData("nobody.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public void A_device_without_a_valid_credential_reads_nothing(string? credential)
    {
        Assert.Equal(BridgeError.NotApproved, Open("a.pdf", credential ?? "").Error);
        Assert.Equal(BridgeError.NotApproved, _files.Open(credential, "probe-" + credential, _folder.Id, "a.pdf").Error);
        Assert.Equal(BridgeError.NotApproved, _files.List(credential, "probe-" + credential, _folder.Id, "").Error);
        Assert.Equal(BridgeError.NotApproved, _files.ListFolders(credential, "probe-" + credential).Error);
    }

    [Fact]
    public void An_unauthorized_device_learns_nothing_about_which_files_exist()
    {
        var existing = _files.Open("bad.bad", "probe-1", _folder.Id, "a.pdf").Error;
        var missing = _files.Open("bad.bad", "probe-2", _folder.Id, "nope.pdf").Error;
        var escape = _files.Open("bad.bad", "probe-3", _folder.Id, "../outside/secret.txt").Error;
        var folder = _files.Open("bad.bad", "probe-4", "unknown-folder", "a.pdf").Error;
        Assert.All(new[] { existing, missing, escape, folder }, e => Assert.Equal(BridgeError.NotApproved, e));
    }

    [Fact]
    public void Revoking_a_device_blocks_the_next_read_even_from_an_open_session()
    {
        Assert.True(Open("a.pdf").IsSuccess);
        Assert.True(List("").IsSuccess);
        _pairing.Revoke(_device.DeviceId);
        Assert.Equal(BridgeError.DeviceRevoked, Open("a.pdf").Error);
        Assert.Equal(BridgeError.DeviceRevoked, List("").Error);
        Assert.Equal(BridgeError.DeviceRevoked, _files.ListFolders(_device.Credential, Lan).Error);
    }

    [Fact]
    public void A_second_device_keeps_access_when_the_first_is_revoked()
    {
        var other = Pair(_pairing, "iPad");
        _pairing.Revoke(_device.DeviceId);
        Assert.True(Open("a.pdf", other.Credential).IsSuccess);
    }

    [Fact]
    public void A_device_that_is_only_pending_approval_has_no_access()
    {
        var invite = _pairing.CreateInvite();
        var ticket = _pairing.Redeem(PairingTestFlow.Request(invite.InviteId, invite.Nonce, null, "Pending", DevicePlatform.Ios, "kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk"), "lan-p").Value!;
        Assert.Equal(BridgeError.NotApproved, Open("a.pdf", ticket.ClaimToken).Error);
        Assert.Equal(BridgeError.NotApproved, Open("a.pdf", ticket.RequestId + "." + ticket.ClaimToken).Error);
    }

    [Fact]
    public void Repeated_bad_credentials_are_rate_limited_and_reads_from_that_source_stop()
    {
        for (var i = 0; i < 10; i++) _files.Open("bad", "attacker", _folder.Id, "a.pdf");
        Assert.Equal(BridgeError.RateLimited, _files.Open(_device.Credential, "attacker", _folder.Id, "a.pdf").Error);
        Assert.True(_files.Open(_device.Credential, Lan, _folder.Id, "a.pdf").IsSuccess);
    }

    // Traversal

    [Theory]
    [InlineData("../outside/secret.txt")]
    [InlineData("..")]
    [InlineData("../")]
    [InlineData("sub/../../outside/secret.txt")]
    [InlineData("sub/..")]
    [InlineData("./a.pdf")]
    [InlineData("sub/./b.pdf")]
    [InlineData("a.pdf/../a.pdf")]
    [InlineData("/a.pdf")]
    [InlineData("/etc/passwd")]
    [InlineData("//etc/passwd")]
    [InlineData("C:/Windows/win.ini")]
    [InlineData("C:\\Windows\\win.ini")]
    [InlineData("C:a.pdf")]
    [InlineData("\\\\server\\share\\a.pdf")]
    [InlineData("..\\outside\\secret.txt")]
    [InlineData("sub\\b.pdf")]
    [InlineData("a.pdf:stream")]
    [InlineData("a.pdf::$DATA")]
    [InlineData("a.pdf.")]
    [InlineData("a.pdf ")]
    [InlineData("sub//b.pdf")]
    [InlineData("sub/")]
    [InlineData("a.pdf/")]
    [InlineData("a\0.pdf")]
    [InlineData("a\n.pdf")]
    [InlineData("*.pdf")]
    [InlineData("a?.pdf")]
    [InlineData("a|b.pdf")]
    [InlineData("CON")]
    [InlineData("con.pdf")]
    [InlineData("sub/NUL.txt")]
    [InlineData("COM1")]
    [InlineData("file:///etc/passwd")]
    public void Paths_that_are_not_plain_relative_names_are_refused(string path)
    {
        Assert.Equal(BridgeError.PermissionDenied, Open(path).Error);
        Assert.Equal(BridgeError.PermissionDenied, List(path).Error);
    }

    [Fact]
    public void Traversal_with_a_path_that_is_too_long_or_too_deep_is_refused()
    {
        Assert.Equal(BridgeError.PermissionDenied, Open(string.Join("/", Enumerable.Repeat("d", PathGuard.MaxSegments + 1))).Error);
        Assert.Equal(BridgeError.PermissionDenied, Open(new string('a', PathGuard.MaxSegmentLength + 1)).Error);
        Assert.Equal(BridgeError.PermissionDenied, Open(new string('a', PathGuard.MaxPathLength + 1)).Error);
    }

    [Fact]
    public void Percent_encoding_is_not_decoded_here_so_an_encoded_dot_dot_is_just_a_missing_name()
    {
        Assert.Equal(BridgeError.AssetMissing, Open("%2e%2e/outside/secret.txt").Error);
        Assert.Equal(BridgeError.AssetMissing, Open("..%2foutside%2fsecret.txt").Error);
    }

    [Fact]
    public void Nothing_outside_the_selected_folder_is_reachable_by_any_spelling_tried_here()
    {
        var spellings = new[]
        {
            "../outside/secret.txt", "..\\outside\\secret.txt", "sub/../../outside/secret.txt", _tree.Outside + "/secret.txt",
            "/" + _tree.Outside.TrimStart('/') + "/secret.txt", "....//outside/secret.txt", "..;/outside/secret.txt",
        };
        foreach (var s in spellings)
        {
            var result = Open(s);
            Assert.False(result.IsSuccess, s);
        }
    }

    [Fact]
    public void A_sibling_folder_whose_name_starts_with_the_selected_name_is_not_inside_it()
    {
        Assert.False(PathGuard.IsUnder(_tree.Charts, _tree.Charts + "2/file.pdf"));
        Assert.False(PathGuard.IsUnder(_tree.Charts, _tree.Charts + "-old"));
        Assert.True(PathGuard.IsUnder(_tree.Charts, _tree.Charts));
        Assert.True(PathGuard.IsUnder(_tree.Charts, Path.Combine(_tree.Charts, "sub", "b.pdf")));
        Assert.True(PathGuard.IsUnder(_tree.Charts + Path.DirectorySeparatorChar, Path.Combine(_tree.Charts, "a.pdf")));
    }

    // Links

    [Fact]
    public void A_file_link_that_points_outside_is_refused_and_not_listed()
    {
        if (!_tree.TryLink(_tree.In("leak.pdf"), Path.Combine(_tree.Outside, "secret.pdf"), directory: false)) return;
        Assert.Equal(BridgeError.PermissionDenied, Open("leak.pdf").Error);
        Assert.DoesNotContain("leak.pdf", List("").Value!.Select(e => e.Name));
    }

    [Fact]
    public void A_link_to_a_text_file_outside_is_refused()
    {
        if (!_tree.TryLink(_tree.In("leak.txt"), Path.Combine(_tree.Outside, "secret.txt"), directory: false)) return;
        Assert.Equal(BridgeError.PermissionDenied, Open("leak.txt").Error);
    }

    [Fact]
    public void A_relative_link_that_climbs_out_is_refused()
    {
        if (!_tree.TryLink(_tree.In("climb.pdf"), Path.Combine("..", "outside", "secret.pdf"), directory: false)) return;
        Assert.Equal(BridgeError.PermissionDenied, Open("climb.pdf").Error);
    }

    [Fact]
    public void A_folder_link_that_points_outside_cannot_be_entered_or_listed()
    {
        if (!_tree.TryLink(_tree.In("portal"), _tree.Outside, directory: true)) return;
        Assert.Equal(BridgeError.PermissionDenied, Open("portal/secret.pdf").Error);
        Assert.Equal(BridgeError.PermissionDenied, List("portal").Error);
        Assert.DoesNotContain("portal", List("").Value!.Select(e => e.Name));
    }

    [Fact]
    public void A_chain_of_links_that_ends_outside_is_refused()
    {
        if (!_tree.TryLink(_tree.In("hop2"), _tree.Outside, directory: true)) return;
        if (!_tree.TryLink(_tree.In("hop1"), _tree.In("hop2"), directory: true)) return;
        Assert.Equal(BridgeError.PermissionDenied, Open("hop1/secret.pdf").Error);
    }

    [Fact]
    public void A_link_to_a_sibling_folder_with_a_similar_name_is_refused()
    {
        var lookalike = _tree.Charts + "2";
        Directory.CreateDirectory(lookalike);
        File.WriteAllBytes(Path.Combine(lookalike, "x.pdf"), [7]);
        if (!_tree.TryLink(_tree.In("twin"), lookalike, directory: true)) return;
        Assert.Equal(BridgeError.PermissionDenied, Open("twin/x.pdf").Error);
    }

    [Fact]
    public void A_link_that_stays_inside_the_folder_is_allowed()
    {
        if (!_tree.TryLink(_tree.In("alias.pdf"), _tree.In("a.pdf"), directory: false)) return;
        Assert.Equal(Tree.PdfBytes, ReadAll(Open("alias.pdf").Value!));
        Assert.Contains("alias.pdf", List("").Value!.Select(e => e.Name));
    }

    [Fact]
    public void A_folder_link_inside_the_folder_is_allowed()
    {
        if (!_tree.TryLink(_tree.In("shortcut"), _tree.In("sub"), directory: true)) return;
        Assert.Equal<byte>([1, 2, 3], ReadAll(Open("shortcut/b.pdf").Value!));
    }

    [Fact]
    public void A_link_inside_pointing_at_a_file_of_another_allowed_type_still_follows_the_extension_rule()
    {
        var files = new ChartFileService(_pairing, new FileServiceOptions { AllowedExtensions = [".pdf"] });
        var folder = files.AddFolder(_tree.Charts).Value!;
        if (!_tree.TryLink(_tree.In("sneaky.pdf"), _tree.In("notes.txt"), directory: false)) return;
        Assert.Equal(BridgeError.PermissionDenied, files.Open(_device.Credential, Lan, folder.Id, "sneaky.pdf").Error);
    }

    [Fact]
    public void A_broken_link_is_reported_as_missing_and_not_listed()
    {
        if (!_tree.TryLink(_tree.In("broken.pdf"), Path.Combine(_tree.Outside, "gone.pdf"), directory: false)) return;
        Assert.Equal(BridgeError.AssetMissing, Open("broken.pdf").Error);
        Assert.DoesNotContain("broken.pdf", List("").Value!.Select(e => e.Name));
    }

    [Fact]
    public void A_link_loop_is_refused_and_does_not_hang()
    {
        if (!_tree.TryLink(_tree.In("loop1"), _tree.In("loop2"), directory: false)) return;
        if (!_tree.TryLink(_tree.In("loop2"), _tree.In("loop1"), directory: false)) return;
        var result = Open("loop1");
        Assert.False(result.IsSuccess);
        Assert.DoesNotContain("loop1", List("").Value!.Select(e => e.Name));
    }

    [Fact]
    public void A_selected_folder_replaced_by_a_link_after_selection_is_refused()
    {
        var moved = _tree.Charts + "-moved";
        Directory.Move(_tree.Charts, moved);
        if (!_tree.TryLink(_tree.Charts, _tree.Outside, directory: true))
        {
            Directory.Move(moved, _tree.Charts);
            return;
        }
        Assert.False(Open("secret.pdf").IsSuccess);
        Assert.False(List("").IsSuccess);
    }

    [Fact]
    public void A_folder_selected_through_a_link_is_stored_by_its_real_location()
    {
        var alias = Path.Combine(_tree.Root, "alias-charts");
        if (!_tree.TryLink(alias, _tree.Charts, directory: true)) return;
        var viaLink = _files.AddFolder(alias).Value!;
        Assert.Equal(_folder.Id, viaLink.Id);
        Assert.Equal(Tree.PdfBytes, ReadAll(_files.Open(_device.Credential, Lan, viaLink.Id, "a.pdf").Value!));
    }

    // Selecting folders

    [Fact]
    public void Only_fully_qualified_existing_folders_can_be_selected()
    {
        Assert.Equal(BridgeError.PermissionDenied, _files.AddFolder("charts").Error);
        Assert.Equal(BridgeError.PermissionDenied, _files.AddFolder("").Error);
        Assert.Equal(BridgeError.AssetMissing, _files.AddFolder(Path.Combine(_tree.Root, "missing")).Error);
        Assert.Equal(BridgeError.AssetMissing, _files.AddFolder(_tree.In("a.pdf")).Error);
    }

    [Fact]
    public void A_filesystem_root_cannot_be_selected()
    {
        Assert.Equal(BridgeError.PermissionDenied, _files.AddFolder(Path.GetPathRoot(_tree.Root)!).Error);
    }

    [Fact]
    public void Selecting_the_same_folder_twice_gives_the_same_id_and_removing_it_closes_access()
    {
        Assert.Equal(_folder, _files.AddFolder(_tree.Charts + Path.DirectorySeparatorChar).Value);
        Assert.Single(_files.Folders);
        Assert.True(_files.RemoveFolder(_folder.Id));
        Assert.False(_files.RemoveFolder(_folder.Id));
        Assert.Equal(BridgeError.AssetMissing, Open("a.pdf").Error);
    }

    [Fact]
    public void A_folder_that_was_not_selected_is_not_reachable_even_next_to_a_selected_one()
    {
        var other = _files.AddFolder(_tree.Outside).Value!;
        Assert.NotEqual(_folder.Id, other.Id);
        // Selecting it is the pilot's act. Without it, its files were unreachable (see the traversal tests).
        Assert.True(_files.Open(_device.Credential, Lan, other.Id, "secret.txt").IsSuccess);
        _files.RemoveFolder(other.Id);
        Assert.False(_files.Open(_device.Credential, Lan, other.Id, "secret.txt").IsSuccess);
        Assert.False(Open("../outside/secret.txt").IsSuccess);
    }

    // Extension filter

    [Fact]
    public void An_extension_list_limits_what_is_listed_and_read()
    {
        var files = new ChartFileService(_pairing, new FileServiceOptions { AllowedExtensions = [".PDF"] });
        var folder = files.AddFolder(_tree.Charts).Value!;
        Assert.Equal(["a.pdf", "sub"], files.List(_device.Credential, Lan, folder.Id, "").Value!.Select(e => e.Name).ToArray());
        Assert.True(files.Open(_device.Credential, Lan, folder.Id, "a.pdf").IsSuccess);
        Assert.Equal(BridgeError.PermissionDenied, files.Open(_device.Credential, Lan, folder.Id, "notes.txt").Error);
    }

    // Read only

    [Fact]
    public void The_service_has_no_way_to_change_a_file()
    {
        var verbs = new[] { "Write", "Delete", "Remove", "Create", "Move", "Rename", "Save", "Append", "Truncate", "Copy", "Upload", "Put" };
        var exposed = typeof(ChartFileService).GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly)
            .Select(m => m.Name).Concat(typeof(FileReadHandle).GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly).Select(m => m.Name));
        Assert.DoesNotContain(exposed, name => verbs.Any(v => name.Contains(v, StringComparison.Ordinal) && name != nameof(ChartFileService.RemoveFolder)));
    }

    [Fact]
    public void The_stream_handed_out_is_read_only()
    {
        using var handle = Open("a.pdf").Value!;
        Assert.False(handle.Content.CanWrite);
        Assert.Throws<NotSupportedException>(() => handle.Content.WriteByte(0));
        Assert.Throws<NotSupportedException>(() => handle.Content.SetLength(0));
        Assert.Equal(Tree.PdfBytes, File.ReadAllBytes(_tree.In("a.pdf")));
    }

    [Fact]
    public void Removing_a_selected_folder_does_not_touch_its_files()
    {
        _files.RemoveFolder(_folder.Id);
        Assert.True(File.Exists(_tree.In("a.pdf")));
    }

    [Fact]
    public void Listing_is_capped()
    {
        for (var i = 0; i < 20; i++) File.WriteAllBytes(_tree.In($"extra-{i:00}.pdf"), [1]);
        var files = new ChartFileService(_pairing, new FileServiceOptions { MaxListEntries = 5 });
        var folder = files.AddFolder(_tree.Charts).Value!;
        Assert.Equal(5, files.List(_device.Credential, Lan, folder.Id, "").Value!.Count);
    }

    // Separate failure domain (R3.2)

    [Fact]
    public async Task Chart_access_and_pairing_keep_working_while_the_adapter_fails_and_restarts()
    {
        var hub = new TelemetryHub(_clock);
        var launcher = new ScriptedAdapterLauncher(_clock);
        var supervisor = new AdapterSupervisor(launcher, new HubAdapterEvents(hub), _clock);
        using var cts = new CancellationTokenSource();
        var run = Task.Run(() => supervisor.RunAsync(cts.Token));
        try
        {
            for (var round = 1; round <= 3; round++)
            {
                var adapter = await launcher.WaitForStartAsync(round);
                await adapter.Adapter.SendAsync(new Hello(1, "scripted", Simulator.Msfs2024));
                await adapter.Adapter.SendAsync(new TelemetryMessage(new FakeSimulatorSource(_clock, "sess_round" + round).Tick()));
                await Wait.UntilAsync(() => hub.Latest is { State: SimState.Live } l && l.SessionId == "sess_round" + round, "live");
                Assert.Equal(Tree.PdfBytes, ReadAll(Open("a.pdf").Value!));

                adapter.Exit(1);
                await Wait.UntilAsync(() => hub.Latest?.State == SimState.Disconnected, "disconnected");
                await Wait.UntilAsync(() => supervisor.Status.State == SupervisorState.Backoff && _clock.ActiveTimers >= 1, "backoff");

                // The adapter is down. Charts still read, and a new device can still pair.
                Assert.Equal(Tree.PdfBytes, ReadAll(Open("a.pdf").Value!));
                Assert.True(List("").IsSuccess);
                Assert.True(Open("a.pdf", Pair(_pairing, "Device " + round).Credential).IsSuccess);

                _clock.Advance(supervisor.Status.RestartIn!.Value);
            }
        }
        finally
        {
            await cts.CancelAsync();
            await launcher.DrainAsync(_clock, run);
        }
    }
}

public class PathGuardTests
{
    [Theory]
    [InlineData("")]
    [InlineData("a.pdf")]
    [InlineData("sub/b.pdf")]
    [InlineData("KLAX ILS RWY 25L (2026-03).pdf")]
    [InlineData("Sydney/YSSY 34L.pdf")]
    [InlineData("a b/c d.pdf")]
    [InlineData("a..b.pdf")]
    [InlineData("...hidden")]
    [InlineData("é/ü.pdf")]
    public void Accepts_plain_relative_names(string path) => Assert.True(PathGuard.TryParseRelative(path, out _));

    [Theory]
    [InlineData(null)]
    [InlineData("..")]
    [InlineData(".")]
    [InlineData("a/../b")]
    [InlineData("/a")]
    [InlineData("a//b")]
    [InlineData("a/")]
    [InlineData("a\\b")]
    [InlineData("a:b")]
    [InlineData("a\tb")]
    [InlineData("a\u007fb")]
    [InlineData("aux.txt")]
    [InlineData("LPT9")]
    [InlineData("nul.")]
    public void Rejects_everything_else(string? path) => Assert.False(PathGuard.TryParseRelative(path, out _));

    [Fact]
    public void Splits_into_segments()
    {
        Assert.True(PathGuard.TryParseRelative("a/b/c.pdf", out var segments));
        Assert.Equal(["a", "b", "c.pdf"], segments);
        Assert.True(PathGuard.TryParseRelative("", out var none));
        Assert.Empty(none);
    }

    [Fact]
    public void Resolve_follows_a_link_in_the_folder_path_itself()
    {
        using var tree = new Tree();
        // On macOS the temporary folder sits behind /var, which is a link to /private/var.
        var (status, real) = PathGuard.Resolve(tree.Charts);
        Assert.Equal(ResolveStatus.Ok, status);
        Assert.True(Directory.Exists(real));
        Assert.Equal(real, PathGuard.Resolve(real).Path);
    }
}
