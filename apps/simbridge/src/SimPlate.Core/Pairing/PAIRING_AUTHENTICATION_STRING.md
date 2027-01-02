# Pairing authentication string

Developer note for the pairing service (`PairingService`). It covers the six-digit string that binds a pairing to the bridge's certificate, and the commit-reveal exchange that makes the string trustworthy. No pilot-facing text is defined here. Labels and layout for showing the string belong to the Windows approval list and the client pairing screens, and follow `docs/UI_AND_COPY_RULES.md`.

This is version 2 of the scheme. Version 1 (a salt from the bridge and no device value) is withdrawn, see [Why version 1 failed](#why-version-1-failed). No client implements either version yet, so the wire format changed without a compatibility path.

## Problem

A device that scans the QR code gets the bridge's certificate fingerprint in the invite and pins it. A device that types the manual code gets no fingerprint. Someone on the same network who terminates the device's TLS connection with their own certificate can relay the request, wait for the pilot to approve a plausible device name, and keep the credential.

## Mechanism

Both sides compute the same six digits from the same inputs, and show them. The pilot confirms that they match when approving. The device's own random value enters the string, and the device commits to it before it sees the bridge's salt.

```
commitment = base64url( SHA-256( "SimPlate pairing commitment v1" 0x00 deviceValue ) )      (UTF-8, 0x00 is a NUL byte, no padding)

message    = "SimPlate pairing SAS v2" 0x00 kind 0x00 fingerprint 0x00 deviceValue 0x00 salt
mac        = HMAC-SHA256(key = UTF-8(secret), message)
value      = big-endian uint32 of mac[0..4] mod 1,000,000
string     = value as six digits, zero padded
```

| Input | QR redeem | Manual redeem |
| --- | --- | --- |
| `kind` | `nonce` | `code` |
| `secret` | the invite `nonce`, as sent | the manual code, upper case, without hyphens or spaces |
| `fingerprint` | lower-case hex SHA-256 of the certificate | the same |
| `deviceValue` | 16 random bytes from the device's secure generator, base64url without padding (22 characters). Up to 64 characters is accepted | the same |
| `salt` | `PairingTicket.AuthenticationSalt`, 22 base64url characters | the same |

The bridge uses its own certificate fingerprint. The device uses the fingerprint of the certificate it met on the connection it sent the redeem request over. If something in between presented another certificate, the two fingerprints differ and so do the strings.

Every field uses an alphabet that cannot contain the NUL separator (hex, base64url or fixed words), and `deviceValue` and `salt` are checked for their format before they are used, so two different inputs never produce the same message.

Only standard primitives are used: SHA-256 and HMAC-SHA256 from the platform library, and the SHA-256 certificate fingerprint the invite already carries.

## Flow

1. The device makes `deviceValue`, keeps it, and sends `deviceCommitment` in the redeem request (`POST /v1/pair/redeem`). Both the QR and the manual-code redeem carry one. A redeem without a well-formed commitment is refused and does not spend the invite.
2. The bridge spends the invite, makes a random 16-byte salt, and keeps the commitment, the salt and the pairing secret with a pending request. It returns the ticket with the salt. It computes no string yet.
3. The device reveals `deviceValue` in its first collect request (`POST /v1/pair/collect`, member `deviceValue`), after it holds the ticket. The bridge checks it against the commitment in constant time, computes the string from its own fingerprint, wipes the pairing secret from the request, and lists the request for approval. A value that does not match is refused with `device_not_approved` (remedy `pair_again`) and counts as a failure against the source. Repeating the same value is accepted.
4. The device computes the string from the fingerprint it observed, its secret, `deviceValue` and the salt, and shows it. `PairingService.AuthenticationStringForNonce` and `AuthenticationStringForManualCode` do this in .NET. Other clients implement the derivation above and check themselves against the vectors below. The device keeps polling collect. Until the pilot approves, the answer is `device_not_approved` with remedy `retry`.
5. The approval list shows `PendingApproval.AuthenticationString` beside the device name. A request that has not been revealed is not listed. The pilot compares the two screens.
6. The pilot approves. The caller passes the string that was shown to `Approve(requestId, authenticationString, remoteAccess)`. Spaces and hyphens are ignored. A string that is not the one for that request refuses the approval with `device_not_approved` and leaves the request pending. A request that has not been revealed has no string, so it cannot be approved at all.
7. The device collects the credential with the same request.

A collect that arrives before the reveal is answered `internal` with remedy `none` (400), not `device_not_approved`, so a client that forgot the reveal does not wait for an approval that cannot happen.

The bridge never sends its string to the device. A device that displayed a string supplied by the endpoint would show whatever an interposed endpoint relayed.

## Why the commitment is needed

The interposed certificate is fixed before the device sends the secret, because the handshake comes first. An attacker who terminates the device's TLS reads the manual code from the redeem request and relays it to the real bridge, which gives the attacker the bridge's salt and claim token.

In version 1 the string depended only on values the attacker then knew: the code, the bridge's fingerprint and the salt. It could compute the string the bridge would show, then try substitute salts with its own certificate until the device's string came out the same. Six digits are about 20 bits, so that takes about a million HMACs, which is well under a second. The attacker returned the substitute salt to the device, both screens agreed, the pilot approved, and the attacker collected the credential with the real claim token. Making the salt after the invite is spent stops the attacker from retrying certificates, but not from replacing the salt, because the device cannot tell who made it.

With the commitment, the device's value `deviceValue` is part of the string, and the device sends only its hash before it has the salt. The attacker has to give the device a salt before it learns `deviceValue`, because the device reveals it only after it holds the ticket. It can pick any salt, but it cannot know which salt makes the string agree, so it succeeds with a chance of one in a million. The invite is spent by the first redeem, so it gets one attempt.

The attacker could send the bridge a commitment of its own, so that it knows the value the bridge uses. That gives it the bridge's string, but not the device's, because the device's string uses the device's value, which the attacker has not seen. The two strings agree only by chance.

## Client requirements

- Make `deviceValue` with a cryptographically secure generator, at least 16 bytes, and use each value once.
- Send the commitment in every redeem, and send `deviceValue` only after the ticket has arrived.
- Take the fingerprint from the certificate of the connection that carried the redeem request. Do not take it from the invite or from a later connection.
- Pin that fingerprint for collecting the credential (`CollectCredential`) and for every later connection.
- Show the string from the moment the reveal has been sent until the credential arrives, or the approval is denied or expires.

## Limits

- The service checks that an approval names the string belonging to that request. It cannot check that a person compared the screens. The approval list must show the string next to the device name, and the pilot must be able to deny.
- One attempt in a million per invite is the chance that an interposed certificate goes unnoticed when the pilot compares correctly.
- The string is six digits, so it does not stop an attacker who is able to make the pilot approve without comparing.
- A nearby attacker can still deny pairing, as before.
- The bridge keeps the pairing secret in memory until the reveal or until the request expires (5 minutes). It is zeroed after that.
- A device that redeems and never reveals holds one of the pending-request slots until its request expires.

## Why version 1 failed

The review that found this, in `apps/simbridge`, ran the attack end to end against version 1. It forged a matching salt after 96,482 tries in 126 ms, `Approve` succeeded, and `CollectCredential` returned a working credential. `PairingAuthenticationStringTests` keeps a version of that attack: it grinds a salt for a guessed device value, then reveals the real one and checks that the strings differ.

## Test vectors

`fingerprint` is 64 `a` characters unless stated. `deviceValue` is `ZGV2aWNlLXZhbHVlLTAwMA` (the ASCII bytes `device-value-000`) and `salt` is `c2FsdHNhbHRzYWx0c2FsdA` (`saltsaltsaltsalt`) unless stated. The values were computed with Python's `hashlib` and `hmac` modules, independently of the .NET code.

Commitments:

| `deviceValue` | `commitment` |
| --- | --- |
| `ZGV2aWNlLXZhbHVlLTAwMA` | `uZSxUGkEXbVWoxl84zZ7LPnvy3NWoAS0B8qWcmmbFis` |
| `b3RoZXItZGV2aWNlLXZhbA` (`other-device-val`) | `DtxhTHrQZjazzULTVUO4TUVcFPz-B58XIhW40ZSX38w` |

Strings:

| `kind` | `secret` | `fingerprint` | `deviceValue` | `salt` | String |
| --- | --- | --- | --- | --- | --- |
| `nonce` | `bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U` | 64 × `a` | default | default | `444356` |
| `code` | `ABCDEFGH` | 64 × `a` | default | default | `299584` |
| `nonce` | `bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U` | 64 × `b` | default | default | `138916` |
| `nonce` | `bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U` | 64 × `a` | `b3RoZXItZGV2aWNlLXZhbA` | default | `375818` |
| `nonce` | `bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U` | 64 × `a` | default | `YW5vdGhlci1zYWx0LTE2Yg` (`another-salt-16b`) | `552929` |

The tests for these are in `PairingAuthenticationStringTests`. The golden messages that carry the commitment and the value are `contracts/golden/pair-redeem/valid/invite.json` and `contracts/golden/pair-collect/valid/reveal.json`. Those two files use the default `deviceValue` and its commitment.
