// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "LockedComputerUse", platforms: [.macOS(.v14)],
  products: [
    .library(name: "LockedUseCore", targets: ["LockedUseCore"]),
    .library(name: "LockedUseAuthorization", type: .dynamic, targets: ["LockedUseAuthorization"]),
    .executable(name: "locked-use-service", targets: ["LockedUseService"])
  ],
  targets: [
    .target(name: "LockedUseCore"),
    .target(name: "LockedUseIPC", linkerSettings: [.linkedFramework("Security"), .linkedLibrary("bsm")]),
    .target(name: "LockedUseAuthorization", dependencies: ["LockedUseIPC"], linkerSettings: [.linkedFramework("SystemConfiguration")]),
    .executableTarget(name: "LockedUseService", dependencies: ["LockedUseCore", "LockedUseIPC"],
      linkerSettings: [.linkedFramework("AppKit"), .linkedFramework("Security"), .linkedFramework("ApplicationServices")]),
    .target(name: "PluginProbe", dependencies: ["LockedUseAuthorization"], path: "Tests/PluginProbe"),
    .testTarget(name: "LockedUseTests", dependencies: ["LockedUseCore", "LockedUseIPC", "PluginProbe"])
  ]
)
