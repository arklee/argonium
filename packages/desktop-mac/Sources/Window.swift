import AppKit
import WebKit

final class MainWindow: NSWindow {
    private var press: NSEvent?
    private var glass: NSView?
    private let transparency: Bool
    private var restoring = false

    init(page: WKWebView, transparency: Bool) {
        self.transparency = transparency
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        title = "Argonium Native"
        titlebarAppearsTransparent = true
        titleVisibility = .hidden
        titlebarSeparatorStyle = .none
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        minSize = NSSize(width: 380, height: 480)
        center()
        let surface = contentView!
        let backdrop = NSVisualEffectView(frame: surface.bounds)
        backdrop.material = .sidebar
        backdrop.blendingMode = .behindWindow
        backdrop.autoresizingMask = [.width, .height]
        surface.addSubview(backdrop)
        page.frame = surface.bounds
        page.autoresizingMask = [.width, .height]
        if #available(macOS 26.0, *), transparency {
            let effect = NSGlassEffectView(frame: surface.bounds)
            effect.style = .regular
            effect.cornerRadius = 0
            effect.autoresizingMask = [.width, .height]
            effect.contentView = page
            surface.addSubview(effect)
            glass = effect
        } else {
            surface.addSubview(page)
        }
        alignButtons()
        NotificationCenter.default.addObserver(
            self, selector: #selector(fitScreen),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        NotificationCenter.default.addObserver(
            self, selector: #selector(alignButtons),
            name: NSWindow.didChangeScreenNotification, object: self)
        NotificationCenter.default.addObserver(
            self, selector: #selector(alignButtons),
            name: NSWindow.didResizeNotification, object: self)
        NotificationCenter.default.addObserver(
            self, selector: #selector(alignButtons),
            name: NSWindow.didExitFullScreenNotification, object: self)
    }

    @objc func fitScreen() {
        guard !styleMask.contains(.fullScreen), let screen = screen ?? NSScreen.main else { return }
        var rect = frame
        rect.size.width = min(rect.width, screen.visibleFrame.width)
        rect.size.height = min(rect.height, screen.visibleFrame.height)
        if !rect.intersects(screen.visibleFrame) { rect.origin = screen.visibleFrame.origin }
        setFrame(constrainFrameRect(rect, to: screen), display: false)
        alignButtons()
    }

    var canShowMaterial: Bool { transparency && !NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency }
    var material: String {
        if !canShowMaterial
            || UserDefaults.standard.bool(forKey: "solidSidebar")
        {
            return "solid"
        }
        return glass == nil ? "vibrancy" : "glass"
    }

    // Keep the standard close/minimize/zoom controls, aligned with the 48pt React header.
    @objc func alignButtons() {
        guard !styleMask.contains(.fullScreen), let close = standardWindowButton(.closeButton),
            let bar = close.superview?.superview, !restoring
        else { return }
        restoring = true
        defer { restoring = false }
        let delta = frame.height - 24 - close.convert(close.bounds, to: nil).midY
        if abs(delta) > 0.25 {
            var rect = bar.frame
            rect.size.height -= delta
            rect.origin.y += delta
            bar.frame = rect
        }
        let dx = 12 - close.convert(close.bounds, to: nil).minX
        for type in [ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            if let button = standardWindowButton(type) {
                button.setFrameOrigin(NSPoint(x: button.frame.minX + dx, y: button.frame.minY))
            }
        }
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown { press = event }
        if event.type == .leftMouseUp { press = nil }
        super.sendEvent(event)
    }

    // A WebKit message arrives after the original AppKit event. Never start a drag from a synthetic click.
    func dragHeader() {
        guard let event = press, NSEvent.pressedMouseButtons & 1 != 0, !styleMask.contains(.fullScreen) else { return }
        press = nil
        if event.clickCount == 2 { performZoom(nil) } else { performDrag(with: event) }
    }
}

@MainActor
final class ActionsPanel: NSPanel {
    private let action: (String) -> Void
    init(action: @escaping (String) -> Void) {
        self.action = action
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 330, height: 262),
            styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        titleVisibility = .hidden
        titlebarAppearsTransparent = true
        isReleasedWhenClosed = false
        isFloatingPanel = true
        collectionBehavior = [.fullScreenAuxiliary, .moveToActiveSpace]
        isOpaque = false
        backgroundColor = .clear
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        let title = NSTextField(labelWithString: "快速操作")
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.textColor = .secondaryLabelColor
        stack.addArrangedSubview(title)
        stack.setCustomSpacing(10, after: title)
        for (label, icon, key) in [
            ("新建会话", "square.and.pencil", "new"), ("打开文件", "doc.text.magnifyingglass", "file"),
            ("显示或隐藏侧栏", "sidebar.left", "sidebar"), ("切换侧栏材质", "rectangle.lefthalf.inset.filled", "material"),
            ("设置", "gearshape", "settings"),
        ] {
            let button = NSButton(title: "  " + label, target: self, action: #selector(selectItem(_:)))
            button.image = NSImage(systemSymbolName: icon, accessibilityDescription: nil)
            button.imagePosition = .imageLeading
            button.alignment = .left
            if #available(macOS 26, *) { button.bezelStyle = .glass } else { button.bezelStyle = .accessoryBarAction }
            button.identifier = NSUserInterfaceItemIdentifier(key)
            button.font = .systemFont(ofSize: 14)
            button.widthAnchor.constraint(equalToConstant: 294).isActive = true
            button.heightAnchor.constraint(equalToConstant: 33).isActive = true
            stack.addArrangedSubview(button)
        }
        let holder = NSView()
        holder.addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: holder.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: holder.centerYAnchor),
        ])
        if #available(macOS 26.0, *) {
            let glass = NSGlassEffectView()
            glass.cornerRadius = 23
            glass.contentView = holder
            contentView = glass
        } else {
            let bg = NSVisualEffectView()
            bg.material = .popover
            bg.blendingMode = .behindWindow
            contentView = bg
            holder.frame = bg.bounds
            holder.autoresizingMask = [.width, .height]
            bg.addSubview(holder)
        }
        NotificationCenter.default.addObserver(
            self, selector: #selector(dismiss),
            name: NSWindow.didResignKeyNotification, object: self)
    }
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { dismiss() }
    @objc private func dismiss() { orderOut(nil) }
    @objc private func selectItem(_ sender: NSButton) {
        dismiss()
        action(sender.identifier!.rawValue)
    }
}
