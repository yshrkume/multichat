import Foundation

/// The live state of one service: which Chrome it is in and which page target shows it.
final class Tile {
    let index: Int
    let service: Service
    var chrome: Chrome!
    var profile: String?
    var target: String?
    var session: String?
    /// Address of the window this page just asked for. The new page target does not carry it yet.
    var opening: String?
    var unread = 0
    /// Set between a loss and the next load, so the load is logged as a recovery.
    var lost = false
    var retry = 0
    var suspended = false

    init(index: Int, service: Service) {
        self.index = index
        self.service = service
    }

    func owns(_ url: String) -> Bool {
        guard let a = URL(string: url)?.host, let b = URL(string: service.url)?.host else { return false }
        return a == b
    }
}
