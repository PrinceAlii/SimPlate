// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SimPlateCore",
    defaultLocalization: "en",
    products: [
        .library(name: "SimPlateCore", targets: ["SimPlateCore"])
    ],
    targets: [
        .target(name: "SimPlateCore", resources: [.process("Resources")]),
        .testTarget(name: "SimPlateCoreTests", dependencies: ["SimPlateCore"]),
    ]
)
