# native

Native helper binaries shipped with the desktop app. Follow the root
[AGENTS.md](../AGENTS.md) as well.

## locked-computer-use

`locked-computer-use/` owns the signed authorization plug-in, broker, guardian,
and administrator-only installer. Electron owns opt-in consent and active-agent
admission; the reusable Computer Use pilot owns input and capture. Identity is
injected from product metadata during packaging. Development signatures cannot
authorize installation or unlocks.

Run `swift test --package-path native/locked-computer-use --jobs 2` from the repo
root. Normal tests must never install a plug-in, modify the host authorization
database, or lock/unlock the developer's session. Live authentication validation
belongs on an explicitly selected disposable macOS instance. Read the invariants
in [backend architecture](../docs/backend-architecture.md).

## tts-helper

`tts-helper/` is a Swift package that builds `app-tts-helper`, the local
text-to-speech helper. `npm run build:tts` (`scripts/prepare-tts-helper.mjs`)
builds it and copies the binary into the desktop app's resources (`client/electron/.tts`).
Electron main launches it for spoken announcements; the renderer never talks to it.

- **The request protocol is versioned.** `SpeakRequest` carries a version, an id,
  the text and an optional voice, and the helper validates all of it (version,
  non-empty id and text, a short text limit). Change the protocol additively and
  keep the version check honest.
- **Everything is local.** The helper uses an on-device model. Voice tensors are
  downloaded on demand and verified against pinned SHA-256 digests before use;
  never relax that check or add a network dependency.
- **Dependencies are pinned and attributed.** When `Package.resolved` or the model
  changes, update `NOTICE.md` in the same change.
- **Verify** with `swift test` in `native/tts-helper`; these tests are not part of
  `npm test`.
