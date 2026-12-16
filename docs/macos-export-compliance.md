# macOS App Store export compliance

Draft answers for the App Store Connect export-compliance questions for the
Mac App Store build of QC Remote (`org.freevia.qcremote`), and the evidence
behind them. This is an engineering inventory, not legal advice or a
classification ruling. The account holder (Freevia EOOD) remains responsible
for the answers submitted to Apple and for any U.S. or French filing.

Scope: the bundle produced by `scripts/build-macos-appstore.sh` and signed by
`scripts/package-macos-appstore.py`, i.e. the `qc-remote` editor and the
`qc-device-broker` sidecar built with
`--features macos-app-store,desktop-broker,custom-protocol`, the Swift helpers
`QC Device Broker.app` and `QC Remote Login.app`, and the web frontend served
in WKWebView. Inventory taken from `master` at release 1.0.14 (209). The
dependency list was produced with:

```sh
cargo tree --locked --manifest-path apps/windows/src-tauri/Cargo.toml \
  --target aarch64-apple-darwin -e normal \
  --features macos-app-store,desktop-broker,custom-protocol
```

The `x86_64-apple-darwin` tree is identical (338 crates each).

## Info.plist decision

`ITSAppUsesNonExemptEncryption` is set to **YES** for the Store bundle, through
`apps/windows/src-tauri/macos/store-export-compliance.plist`, merged by
`bundle.macOS.infoPlist` in `tauri.appstore.conf.json`.
`scripts/package-macos-appstore.py` refuses a bundle without it.

Apple: set the key to NO only if the app, "including any third-party libraries
it links against, doesn't use encryption, or if it only uses forms of
encryption that are exempt"; otherwise YES. Apple's example of the exempt case
is encryption built into the operating system, such as HTTPS through
`URLSession`. QC Remote's Store build ships its own cryptographic
implementations (items 1 and 2 below) rather than only calling Apple's, so NO
cannot be substantiated. **Confidence: high** that YES is the accurate
declaration.

Once Apple accepts the documentation it issues a code; add it as
`ITSEncryptionExportComplianceCode` in the same plist. Do not add a code
before one is issued.

The direct (Developer ID) build is not distributed through the App Store and
does not get the key. The iOS app keeps its existing `false`: its native bridge
links `quadcortex` without the `cloud-forward` feature, so item 1 is not
compiled into it. Its own TLS stack was not reviewed here.

## Inventory

### 1. AES-128-CTR on Quad Cortex account messages (non-OS, application code)

- Source: `packages/rust/quadcortex/src/device_zencryption.rs`, using the
  RustCrypto crates `aes` 0.9.2 and `ctr` 0.10 (`Ctr128BE<Aes128>`) and `sha1`
  0.11. Compiled only with the `quadcortex` feature `cloud-forward`, which
  `packages/rust/quadcortex-forwarder/Cargo.toml` enables; the forwarder is
  linked through `services/device-broker`, which the Store build includes.
- What it does: decrypts and encrypts the payloads of six Quad Cortex USB
  message families (18, 29, 30, 31, 41, 58: CloudLogin, ProductForward and
  related account traffic) so the broker can answer or forward them. It
  interoperates with the device firmware's existing scheme; QC Remote did not
  design it. The session key arrives from the device in fragments wrapped with
  XXTEA under a fixed key; the AES key and IV are derived with an
  `EVP_BytesToKey`-style construction (SHA-1, 10 iterations).
- When it runs: `services/device-broker/src/worker.rs` (around line 3820)
  always enables decryption of CloudLogin and ProductForward
  (`set_cloud_account_answers_enabled(true)`), and enables all six families
  when the user turns on the internet relay. So it runs whenever a device is
  connected, not only behind an opt-in.
- Purpose: confidentiality of account credentials and tokens between the device
  and its vendor's cloud. This is data confidentiality, not authentication
  only.
- Algorithm status: AES-128-CTR and SHA-1 are standard. The surrounding scheme
  (XXTEA key wrap with an embedded key, the derivation, the message framing) is
  the device vendor's own and is not published by IEEE, IETF or ITU.
  **Confidence: medium** on whether Apple and BIS would treat this as
  "proprietary" (needs CCATS) or as standard AES used in a non-standard
  protocol. This is the question the pending classification request covers;
  see "Pending BIS case".

### 2. TLS through rustls with aws-lc-rs (non-OS, third-party library)

- Source: `rustls` 0.23.46 with the `aws_lc_rs` provider (`aws-lc-rs` 1.18.0,
  `aws-lc-sys` 0.44.0, a statically linked build of AWS-LC), reached through:
  - `reqwest` 0.13 (`rustls` feature, `__rustls-aws-lc-rs`) in the editor
    (`apps/windows/src-tauri/Cargo.toml`), `qc-relay-client` and
    `qc-device-broker`, for relay pairing (`https://qcrc.freevia.org`), client
    package downloads and loopback health checks;
  - `tokio-tungstenite` 0.30 (`rustls-tls-webpki-roots`) in
    `packages/rust/qc-relay-client` for the remote-access relay socket
    (`wss://`, `src/lib.rs` around line 1391);
  - `hyper-rustls` 0.27.10 in `packages/rust/quadcortex-forwarder/src/http.rs`
    (lines 72-73, `rustls::crypto::aws_lc_rs::default_provider()`) and the
    device broker, for forwarding the device's own HTTPS requests to its
    vendor's servers.
- Protocols: TLS 1.2 and 1.3 (`tls12` feature on), standard cipher suites
  (AES-GCM, ChaCha20-Poly1305, ECDHE, RSA/ECDSA signatures).
- Certificate checks use `rustls-platform-verifier` and `rustls-native-certs`,
  which call Apple's Security.framework (`security-framework` 3.7.0) for trust
  evaluation only; the bulk encryption is AWS-LC's, not the OS's.
- Algorithm status: standard, published by IETF. **Confidence: high.**

### 3. HMAC-SHA256 for local endpoint identity (authentication only)

- Source: `apps/windows/src-tauri/src/local_identity.rs` (`hmac_sha256`,
  hand-written RFC 2104 over the `sha2` 0.11 crate). Proves that a loopback MCP
  endpoint holds the bearer token before the token is sent to it.
- Authentication and integrity only; no data is encrypted. **Confidence: high.**

### 4. Hashing, token comparison and random numbers (no encryption)

- SHA-256 (`sha2` 0.10/0.11): backup integrity
  (`packages/rust/quadcortex/src/backup/integrity.rs`), process identity
  (`packages/rust/qc-native-platform/src/process.rs`), client-package and skill
  digests (`apps/windows/src-tauri/src/client_packages.rs`,
  `client_packages/device_knowledge_skill.rs`), remote backup checksums
  (`remote_backup.rs`), firmware relay payload digests
  (`services/device-broker/src/worker.rs`).
- SHA-1 (`sha1` 0.11): the WebSocket handshake accept key in `tungstenite`,
  and key derivation for item 1.
- Constant-time comparison (`subtle` 2.6): bearer-token checks in
  `services/device-broker/src/rpc.rs`, `resident.rs`,
  `apps/windows/src-tauri/src/local_access.rs` and `local_identity.rs`.
- Random tokens, nonces and ids: `rand` 0.10 (ChaCha-based CSPRNG through
  `chacha20` 0.10 with its `rng` feature only), `getrandom`, `uuid` v4. Used for
  bearer tokens, instance ids, nonces and temporary file names.
- `zeroize` clears key material and sensitive payloads from memory.
- Frontend: `crypto.randomUUID()` for workspace and session ids
  (`apps/windows/src/App.tsx`, `packages/typescript/qc-ui/src/virtual-gateway.ts`).
- None of these encrypt data. **Confidence: high.**

### 5. Present but not encrypting

- `zip` 9.7 is built with default features off and no `aes-crypto` feature, so
  it cannot read or write encrypted archives. **Confidence: high.**
- `base64` is an encoding.
- The Swift helpers (`apps/windows/macos-broker/main.swift`, `login.swift`)
  import AppKit only; no Security, CryptoKit or CommonCrypto use.
- WKWebView networking for the frontend, if any, is Apple's own HTTPS
  (exempt). **Confidence: medium**: not traced per request; the frontend talks
  to the Rust side through Tauri IPC.
- The Linux and Windows credential stores (`keyring`) are not compiled for
  macOS.

## Draft App Store Connect answers

The wording of App Store Connect's questions changes; answer by meaning and
check each dialog when filling it in. Apple's own documentation does not quote
the questionnaire, so the question text below is paraphrased.

| Question (paraphrased) | Draft answer | Basis |
| --- | --- | --- |
| Does the app use encryption? | Yes | Items 1 and 2 |
| Does it qualify for an exemption (only Apple OS encryption, or otherwise exempt)? | No | Items 1 and 2 implement encryption outside the OS |
| Which algorithms does it implement: proprietary/non-standard, standard instead of or in addition to Apple's OS, both, or none? | **Both**, pending the BIS answer. Use "Standard algorithms instead of or in addition to Apple's OS" only if counsel concludes item 1 is standard AES and not a proprietary algorithm | Item 2 is standard; item 1 is the vendor's scheme around AES (medium confidence) |
| Will the app be available on the App Store in France? | Depends on the territory selection. If yes, a French encryption declaration (ANSSI) is required for both standard and proprietary answers | Apple export documentation reference |
| Upload documentation | For "proprietary": the CCATS from BIS plus the French declaration (if France). For "standard" only: the French declaration (if France) | Same |

Practical consequence: with "Both" or "proprietary", Apple asks for a CCATS.
That is what pending case Z1924469 should produce. Until it is issued, the
build stays at "Missing Compliance" unless the answer is changed on a reasoned
legal basis or France is excluded and the standard-only path is chosen. Do not
pick answers just to clear the status.

## Pending BIS case

A classification request is pending with BIS, tracked in STELA as case
**Z1924469**. Its outcome is not known and nothing in this document assumes
one. When it is resolved:

1. Record the result (CCATS number or other outcome) here.
2. If a CCATS is issued, upload it in App Store Connect with the French
   declaration where needed.
3. Add `ITSEncryptionExportComplianceCode` once Apple issues a code.
4. Revisit the "Which algorithms" answer if BIS treats item 1 as standard.

Separately, apps relying on the mass-market encryption rules may owe an annual
self-classification report to BIS; Apple notes this may apply even to exempt
uses. That is outside App Store Connect and is not covered here.

## Not substantiated

- How BIS will classify item 1 (medium confidence either way).
- Whether QC Remote must file an annual self-classification report (not
  assessed).
- Whether WKWebView ever makes direct network requests in the Store build
  (believed only Apple's HTTPS if so; not traced).
- The exact current App Store Connect question wording (paraphrased above).

## Keeping this current

Re-run the `cargo tree` command above and search the tree for `aes`, `ctr`,
`chacha20`, `rustls`, `aws-lc`, `ring`, `openssl`, `sha`, `hmac` when
dependencies or features change, especially anything touching
`quadcortex`'s `cloud-forward` feature or the TLS provider.

References:

- https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations
- https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/
- https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance
