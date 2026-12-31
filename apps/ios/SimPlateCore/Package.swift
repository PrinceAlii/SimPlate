// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "SimPlateCore",
    products: [
        .library(name: "SimPlateCore", targets: ["SimPlateCore"]),
    ],
    targets: [
        .target(name: "SimPlateCore"),
        .testTarget(name: "SimPlateCoreTests", dependencies: ["SimPlateCore"]),
    ]
)
