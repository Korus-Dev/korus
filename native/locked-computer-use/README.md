# Locked Computer Use

A signed, administrator-installed macOS component that lets the desktop app's
Computer Use keep operating **the console user's own session while its screen is
locked** — without storing, reading, or typing a login password, and while a
guardian covers every display and relocks the instant a person touches the Mac.

It is opt-in and off by default, installation requires administrator
authorization, each unlock is bounded to a single in-flight turn, and it is not a
daemon setting, not a model tool, and not reachable by a remote identity.

> Status: active development. The pure decision logic is unit-tested; the
> privileged install and live unlock paths are validated only on an explicitly
> selected disposable macOS instance, never on a developer's own session.

## Why this exists

Once macOS locks, a background app's accessibility tree collapses to the
application node, window bounds disappear, and screen capture is refused — so
there is no way to "drive through" the lock screen. The only way to keep working
is to **unlock**, which this component does through macOS's documented
authorization-plug-in extension point rather than by handling a password. The
alternative we already ship — keeping the Mac awake so it never locks — gives up
the lock screen entirely; this aims to preserve it (displays stay covered, local
input relocks instantly) while an authorized, present-user turn proceeds.

## How it fits together

macOS decides whether to dismiss the lock screen by evaluating the
`system.login.screensaver` authorization right. This component installs a custom
mechanism as **one additional alternative** in that right, backed by a signed
service that approves a single unlock only for the console user's own session,
only while a local turn is active and a guardian is covering the displays, and
only for a short-lived, single-use grant. No login credential is ever involved.

The native package (`Sources/`, `Tests/`) owns the plug-in, broker, guardian, and
installer; the Electron app (`client/electron/src/main/locked-computer-use.ts`)
owns user consent and per-turn admission. The code is the reference for the
details; this README is only the map and the sources.

## Build and test

```sh
# From the repo root. Pure logic + native boundary tests only.
swift test --package-path native/locked-computer-use --jobs 2
```

Tests must never install a plug-in, modify the host authorization database, or
lock/unlock the developer's session. Both the service and the plug-in must carry
Developer ID signatures, so development (ad-hoc) builds cannot authorize an
unlock. The `system.login.screensaver` right can be inspected on a test machine
with `security authorizationdb read system.login.screensaver`.

## Official documentation

Authorization plug-ins and the authorization database:

- [Extending Authorization Services with plug-ins](https://developer.apple.com/documentation/security/extending-authorization-services-with-plug-ins)
- [Authorization Plug-ins (overview)](https://developer.apple.com/documentation/security/authorization-plug-ins)
- [`AuthorizationPluginCreate`](https://developer.apple.com/documentation/security/authorizationplugincreate)
- [`AuthorizationPluginInterface`](https://developer.apple.com/documentation/security/authorizationplugininterface)
  and [`MechanismCreate`](https://developer.apple.com/documentation/security/authorizationplugininterface/mechanismcreate)
- [Authorization Services (`AuthorizationCreate` / `AuthorizationRightSet` / `AuthorizationRightGet` / `AuthorizationRightRemove`)](https://developer.apple.com/documentation/security/authorization-services)
- [Authorization Services Tasks — editing the policy database (legacy guide; notes it is unavailable inside the app sandbox)](https://developer.apple.com/library/archive/documentation/Security/Conceptual/authorization_concepts/03authtasks/authtasks.html)
- [`ROT13AuthPlugin` — Apple's minimal sample authorization plug-in](https://developer.apple.com/library/archive/samplecode/ROT13AuthPlugin/)
- [Apple Developer Forums — guidance on authorization plug-ins](https://developer.apple.com/forums/thread/749754)

Peer authentication, code signing, and the supporting APIs:

- [Security framework — Code Signing Services (`SecStaticCode` / `SecCode` / `SecRequirement`)](https://developer.apple.com/documentation/security)
- [Apple Developer Forums — `LOCAL_PEERTOKEN` is a supported way to authenticate `AF_UNIX` peers (macOS 13+)](https://developer.apple.com/forums/thread/850777)
- [Apple Developer Forums — validating a connecting process with an audit token and `SecCodeCopyGuestWithAttributes`](https://developer.apple.com/forums/thread/744791)
- [`CGEvent` / Core Graphics event taps (used by the guardian)](https://developer.apple.com/documentation/coregraphics/cgevent)
- [`CGSessionCopyCurrentDictionary()` (window-server session dictionary; source of the lock-state key)](https://developer.apple.com/documentation/coregraphics/cgsessioncopycurrentdictionary())

## Comparable open-source projects

These ship macOS authorization plug-ins and/or edit the authorization database the
same way this component does — useful references for the install/remove lifecycle,
signing, and the login-mechanism model (none are affiliated with this project):

- **[grahamgilbert/crypt](https://github.com/grahamgilbert/crypt)** — a
  SecurityAgent authorization plug-in that enforces FileVault at the
  `system.login.console` right and escrows the key. The canonical open-source
  example of a signed, MDM-installed authorization plug-in.
- **[twocanoes/xcreds](https://github.com/twocanoes/xcreds)** (BSD) — a login-window
  Security Agent that authenticates against a cloud IdP; a modern, signed
  login-mechanism plug-in.
- **[jamf/NoMADLogin-AD](https://github.com/jamf/NoMADLogin-AD)** (MIT, archived) — a
  replacement login window implemented as authorization mechanisms.
- **[jamf/authchanger](https://github.com/jamf/authchanger)** — a utility dedicated to
  editing the macOS authorization database's login mechanisms; a clear reference for
  the `authorizationdb` read/modify/reset dance and the "upgrades reset the rule"
  pitfall.
- **[cmcMac/loginwindowtools — AklogAuthPlugin](https://github.com/cmcMac/loginwindowtools/tree/master/AklogAuthPlugin)**
  (Apache) — a minimal `AuthorizationPlugin` showing the C plug-in interface.
- **[Chromium `base/mac/code_signature.cc`](https://chromium.googlesource.com/chromium/src/+/HEAD/base/mac/code_signature.cc)**
  — a reference implementation of validating a peer by its audit token and a code
  requirement.
