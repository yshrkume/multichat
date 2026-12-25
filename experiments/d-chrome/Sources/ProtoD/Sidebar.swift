import AppKit

/// A strip that sits against the left edge of the Chrome window. It never takes focus.
final class Sidebar {
    private let panel: NSPanel
    private var buttons: [NSButton] = []
    private let names: [String]
    private var unread: [Int]
    private var action: (Int) -> Void
    private(set) var isFront = false

    init(names: [String], action: @escaping (Int) -> Void) {
        self.names = names
        self.unread = names.map { _ in 0 }
        self.action = action
        panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.backgroundColor = NSColor(white: 0.13, alpha: 1)
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.title = "ProtoD sidebar"
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 12, left: 6, bottom: 12, right: 6)
        for i in names.indices {
            let button = NSButton(title: names[i], target: self, action: #selector(pressed))
            button.tag = i
            button.setButtonType(.pushOnPushOff)
            button.bezelStyle = .regularSquare
            button.widthAnchor.constraint(equalToConstant: 60).isActive = true
            button.heightAnchor.constraint(equalToConstant: 48).isActive = true
            buttons.append(button)
            stack.addArrangedSubview(button)
        }
        let host = NSView()
        stack.translatesAutoresizingMaskIntoConstraints = false
        host.addSubview(stack)
        NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo: host.topAnchor),
                                     stack.leadingAnchor.constraint(equalTo: host.leadingAnchor)])
        panel.contentView = host
        select(0)
    }

    @objc private func pressed(_ sender: NSButton) { action(sender.tag) }

    func select(_ index: Int) { for b in buttons { b.state = b.tag == index ? .on : .off } }

    func setUnread(_ index: Int, _ count: Int) {
        buttons[index].title = count == 0 ? names[index] : "\(names[index]) (\(count))"
    }

    func show(at origin: CGPoint, height: CGFloat) {
        move(to: origin, height: height)
        panel.orderFrontRegardless()
    }

    /// `origin` is in top-left screen coordinates.
    func move(to origin: CGPoint, height: CGFloat) {
        let screen = NSScreen.screens[0].frame.height
        panel.setFrame(CGRect(x: max(0, origin.x), y: screen - origin.y - height, width: App.sidebarWidth, height: height), display: true)
    }

    func setFront(_ front: Bool) {
        isFront = front
        panel.level = front ? .floating : .normal
        if front { panel.orderFrontRegardless() } else { panel.orderBack(nil) }
    }
}
