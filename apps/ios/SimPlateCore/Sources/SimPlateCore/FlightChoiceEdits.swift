import Foundation

// Swift port of the revisioned choices in packages/domain-ts/src/flight.ts.
// Golden vectors: contracts/testdata/flight (choiceVectors).

/// One superseded or restored revision of a choice. The contract's history item has no device.
public struct ChoiceHistoryEntry: Codable, Equatable, Sendable {
    public var value: String
    public var rev: Int
    public var at: String
    /// Set on the record of a restore: the revision whose value was brought back.
    public var restoredFromRev: Int?

    public init(value: String, rev: Int, at: String, restoredFromRev: Int? = nil) {
        self.value = value
        self.rev = rev
        self.at = at
        self.restoredFromRev = restoredFromRev
    }
}

/// A runway, procedure or approach selection with its revision history.
public struct RevisionedChoice: Codable, Equatable, Sendable {
    public var value: String
    public var rev: Int
    public var deviceId: String?
    public var at: String
    /// Ascending by `rev`. Empty until the choice has been replaced. Not encoded when empty.
    public var history: [ChoiceHistoryEntry]

    public init(value: String, rev: Int, deviceId: String? = nil, at: String, history: [ChoiceHistoryEntry] = []) {
        self.value = value
        self.rev = rev
        self.deviceId = deviceId
        self.at = at
        self.history = history
    }

    private enum CodingKeys: String, CodingKey {
        case value, rev, deviceId, at, history
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        value = try container.decode(String.self, forKey: .value)
        rev = try container.decode(Int.self, forKey: .rev)
        deviceId = try container.decodeIfPresent(String.self, forKey: .deviceId)
        at = try container.decode(String.self, forKey: .at)
        history = try container.decodeIfPresent([ChoiceHistoryEntry].self, forKey: .history) ?? []
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(value, forKey: .value)
        try container.encode(rev, forKey: .rev)
        try container.encodeIfPresent(deviceId, forKey: .deviceId)
        try container.encode(at, forKey: .at)
        if !history.isEmpty { try container.encode(history, forKey: .history) }
    }
}

/// A runway, procedure or approach selection made on one device.
public struct ChoiceEdit: Codable, Equatable, Sendable {
    public var value: String
    public var at: String
    public var deviceId: String?
    /// Restore the value of this earlier revision instead of setting `value`. Recorded as a new revision.
    public var restoreFromRev: Int?

    public init(value: String, at: String, deviceId: String? = nil, restoreFromRev: Int? = nil) {
        self.value = value
        self.at = at
        self.deviceId = deviceId
        self.restoreFromRev = restoreFromRev
    }
}

public enum ChoiceEditError: String, Error, Equatable, Sendable {
    case unknownRevision = "unknown_revision"
    case emptyValue = "empty_value"
}

/// The choice after an edit, and whether the edit changed it.
public struct ChoiceEditApplication: Equatable, Sendable {
    public var choice: RevisionedChoice
    public var changed: Bool
}

public struct RejectedChoiceEdit: Equatable, Sendable {
    /// Position of the edit in the list that was applied.
    public var index: Int
    public var error: ChoiceEditError
}

public struct ChoiceEditsApplication: Equatable, Sendable {
    /// `nil` only when there was no choice and no edit could be applied.
    public var choice: RevisionedChoice?
    public var changed: Bool
    /// Edits that could not be applied, by position. They do not stop later edits.
    public var rejected: [RejectedChoiceEdit]
}

public enum FlightChoiceEdits {
    /// The first revision number of a choice.
    public static let firstRevision = 1

    /// Applies one edit. Edits arrive in revision order (on the local device, or server order after
    /// sync), so the latest applied edit wins. The superseded value moves to `history`, and the edit
    /// becomes revision `rev + 1`. The contract's history item has no device, so it is not recorded there.
    ///
    /// - An edit whose value is already current changes nothing and takes no revision.
    /// - An edit that repeats a recorded revision (same value, same `at`) is a retried edit. It changes
    ///   nothing, even after later edits.
    /// - A restore takes the value of a revision that is in `history`. It adds a history record with
    ///   `restoredFromRev` for the new revision, so a later edit does not add that revision a second time.
    public static func apply(
        _ edit: ChoiceEdit,
        to current: RevisionedChoice?
    ) -> Result<ChoiceEditApplication, ChoiceEditError> {
        var value = edit.value
        var restoredFromRev: Int?
        if let restore = edit.restoreFromRev {
            guard let source = current?.history.first(where: { $0.rev == restore }) else {
                return .failure(.unknownRevision)
            }
            value = source.value
            restoredFromRev = source.rev
        }
        if value.isEmpty { return .failure(.emptyValue) }

        guard let current else {
            let first = RevisionedChoice(value: value, rev: firstRevision, deviceId: edit.deviceId, at: edit.at)
            return .success(ChoiceEditApplication(choice: first, changed: true))
        }
        if exactlyEqual(current.value, value) {
            return .success(ChoiceEditApplication(choice: current, changed: false))
        }
        if current.history.contains(where: { exactlyEqual($0.value, value) && exactlyEqual($0.at, edit.at) }) {
            return .success(ChoiceEditApplication(choice: current, changed: false))
        }

        var history = current.history
        if !history.contains(where: { $0.rev == current.rev }) {
            history.append(ChoiceHistoryEntry(value: current.value, rev: current.rev, at: current.at))
        }
        let rev = current.rev + 1
        if let restoredFromRev {
            history.append(ChoiceHistoryEntry(value: value, rev: rev, at: edit.at, restoredFromRev: restoredFromRev))
        }
        history.sort { $0.rev < $1.rev }
        let next = RevisionedChoice(value: value, rev: rev, deviceId: edit.deviceId, at: edit.at, history: history)
        return .success(ChoiceEditApplication(choice: next, changed: true))
    }

    /// Applies edits in the given order, for example the server revision order of synced edits.
    public static func apply(_ edits: [ChoiceEdit], to current: RevisionedChoice?) -> ChoiceEditsApplication {
        var choice = current
        var changed = false
        var rejected: [RejectedChoiceEdit] = []
        for (index, edit) in edits.enumerated() {
            switch apply(edit, to: choice) {
            case .success(let applied):
                choice = applied.choice
                changed = changed || applied.changed
            case .failure(let error):
                rejected.append(RejectedChoiceEdit(index: index, error: error))
            }
        }
        return ChoiceEditsApplication(choice: choice, changed: changed, rejected: rejected)
    }
}
