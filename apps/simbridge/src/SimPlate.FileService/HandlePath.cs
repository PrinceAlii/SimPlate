using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace SimPlate.FileService;

internal enum HandlePathStatus
{
    /// <summary>The operating system reported the path the open handle refers to.</summary>
    Found,

    /// <summary>This platform has no way to ask, so the caller falls back to checking the path again.</summary>
    Unsupported,

    /// <summary>The platform can answer but did not. The caller treats the handle as untrusted.</summary>
    Failed,
}

/// <summary>
/// The path an open file handle really refers to, asked of the operating system after the open. Checking the
/// path again proves where a name points now, not what the handle was opened on, so a link swapped in for the
/// open and swapped back after it would pass. The handle cannot be swapped.
/// </summary>
/// <remarks>
/// Windows uses GetFinalPathNameByHandle, Linux reads /proc/self/fd, and macOS uses fcntl F_GETPATH. Only the
/// macOS and Linux paths have been run. The Windows path has not.
/// </remarks>
internal static class HandlePath
{
    private const int MacOsGetPath = 50; // F_GETPATH
    private const int MacOsMaxPath = 1024; // MAXPATHLEN

    public static (HandlePathStatus Status, string? Path) Get(SafeFileHandle handle)
    {
        try
        {
            if (OperatingSystem.IsWindows()) return Windows(handle);
            if (OperatingSystem.IsLinux()) return Linux(handle);
            if (OperatingSystem.IsMacOS()) return MacOs(handle);
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException or IOException or UnauthorizedAccessException or ArgumentException)
        {
            return (HandlePathStatus.Failed, null);
        }
        return (HandlePathStatus.Unsupported, null);
    }

    private static (HandlePathStatus, string?) Linux(SafeFileHandle handle)
    {
        var target = new FileInfo("/proc/self/fd/" + (int)handle.DangerousGetHandle()).LinkTarget;
        return target is { Length: > 0 } ? (HandlePathStatus.Found, target) : (HandlePathStatus.Failed, null);
    }

    private static (HandlePathStatus, string?) MacOs(SafeFileHandle handle)
    {
        var fd = (int)handle.DangerousGetHandle();
        var buffer = new byte[MacOsMaxPath];
        // fcntl takes its third argument as a variadic. Apple's arm64 ABI passes variadic arguments on the stack,
        // so the pointer goes in the ninth slot, after the eight that travel in registers.
        var result = RuntimeInformation.ProcessArchitecture == Architecture.Arm64
            ? FcntlArm64(fd, MacOsGetPath, 0, 0, 0, 0, 0, 0, buffer)
            : FcntlX64(fd, MacOsGetPath, buffer);
        if (result == -1) return (HandlePathStatus.Failed, null);
        var length = Array.IndexOf(buffer, (byte)0);
        return length > 0 ? (HandlePathStatus.Found, System.Text.Encoding.UTF8.GetString(buffer, 0, length)) : (HandlePathStatus.Failed, null);
    }

    private static (HandlePathStatus, string?) Windows(SafeFileHandle handle)
    {
        var buffer = new char[512];
        var length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Length, 0);
        if (length > buffer.Length)
        {
            buffer = new char[length];
            length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Length, 0);
        }
        if (length == 0 || length > buffer.Length) return (HandlePathStatus.Failed, null);
        var path = new string(buffer, 0, (int)length);
        // The API returns the extended form. A drive path is \\?\C:\dir and a share is \\?\UNC\server\share\dir.
        if (path.StartsWith(@"\\?\UNC\", StringComparison.Ordinal)) path = @"\\" + path[8..];
        else if (path.StartsWith(@"\\?\", StringComparison.Ordinal)) path = path[4..];
        return (HandlePathStatus.Found, path);
    }

    [DllImport("libc", EntryPoint = "fcntl", SetLastError = true)]
    private static extern int FcntlArm64(int fd, int cmd, nint a2, nint a3, nint a4, nint a5, nint a6, nint a7, byte[] path);

    [DllImport("libc", EntryPoint = "fcntl", SetLastError = true)]
    private static extern int FcntlX64(int fd, int cmd, byte[] path);

    [DllImport("kernel32.dll", EntryPoint = "GetFinalPathNameByHandleW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, [Out] char[] path, uint length, uint flags);
}
