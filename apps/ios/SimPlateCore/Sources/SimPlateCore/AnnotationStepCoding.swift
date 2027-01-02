import Foundation

// Storage form of the local annotation log. A device keeps the steps it applied, in order, and replays them
// to get the same state again. The shape is the one apps/web/src/storage/annotationStore.ts writes, so the
// two clients keep the same log: `{"type": "op", "op": {...}}`, `{"type": "undo", "scope": {...}, ...}`,
// `{"type": "setVisibility", "setId": ..., "visible": ...}` and so on.

extension AnnotationScope: Codable {
    private enum CodingKeys: String, CodingKey {
        case flightId, assetSha256, edition, page, frame
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            flightId: try container.decode(String.self, forKey: .flightId),
            assetSha256: try container.decode(String.self, forKey: .assetSha256),
            edition: try container.decode(String.self, forKey: .edition),
            page: try container.decode(Int.self, forKey: .page),
            frame: try container.decodeIfPresent(String.self, forKey: .frame)
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(flightId, forKey: .flightId)
        try container.encode(assetSha256, forKey: .assetSha256)
        try container.encode(edition, forKey: .edition)
        try container.encode(page, forKey: .page)
        // The web log writes a missing frame as null.
        if let frame { try container.encode(frame, forKey: .frame) } else { try container.encodeNil(forKey: .frame) }
    }
}

extension AnnotationStep: Codable {
    private enum CodingKeys: String, CodingKey {
        case type, op, scope, opId, clientOpId, at, setId, visible, name
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        func command() throws -> AnnotationHistoryCommand {
            AnnotationHistoryCommand(
                scope: try container.decode(AnnotationScope.self, forKey: .scope),
                opId: try container.decode(String.self, forKey: .opId),
                clientOpId: try container.decode(String.self, forKey: .clientOpId),
                at: try container.decode(String.self, forKey: .at)
            )
        }
        switch type {
        case "op":
            self = .op(try container.decode(AnnotationOp.self, forKey: .op))
        case "undo":
            self = .undo(try command())
        case "redo":
            self = .redo(try command())
        case "setVisibility":
            self = .setVisibility(
                setId: try container.decode(String.self, forKey: .setId),
                visible: try container.decode(Bool.self, forKey: .visible))
        case "annotationsVisibility":
            self = .annotationsVisibility(try container.decode(Bool.self, forKey: .visible))
        case "setName":
            self = .setName(
                setId: try container.decode(String.self, forKey: .setId),
                name: try container.decodeIfPresent(String.self, forKey: .name))
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type, in: container, debugDescription: "Unknown annotation step.")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        func write(_ type: String, _ command: AnnotationHistoryCommand) throws {
            try container.encode(type, forKey: .type)
            try container.encode(command.scope, forKey: .scope)
            try container.encode(command.opId, forKey: .opId)
            try container.encode(command.clientOpId, forKey: .clientOpId)
            try container.encode(command.at, forKey: .at)
        }
        switch self {
        case .op(let op):
            try container.encode("op", forKey: .type)
            try container.encode(op, forKey: .op)
        case .undo(let command):
            try write("undo", command)
        case .redo(let command):
            try write("redo", command)
        case .setVisibility(let setId, let visible):
            try container.encode("setVisibility", forKey: .type)
            try container.encode(setId, forKey: .setId)
            try container.encode(visible, forKey: .visible)
        case .annotationsVisibility(let visible):
            try container.encode("annotationsVisibility", forKey: .type)
            try container.encode(visible, forKey: .visible)
        case .setName(let setId, let name):
            try container.encode("setName", forKey: .type)
            try container.encode(setId, forKey: .setId)
            // The web log writes a cleared name as null.
            if let name { try container.encode(name, forKey: .name) } else { try container.encodeNil(forKey: .name) }
        }
    }
}

public enum AnnotationLog {
    /// Replays steps, in order, into a state for one device. The same steps always give the same state.
    public static func replay(_ steps: [AnnotationStep], deviceId: String) -> AnnotationState {
        var state = AnnotationState(localDeviceId: deviceId)
        state.apply(steps)
        return state
    }
}
