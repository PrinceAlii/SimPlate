using System.Buffers;
using System.Buffers.Text;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace SimPlate.Core.Pairing;

public sealed record PairingOptions
{
    /// <summary>How long an invite can be redeemed. Indicative until measured with real pairing attempts.</summary>
    public TimeSpan InviteLifetime { get; init; } = TimeSpan.FromMinutes(2);

    /// <summary>How long, counted from redeeming, the Windows user has to approve and the device to collect its credential.</summary>
    public TimeSpan ApprovalLifetime { get; init; } = TimeSpan.FromMinutes(5);

    public int MaxPendingRequests { get; init; } = 8;

    /// <summary>
    /// Wrong nonces that name one invite, from any source, before that invite is burned. A request that names no
    /// invite, or one that does not exist, never counts here, so junk from the network cannot burn the invite on screen.
    /// </summary>
    public int MaxFailuresPerInvite { get; init; } = 5;

    /// <summary>
    /// Wrong manual codes, from any source, before manual entry is switched off for the active invite. The QR code still works.
    /// A manual code has about 2^40 values, so a budget in the hundreds keeps a guess at about 2^-32, and the per-source
    /// limit still slows each source to <see cref="PairingFailureLimit"/> guesses per <see cref="PairingFailureWindow"/>.
    /// </summary>
    public int MaxManualCodeFailuresPerInvite { get; init; } = 200;

    /// <summary>Failed pairing steps per source inside <see cref="PairingFailureWindow"/> before that source is refused.</summary>
    public int PairingFailureLimit { get; init; } = 5;

    public TimeSpan PairingFailureWindow { get; init; } = TimeSpan.FromMinutes(1);

    /// <summary>Failed credential checks per source inside <see cref="AuthFailureWindow"/> before that source is refused.</summary>
    public int AuthFailureLimit { get; init; } = 10;

    public TimeSpan AuthFailureWindow { get; init; } = TimeSpan.FromMinutes(1);

    /// <summary>How many recent invites are remembered so a replay of a used invite gets a precise answer.</summary>
    public int RecentInvites { get; init; } = 8;
}

/// <summary>
/// Pairing by invite, Windows approval and a per-device credential (R4). It uses only standard .NET
/// cryptography: <see cref="RandomNumberGenerator"/> for every secret, SHA-256 to store secrets, and
/// <see cref="CryptographicOperations.FixedTimeEquals"/> to compare them.
/// </summary>
/// <remarks>
/// Flow. (1) <see cref="CreateInvite"/> makes one active invite, with a nonce for the QR code and a manual code.
/// A new invite replaces the old one. (2) The device calls <see cref="Redeem"/> with a commitment to a random value of its own
/// (<see cref="CommitmentTo"/>). The invite is now used, a pending request exists, and the ticket carries a salt the bridge made.
/// (3) The device calls <see cref="Reveal"/> with the value it committed to. Only now does the bridge compute the authentication string
/// and list the request. (4) The Windows user calls <see cref="Approve"/>, with the authentication string they confirmed, or <see cref="Deny"/>.
/// (5) The device calls <see cref="CollectCredential"/> with its claim token and receives the credential once. Its hash
/// is stored, never the credential. (6) Each request carries the credential and goes through
/// <see cref="Authenticate"/>. Remote access is off unless the approval turns it on.
/// The endpoint fingerprint in the invite is the bridge's TLS certificate fingerprint for the client to pin.
/// A device that redeems by manual code has no invite document to pin from, so both sides show a six-digit authentication string
/// derived from the fingerprint, the device's value, the bridge's salt and the pairing secret. The device computes it from the
/// certificate it actually met (<see cref="AuthenticationStringForNonce"/>, <see cref="AuthenticationStringForManualCode"/>), the approval
/// list shows the bridge's own (<see cref="PendingApproval.AuthenticationString"/>), and the pilot confirms they match when approving
/// (<see cref="Approve"/>). A certificate in between makes them differ. The same scheme runs after a QR redeem, so there is one flow.
/// The commitment stops an on-path attacker from choosing a salt that makes the two strings agree: it must send its salt before the
/// device reveals the value the string depends on. See <c>PAIRING_AUTHENTICATION_STRING.md</c> in this folder.
/// </remarks>
public sealed class PairingService : IDeviceAuthenticator, IRevocationSource
{
    private const string CodeAlphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    private const int CodeLength = 8;

    private enum InviteStatus { Active, Used, Replaced, Burned }

    private enum RequestStatus { Pending, Approved, Denied, Collected }

    private sealed class Invite(string id, byte[] nonceHash, byte[] codeHash, long startedAt)
    {
        public string Id { get; } = id;

        public byte[] NonceHash { get; } = nonceHash;

        public byte[] CodeHash { get; } = codeHash;

        public long StartedAt { get; } = startedAt;

        public InviteStatus Status { get; set; } = InviteStatus.Active;

        public int Failures { get; set; }

        public int ManualFailures { get; set; }

        public bool ManualLocked { get; set; }
    }

    private sealed class Request(
        string id, byte[] claimHash, string name, DevicePlatform platform, string publicKey, string kind, byte[] key, byte[] commitment, string salt,
        DateTimeOffset requestedAt, long startedAt)
    {
        public string Id { get; } = id;

        /// <summary>Which secret keyed the derivation, <c>nonce</c> or <c>code</c>.</summary>
        public string Kind { get; } = kind;

        /// <summary>
        /// The pairing secret, kept only until the device reveals its value, because the string cannot be computed without that value.
        /// Zeroed then, and when the request expires.
        /// </summary>
        public byte[]? Key { get; set; } = key;

        /// <summary>SHA-256 of what the device committed to.</summary>
        public byte[] Commitment { get; } = commitment;

        public string Salt { get; } = salt;

        /// <summary>What the bridge computed once the device revealed its value. Null before that. Only this short string is kept, never the secret it came from.</summary>
        public string? AuthenticationString { get; set; }

        public bool Revealed => AuthenticationString is not null;

        public byte[] ClaimHash { get; } = claimHash;

        public string Name { get; } = name;

        public DevicePlatform Platform { get; } = platform;

        public string PublicKey { get; } = publicKey;

        public DateTimeOffset RequestedAt { get; } = requestedAt;

        public long StartedAt { get; } = startedAt;

        public RequestStatus Status { get; set; } = RequestStatus.Pending;

        public bool RemoteAccess { get; set; }

        public DateTimeOffset ApprovedAt { get; set; }

        public void WipeKey()
        {
            if (Key is { } key) CryptographicOperations.ZeroMemory(key);
        }
    }

    private readonly string _fingerprint;
    private readonly IPairingStore _store;
    private readonly TimeProvider _clock;
    private readonly PairingOptions _options;
    private readonly FailureLimiter _pairingFailures;
    private readonly FailureLimiter _authFailures;
    private readonly object _gate = new();
    private readonly List<Invite> _invites = [];
    private readonly List<Request> _requests = [];
    private List<DeviceRecord> _devices;
    private bool _unsaved;

    /// <summary>Raised after a device is revoked, outside the service's lock. The session layer closes that device's connections here.</summary>
    public event Action<string>? DeviceRevoked;

    /// <param name="bridgeFingerprint">SHA-256 of the bridge certificate, as 64 lowercase hex characters.</param>
    public PairingService(string bridgeFingerprint, IPairingStore store, TimeProvider clock, PairingOptions? options = null)
    {
        if (bridgeFingerprint.Length != 64 || !bridgeFingerprint.All(c => c is (>= '0' and <= '9') or (>= 'a' and <= 'f')))
            throw new ArgumentException("the fingerprint must be 64 lowercase hex characters", nameof(bridgeFingerprint));
        _fingerprint = bridgeFingerprint;
        _store = store;
        _clock = clock;
        _options = options ?? new PairingOptions();
        _pairingFailures = new FailureLimiter(clock, _options.PairingFailureLimit, _options.PairingFailureWindow);
        _authFailures = new FailureLimiter(clock, _options.AuthFailureLimit, _options.AuthFailureWindow);
        _devices = [.. store.Load()];
    }

    public string BridgeFingerprint => _fingerprint;

    /// <summary>
    /// What a device sends in <see cref="RedeemRequest.DeviceCommitment"/>: SHA-256 over a fixed label and <paramref name="deviceValue"/>,
    /// as 43 base64url characters. The value is 22 to 64 base64url characters, at least 128 bits of randomness the device keeps secret until
    /// it has the ticket. See <c>PAIRING_AUTHENTICATION_STRING.md</c>.
    /// </summary>
    public static string CommitmentTo(string deviceValue) => Base64Url.EncodeToString(CommitmentHash(deviceValue));

    /// <summary>
    /// The authentication string a device shows after redeeming by QR code. <paramref name="observedFingerprint"/> is the SHA-256
    /// of the certificate the device actually met on its connection, not the one in the invite, so an interposed certificate
    /// gives a different string. <paramref name="nonce"/> is the invite nonce, <paramref name="deviceValue"/> is the value the device
    /// committed to in its redeem request and <paramref name="salt"/> is <see cref="PairingTicket.AuthenticationSalt"/>. Six digits.
    /// See <c>PAIRING_AUTHENTICATION_STRING.md</c>.
    /// </summary>
    public static string AuthenticationStringForNonce(string observedFingerprint, string nonce, string deviceValue, string salt) =>
        Derive(observedFingerprint, "nonce", Encoding.UTF8.GetBytes(nonce), deviceValue, salt);

    /// <summary>The same for a device that redeemed by manual code. The code may be typed in any case, with or without the hyphen or spaces.</summary>
    public static string AuthenticationStringForManualCode(string observedFingerprint, string manualCode, string deviceValue, string salt) =>
        Derive(observedFingerprint, "code", Encoding.UTF8.GetBytes(NormalizeCode(manualCode)), deviceValue, salt);

    /// <summary>True when a revocation is in effect in memory but the store could not write it. The next successful write saves it.</summary>
    public bool HasUnsavedChanges
    {
        get
        {
            lock (_gate) return _unsaved;
        }
    }

    /// <summary>SHA-256 fingerprint of a DER certificate, in the form the invite carries.</summary>
    public static string FingerprintOf(ReadOnlySpan<byte> certificateDer) => Convert.ToHexStringLower(SHA256.HashData(certificateDer));

    public IReadOnlyList<DeviceRecord> Devices
    {
        get
        {
            lock (_gate) return [.. _devices];
        }
    }

    public IReadOnlyList<PendingApproval> PendingApprovals()
    {
        lock (_gate)
        {
            Expire();
            return [.. _requests.Where(r => r.Status == RequestStatus.Pending && r.Revealed).Select(r => new PendingApproval(r.Id, r.Name, r.Platform, r.RequestedAt, r.AuthenticationString!))];
        }
    }

    // Windows side

    /// <summary>Creates the one active invite. Any earlier invite stops working.</summary>
    public PairingInvite CreateInvite(string? lanEndpoint = null)
    {
        var nonce = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(24));
        var code = NewManualCode();
        var invite = new Invite(NewId(12), Hash(nonce), Hash(code), _clock.GetTimestamp());
        lock (_gate)
        {
            foreach (var old in _invites.Where(i => i.Status == InviteStatus.Active)) old.Status = InviteStatus.Replaced;
            _invites.Add(invite);
            while (_invites.Count > _options.RecentInvites) _invites.RemoveAt(0);
        }
        return new PairingInvite(invite.Id, nonce, FormatCode(code), _clock.GetUtcNow() + _options.InviteLifetime, _fingerprint, lanEndpoint);
    }

    /// <summary>
    /// Approves a pending request. Remote access is off unless <paramref name="remoteAccess"/> is true. Returns null on success.
    /// <paramref name="authenticationString"/> is the string the pilot confirmed against the one on the device. The approval list
    /// shows it as <see cref="PendingApproval.AuthenticationString"/>. Spaces and hyphens in it are ignored. A string that is not
    /// the one for this request refuses the approval, so a request is never approved without the user's screen naming it.
    /// A request whose device has not revealed its value has no string yet, so no approval is possible until it has.
    /// </summary>
    public BridgeError? Approve(string requestId, string authenticationString, bool remoteAccess = false)
    {
        lock (_gate)
        {
            Expire();
            var request = _requests.Find(r => r.Id == requestId);
            if (request is null) return BridgeError.InviteExpired;
            if (request.Status != RequestStatus.Pending) return BridgeError.InviteUsed;
            if (request.AuthenticationString is not { } expected) return BridgeError.NotApproved;
            var confirmed = Encoding.UTF8.GetBytes(NormalizeCode(authenticationString ?? ""));
            if (!CryptographicOperations.FixedTimeEquals(confirmed, Encoding.UTF8.GetBytes(expected)))
                return BridgeError.NotApproved;
            request.Status = RequestStatus.Approved;
            request.RemoteAccess = remoteAccess;
            request.ApprovedAt = _clock.GetUtcNow();
            return null;
        }
    }

    public BridgeError? Deny(string requestId)
    {
        lock (_gate)
        {
            Expire();
            var request = _requests.Find(r => r.Id == requestId);
            if (request is null) return BridgeError.InviteExpired;
            if (request.Status != RequestStatus.Pending) return BridgeError.InviteUsed;
            request.Status = RequestStatus.Denied;
            return null;
        }
    }

    /// <summary>
    /// Revokes a device. Its credential stops working at once and <see cref="DeviceRevoked"/> is raised. Returns false for an unknown device.
    /// The revocation is applied in memory before it is written, so a store that cannot write never leaves a revoked
    /// device authorized. In that case the method throws <see cref="PairingStoreException"/> after the device is revoked
    /// and announced, <see cref="HasUnsavedChanges"/> is true, and a later call or a successful write of any kind saves it.
    /// </summary>
    public bool Revoke(string deviceId)
    {
        Exception? saveFailure = null;
        var announce = false;
        lock (_gate)
        {
            var index = _devices.FindIndex(d => d.DeviceId == deviceId);
            if (index < 0) return false;
            if (_devices[index].IsRevoked)
            {
                if (_unsaved) saveFailure = TryPersist();
            }
            else
            {
                _devices = new List<DeviceRecord>(_devices) { [index] = _devices[index] with { RevokedAt = _clock.GetUtcNow() } };
                saveFailure = TryPersist();
                announce = true;
            }
        }
        if (announce) RaiseDeviceRevoked(deviceId);
        if (saveFailure is not null) throw new PairingStoreException("the device was revoked but the change could not be saved", saveFailure);
        return true;
    }

    /// <summary>Turns remote access on or off for a device. The credential and LAN pairing are untouched. Returns false for an unknown or revoked device.</summary>
    public bool SetRemoteAccess(string deviceId, bool enabled)
    {
        lock (_gate)
        {
            var index = _devices.FindIndex(d => d.DeviceId == deviceId);
            if (index < 0 || _devices[index].IsRevoked) return false;
            var updated = new List<DeviceRecord>(_devices) { [index] = _devices[index] with { RemoteAccess = enabled } };
            _store.Save(updated);
            _devices = updated;
            _unsaved = false;
            return true;
        }
    }

    // Device side

    public BridgeResult<PairingTicket> Redeem(RedeemRequest request, string sourceKey)
    {
        ArgumentNullException.ThrowIfNull(request);
        sourceKey = Source(sourceKey);
        lock (_gate)
        {
            Expire();
            if (_pairingFailures.IsBlocked(sourceKey)) return BridgeResult<PairingTicket>.Fail(BridgeError.RateLimited);
            var name = request.DeviceName?.Trim() ?? "";
            if (!IsAcceptableDeviceName(name)
                || !Enum.IsDefined(request.Platform)
                || request.PublicKey is not { Length: >= 16 and <= 1024 }
                || !TryDecodeCommitment(request.DeviceCommitment, out var commitment))
                return Fail(BridgeError.Internal);

            Invite? invite;
            bool secretOk;
            var manual = false;
            if (request.InviteId is not null && request.Nonce is not null)
            {
                invite = _invites.Find(i => i.Id == request.InviteId);
                var provided = Hash(request.Nonce);
                secretOk = invite is not null && CryptographicOperations.FixedTimeEquals(invite.NonceHash, provided);
            }
            else if (request.ManualCode is not null)
            {
                manual = true;
                var provided = Hash(NormalizeCode(request.ManualCode));
                invite = null;
                foreach (var candidate in _invites)
                    if (CryptographicOperations.FixedTimeEquals(candidate.CodeHash, provided)) invite ??= candidate;
                secretOk = invite is { ManualLocked: false };
            }
            else
            {
                return Fail(BridgeError.InviteExpired);
            }

            if (!secretOk)
            {
                // A wrong secret counts against the source. It counts against an invite only when it can be tied to one:
                // a nonce against the invite id it named, or a wrong manual code against the manual budget of the active invite.
                // A request that names no invite, or an unknown one, must not be able to burn the invite on screen.
                if (!manual)
                {
                    if (invite is { Status: InviteStatus.Active } && ++invite.Failures >= _options.MaxFailuresPerInvite)
                        invite.Status = InviteStatus.Burned;
                }
                else if (invite is null)
                {
                    var active = _invites.Find(i => i.Status == InviteStatus.Active);
                    if (active is not null && ++active.ManualFailures >= _options.MaxManualCodeFailuresPerInvite)
                        active.ManualLocked = true;
                }
                return Fail(BridgeError.InviteExpired);
            }

            switch (invite!.Status)
            {
                case InviteStatus.Used:
                    return Fail(BridgeError.InviteUsed);
                case InviteStatus.Replaced or InviteStatus.Burned:
                    return Fail(BridgeError.InviteExpired);
            }
            if (_clock.GetElapsedTime(invite.StartedAt) >= _options.InviteLifetime) return Fail(BridgeError.InviteExpired);
            if (_requests.Count(r => r.Status is RequestStatus.Pending or RequestStatus.Approved) >= _options.MaxPendingRequests)
                return BridgeResult<PairingTicket>.Fail(BridgeError.RateLimited);

            invite.Status = InviteStatus.Used;
            var claim = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
            // The bridge's string depends on the value the device committed to, which the device reveals only after it holds this salt.
            // An attacker who relays this request must therefore send its own salt before it can know the value the string depends on.
            var salt = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(16));
            var secret = manual ? NormalizeCode(request.ManualCode!) : request.Nonce!;
            var pending = new Request(
                NewId(12), Hash(claim), name, request.Platform, request.PublicKey, manual ? "code" : "nonce", Encoding.UTF8.GetBytes(secret),
                commitment, salt, _clock.GetUtcNow(), _clock.GetTimestamp());
            _requests.Add(pending);
            return BridgeResult<PairingTicket>.Ok(new PairingTicket(pending.Id, claim, pending.RequestedAt + _options.ApprovalLifetime, salt));
        }

        BridgeResult<PairingTicket> Fail(BridgeError error)
        {
            _pairingFailures.Record(sourceKey);
            return BridgeResult<PairingTicket>.Fail(error);
        }
    }

    /// <summary>
    /// The device reveals the value it committed to in <see cref="Redeem"/>. The bridge checks it against the commitment, computes the
    /// authentication string, wipes the pairing secret, and lists the request for approval. Returns null on success, and again when the same
    /// value is repeated. A value that does not match the commitment, a wrong claim token and an unknown request are all
    /// <see cref="BridgeError.NotApproved"/> and count against <paramref name="sourceKey"/>.
    /// </summary>
    public BridgeError? Reveal(string requestId, string claimToken, string deviceValue, string sourceKey)
    {
        sourceKey = Source(sourceKey);
        lock (_gate)
        {
            Expire();
            if (_pairingFailures.IsBlocked(sourceKey)) return BridgeError.RateLimited;

            var request = _requests.Find(r => r.Id == requestId);
            if (request is null || !CryptographicOperations.FixedTimeEquals(request.ClaimHash, Hash(claimToken ?? "")))
            {
                _pairingFailures.Record(sourceKey);
                return BridgeError.NotApproved;
            }
            if (request.Status == RequestStatus.Collected)
            {
                _pairingFailures.Record(sourceKey);
                return BridgeError.InviteUsed;
            }
            if (request.Status == RequestStatus.Denied) return BridgeError.NotApproved;

            if (!IsDeviceValue(deviceValue) || !CryptographicOperations.FixedTimeEquals(request.Commitment, CommitmentHash(deviceValue)))
            {
                _pairingFailures.Record(sourceKey);
                return BridgeError.NotApproved;
            }
            if (request.Revealed) return null;

            request.AuthenticationString = Derive(_fingerprint, request.Kind, request.Key!, deviceValue, request.Salt);
            request.WipeKey();
            request.Key = null;
            return null;
        }
    }

    /// <summary>
    /// Returns the credential once, after approval. Before approval the error is <see cref="BridgeError.AwaitingApproval"/>
    /// and the device asks again. A device that has not yet revealed its value (<see cref="Reveal"/>) gets
    /// <see cref="BridgeError.BadRequest"/> instead, because the pilot cannot approve it yet. The credential is created here, so it is
    /// never held in memory while it waits.
    /// </summary>
    public BridgeResult<IssuedCredential> CollectCredential(string requestId, string claimToken, string sourceKey)
    {
        sourceKey = Source(sourceKey);
        lock (_gate)
        {
            Expire();
            if (_pairingFailures.IsBlocked(sourceKey)) return BridgeResult<IssuedCredential>.Fail(BridgeError.RateLimited);

            var request = _requests.Find(r => r.Id == requestId);
            var provided = Hash(claimToken ?? "");
            if (request is null || !CryptographicOperations.FixedTimeEquals(request.ClaimHash, provided))
            {
                _pairingFailures.Record(sourceKey);
                return BridgeResult<IssuedCredential>.Fail(BridgeError.NotApproved);
            }

            switch (request.Status)
            {
                case RequestStatus.Pending:
                    return BridgeResult<IssuedCredential>.Fail(request.Revealed ? BridgeError.AwaitingApproval : BridgeError.BadRequest);
                case RequestStatus.Denied:
                    return BridgeResult<IssuedCredential>.Fail(BridgeError.NotApproved);
                case RequestStatus.Collected:
                    _pairingFailures.Record(sourceKey);
                    return BridgeResult<IssuedCredential>.Fail(BridgeError.InviteUsed);
            }

            var deviceId = NewId(16);
            var secret = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
            var device = new DeviceRecord(
                deviceId, request.Name, request.Platform, request.ApprovedAt, request.RemoteAccess, null, request.PublicKey, Hash(secret));
            var updated = new List<DeviceRecord>(_devices) { device };
            _store.Save(updated);
            _devices = updated;
            _unsaved = false;
            request.Status = RequestStatus.Collected;
            return BridgeResult<IssuedCredential>.Ok(new IssuedCredential(deviceId, deviceId + "." + secret, device));
        }
    }

    public AuthResult Authenticate(string? credential, string sourceKey)
    {
        sourceKey = Source(sourceKey);
        lock (_gate)
        {
            if (_authFailures.IsBlocked(sourceKey)) return new AuthResult(null, BridgeError.RateLimited);

            var dot = credential?.IndexOf('.') ?? -1;
            var deviceId = dot > 0 ? credential![..dot] : "";
            var secret = dot > 0 ? credential![(dot + 1)..] : credential ?? "";
            var device = _devices.Find(d => d.DeviceId == deviceId);
            // Hash and compare even when the device is unknown, so the work does not depend on whether it exists.
            var matches = CryptographicOperations.FixedTimeEquals(device?.CredentialHash ?? new byte[32], Hash(secret)) && device is not null;
            if (!matches)
            {
                _authFailures.Record(sourceKey);
                return new AuthResult(null, BridgeError.NotApproved);
            }
            return device!.IsRevoked ? new AuthResult(null, BridgeError.DeviceRevoked) : new AuthResult(device, null);
        }
    }

    // Internals

    /// <summary>Drops requests past their lifetime. Caller holds the lock.</summary>
    private void Expire()
    {
        foreach (var expired in _requests.Where(r => _clock.GetElapsedTime(r.StartedAt) >= _options.ApprovalLifetime)) expired.WipeKey();
        _requests.RemoveAll(r => _clock.GetElapsedTime(r.StartedAt) >= _options.ApprovalLifetime);
    }

    /// <summary>Runs every <see cref="DeviceRevoked"/> handler. One that throws does not skip the ones after it.</summary>
    private void RaiseDeviceRevoked(string deviceId)
    {
        if (DeviceRevoked is not { } handlers) return;
        foreach (var handler in handlers.GetInvocationList().Cast<Action<string>>())
        {
            try
            {
                handler(deviceId);
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                // A session that failed to close must not stop the others from closing.
            }
        }
    }

    /// <summary>Writes the current devices. Returns the failure, or null. Caller holds the lock.</summary>
    private Exception? TryPersist()
    {
        try
        {
            _store.Save(_devices);
            _unsaved = false;
            return null;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            _unsaved = true;
            return e;
        }
    }

    /// <summary>
    /// A name a pilot can read in the approval list: well-formed UTF-16, 1 to 80 characters, with at least one visible
    /// character, and none that reorder or hide text (controls, line and paragraph separators, and format characters such
    /// as bidirectional overrides and zero-width spaces). Zero-width joiners stay because some scripts need them.
    /// </summary>
    private static bool IsAcceptableDeviceName(string name)
    {
        if (name.Length is 0 or > 80) return false;
        var visible = false;
        var rest = name.AsSpan();
        while (!rest.IsEmpty)
        {
            if (Rune.DecodeFromUtf16(rest, out var rune, out var consumed) != OperationStatus.Done) return false; // a lone surrogate
            rest = rest[consumed..];
            switch (Rune.GetUnicodeCategory(rune))
            {
                case UnicodeCategory.Control or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator:
                    return false;
                case UnicodeCategory.Format:
                    if (rune.Value is not (0x200C or 0x200D)) return false;
                    break;
                case UnicodeCategory.SpaceSeparator or UnicodeCategory.NonSpacingMark
                    or UnicodeCategory.SpacingCombiningMark or UnicodeCategory.EnclosingMark:
                    break;
                default:
                    visible = true;
                    break;
            }
        }
        return visible;
    }

    /// <summary>
    /// HMAC-SHA256 keyed with the pairing secret over a labelled message of the fingerprint the device saw, the device's value and the
    /// bridge's salt. The first four bytes, read as a big-endian number, modulo 10^6, as six digits. Every field has a fixed alphabet that
    /// excludes the NUL separator, so no two different inputs give the same message.
    /// </summary>
    private static string Derive(string observedFingerprint, string kind, byte[] secret, string deviceValue, string salt)
    {
        var fingerprint = (observedFingerprint ?? throw new ArgumentNullException(nameof(observedFingerprint))).ToLowerInvariant();
        if (fingerprint.Length != 64 || !fingerprint.All(c => c is (>= '0' and <= '9') or (>= 'a' and <= 'f')))
            throw new ArgumentException("the fingerprint must be 64 hex characters", nameof(observedFingerprint));
        if (!IsDeviceValue(deviceValue)) throw new ArgumentException("the device value must be 22 to 64 base64url characters", nameof(deviceValue));
        if (!IsSalt(salt)) throw new ArgumentException("the salt must be 22 base64url characters", nameof(salt));
        var message = Encoding.UTF8.GetBytes(string.Join('\0', "SimPlate pairing SAS v2", kind, fingerprint, deviceValue, salt));
        var mac = HMACSHA256.HashData(secret, message);
        return (System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(mac) % 1_000_000).ToString("D6", CultureInfo.InvariantCulture);
    }

    private static byte[] CommitmentHash(string deviceValue)
    {
        if (!IsDeviceValue(deviceValue)) throw new ArgumentException("the device value must be 22 to 64 base64url characters", nameof(deviceValue));
        return SHA256.HashData(Encoding.UTF8.GetBytes("SimPlate pairing commitment v1\0" + deviceValue));
    }

    private static bool IsBase64Url(string? text, int minLength, int maxLength) =>
        text is not null && text.Length >= minLength && text.Length <= maxLength
        && text.All(c => c is (>= 'A' and <= 'Z') or (>= 'a' and <= 'z') or (>= '0' and <= '9') or '-' or '_');

    private static bool IsDeviceValue(string? text) => IsBase64Url(text, 22, 64);

    private static bool IsSalt(string? text) => IsBase64Url(text, 22, 22);

    /// <summary>A SHA-256 as 43 base64url characters whose last character leaves no stray bits, so one commitment has one spelling.</summary>
    private static bool TryDecodeCommitment(string? text, out byte[] hash)
    {
        hash = [];
        if (!IsBase64Url(text, 43, 43)) return false;
        try
        {
            hash = Base64Url.DecodeFromChars(text);
        }
        catch (FormatException)
        {
            return false;
        }
        return hash.Length == 32 && Base64Url.EncodeToString(hash) == text;
    }

    private static string Source(string? key) => string.IsNullOrEmpty(key) ? "unknown" : key;

    private static byte[] Hash(string value) => SHA256.HashData(Encoding.UTF8.GetBytes(value));

    private static string NewId(int bytes) => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(bytes));

    private static string NewManualCode()
    {
        var chars = new char[CodeLength];
        for (var i = 0; i < chars.Length; i++) chars[i] = CodeAlphabet[RandomNumberGenerator.GetInt32(CodeAlphabet.Length)];
        return new string(chars);
    }

    /// <summary>The code as shown to the pilot, in two groups of four.</summary>
    private static string FormatCode(string code) => code[..4] + "-" + code[4..];

    /// <summary>Uppercases and drops spaces and hyphens, so "abcd efgh" and "ABCD-EFGH" are the same code.</summary>
    private static string NormalizeCode(string code) =>
        new(code.Where(c => c is not ('-' or ' ')).Select(char.ToUpperInvariant).ToArray());
}
