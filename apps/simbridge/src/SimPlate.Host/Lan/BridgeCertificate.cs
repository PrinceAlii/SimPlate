using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace SimPlate.Host.Lan;

public sealed class CertificateStoreException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>The bridge's TLS certificate and the fingerprint the invite carries.</summary>
public sealed class BridgeCertificate(X509Certificate2 certificate, bool created) : IDisposable
{
    public X509Certificate2 Certificate { get; } = certificate;

    /// <summary>SHA-256 of the DER certificate as 64 lowercase hex characters. Native clients pin this.</summary>
    public string Fingerprint { get; } = Convert.ToHexStringLower(SHA256.HashData(certificate.RawData));

    /// <summary>True when this run made the certificate, so devices paired earlier have nothing to pin yet.</summary>
    public bool Created { get; } = created;

    public DateTimeOffset NotAfter => Certificate.NotAfter.ToUniversalTime();

    public void Dispose() => Certificate.Dispose();
}

/// <summary>
/// Makes and keeps the bridge's self-signed certificate (DR-0002 is open, so this is the certificate native clients pin).
/// The certificate is never added to a trust store. It is a PKCS#12 file in the app data folder, created readable by the
/// owner only on Unix, and an existing file that others can read is made private when it is loaded. On Windows the file inherits the ACL
/// of its folder, so keep the folder under the user's profile; protecting the key with DPAPI is not done. There is no rotation: a
/// certificate that leaked stays in use until the file is deleted and every device pairs again.
/// </summary>
/// <remarks>
/// The fingerprint is part of every paired device's trust, so an existing file is never replaced: a file that cannot be read
/// is an error, and so is a certificate with no private key. Expiry is not enforced here because pinned clients compare
/// the fingerprint only. The subject alternative names are <c>localhost</c>, the loopback addresses and this machine's name.
/// They are fixed when the certificate is made, so an address that is not listed fails a browser's name check (a browser
/// also refuses this issuer, see <c>LAN_SERVER.md</c>).
/// </remarks>
public static class BridgeCertificateStore
{
    public static readonly TimeSpan DefaultLifetime = TimeSpan.FromDays(3650);

    public static BridgeCertificate LoadOrCreate(string path, TimeProvider clock, TimeSpan? lifetime = null)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        if (File.Exists(path)) return new BridgeCertificate(Load(path), created: false);

        var pfx = Create(clock, lifetime ?? DefaultLifetime);
        try
        {
            Write(path, pfx);
        }
        catch (IOException) when (File.Exists(path))
        {
            // Another process wrote it first. Use theirs so both agree on one fingerprint.
            return new BridgeCertificate(Load(path), created: false);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new CertificateStoreException("the certificate file cannot be written", e);
        }
        return new BridgeCertificate(Load(path), created: true);
    }

    private static X509Certificate2 Load(string path)
    {
        try
        {
            RequirePrivate(path);
            var certificate = X509CertificateLoader.LoadPkcs12(File.ReadAllBytes(path), null);
            if (!certificate.HasPrivateKey)
            {
                certificate.Dispose();
                throw new CertificateStoreException("the certificate file has no private key");
            }
            return certificate;
        }
        catch (Exception e) when (e is CryptographicException or IOException or UnauthorizedAccessException)
        {
            throw new CertificateStoreException("the certificate file cannot be read", e);
        }
    }

    /// <summary>
    /// The key in this file has no password, so the file mode is its only protection on Unix. A file that group or others can read is made
    /// readable by the owner only, and it is refused when that cannot be done. Whoever could read it before can still have copied it.
    /// </summary>
    private static void RequirePrivate(string path)
    {
        if (OperatingSystem.IsWindows()) return;
        var mode = File.GetUnixFileMode(path);
        if ((mode & (UnixFileMode.GroupRead | UnixFileMode.GroupWrite | UnixFileMode.GroupExecute
            | UnixFileMode.OtherRead | UnixFileMode.OtherWrite | UnixFileMode.OtherExecute)) == 0) return;
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }

    private static byte[] Create(TimeProvider clock, TimeSpan lifetime)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var request = new CertificateRequest("CN=SimPlate SimBridge", key, HashAlgorithmName.SHA256);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, critical: true));
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, critical: true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension([new Oid("1.3.6.1.5.5.7.3.1")], critical: false));
        request.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(request.PublicKey, critical: false));

        var names = new SubjectAlternativeNameBuilder();
        names.AddDnsName("localhost");
        var machine = Environment.MachineName.Trim().ToLowerInvariant();
        if (machine.Length > 0 && machine != "localhost" && Uri.CheckHostName(machine) == UriHostNameType.Dns) names.AddDnsName(machine);
        names.AddIpAddress(IPAddress.Loopback);
        names.AddIpAddress(IPAddress.IPv6Loopback);
        request.CertificateExtensions.Add(names.Build());

        var now = clock.GetUtcNow();
        using var certificate = request.CreateSelfSigned(now.AddDays(-1), now + lifetime);
        return certificate.Export(X509ContentType.Pfx);
    }

    private static void Write(string path, byte[] pfx)
    {
        var fullPath = Path.GetFullPath(path);
        var directory = Path.GetDirectoryName(fullPath)!;
        if (!Directory.Exists(directory))
        {
            if (OperatingSystem.IsWindows()) Directory.CreateDirectory(directory);
            else Directory.CreateDirectory(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
        var temp = Path.Combine(directory, Path.GetFileName(fullPath) + "." + Guid.NewGuid().ToString("N")[..8] + ".tmp");
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using (var stream = new FileStream(temp, options))
            {
                stream.Write(pfx);
                stream.Flush(flushToDisk: true);
            }
            File.Move(temp, fullPath, overwrite: false);
        }
        finally
        {
            try
            {
                File.Delete(temp);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                // A leftover temporary file holds the same key as the real one and has the same permissions. It is not loaded.
            }
        }
    }
}
