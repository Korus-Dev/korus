import SwiftUI
import UIKit

/// Native rich editing with explicit picker-selected references.
struct ComposerEditor: UIViewRepresentable {
    @Binding var text: String
    @Binding var chips: [ComposerChipText.Chip]
    @Binding var selection: NSRange?
    @Binding var focused: Bool
    @Binding var query: ComposerQuery?
    let suggestions: [ComposerSuggestion]
    let editable: Bool
    let maxLines: Int
    var placeholder = "Message"
    var suggestedPrompt: String? = nil
    var pastePhotos: (([NSItemProvider]) -> Void)? = nil
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> ComposerTextView {
        let view = ComposerTextView()
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.accessibilityLabel = "Message"
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: ComposerTextView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        coordinator.updating = true
        defer { coordinator.updating = false }
        let font = UIFont.preferredFont(forTextStyle: .body)
        let appearance = "\(colorScheme)-\(dynamicTypeSize)"
        let catalogChanged = coordinator.suggestions != suggestions
        if view.document.text != text || view.document.chips != chips || catalogChanged || coordinator.appearance != appearance {
            let caret = selection ?? NSRange(location: text.utf16.count, length: 0)
            // Don't interrupt an in-progress IME composition.
            if view.markedTextRange == nil {
                view.render(ComposerChipText(text: text, chips: chips), selection: caret, font: font, scheme: colorScheme)
                coordinator.suggestions = suggestions
                coordinator.appearance = appearance
            }
        } else if let selection, view.document.canonicalRange(view.selectedRange) != selection, view.markedTextRange == nil {
            view.selectedRange = view.document.renderedRange(selection)
        }
        view.placeholder.text = placeholder
        view.accessibilityLabel = placeholder
        view.accessibilityHint = suggestedPrompt == nil ? nil : "Press Space to use this suggestion."
        view.pastePhotos = pastePhotos
        view.isEditable = editable
        view.placeholder.isHidden = !text.isEmpty
        view.placeholder.font = font
        view.invalidateIntrinsicContentSize()
        if focused && editable && !view.isFirstResponder { view.becomeFirstResponder() }
        if !focused && view.isFirstResponder { view.resignFirstResponder() }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: ComposerTextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0 else { return nil }
        let lineHeight = UIFont.preferredFont(forTextStyle: .body).lineHeight
        let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        return CGSize(width: width, height: min(max(lineHeight + 4, fitting.height), lineHeight * CGFloat(maxLines) + 4))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerEditor
        var updating = false
        var suggestions: [ComposerSuggestion] = []
        var appearance = ""
        init(_ parent: ComposerEditor) { self.parent = parent }

        func textViewDidBeginEditing(_ textView: UITextView) { if !updating { parent.focused = true; publishSelection(textView) } }
        func textViewDidEndEditing(_ textView: UITextView) { if !updating { parent.focused = false } }
        func textViewDidChangeSelection(_ textView: UITextView) { if !updating { publishSelection(textView) } }

        func textViewDidChange(_ textView: UITextView) {
            guard !updating, let view = textView as? ComposerTextView else { return }
            if parent.editable, parent.text.isEmpty, view.document.text == " ", view.markedTextRange == nil,
               let suggestion = parent.suggestedPrompt, !suggestion.isEmpty {
                updating = true
                view.render(ComposerChipText(text: suggestion, chips: []),
                    selection: NSRange(location: suggestion.utf16.count, length: 0), font: UIFont.preferredFont(forTextStyle: .body), scheme: parent.colorScheme)
                updating = false
            }
            let document = view.document
            let selection = document.canonicalRange(view.selectedRange)
            parent.text = document.text
            parent.chips = document.chips
            view.placeholder.isHidden = !document.text.isEmpty
            view.invalidateIntrinsicContentSize()
            publishSelection(view)
        }

        private func publishSelection(_ textView: UITextView) {
            guard let view = textView as? ComposerTextView else { return }
            let document = view.document
            let selection = document.canonicalRange(view.selectedRange)
            parent.selection = selection
            let query = ComposerQuery.at(document.text, selection: selection)
            parent.query = document.chips.contains(where: { $0.range == query?.range }) ? nil : query
        }
    }
}

final class ComposerTextView: UITextView {
    let placeholder = UILabel()
    var pastePhotos: (([NSItemProvider]) -> Void)?

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholder.text = "Message"
        placeholder.textColor = .placeholderText
        placeholder.isUserInteractionEnabled = false
        placeholder.isAccessibilityElement = false
        addSubview(placeholder)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var accessibilityValue: String? {
        get {
            let document = document
            let spoken = NSMutableString(string: document.text)
            for chip in document.chips.reversed() { spoken.replaceCharacters(in: chip.range, with: chip.item.name) }
            return spoken as String
        }
        set { super.accessibilityValue = newValue }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeholder.frame = CGRect(x: 0, y: 0, width: bounds.width, height: font?.lineHeight ?? 24)
    }

    var document: ComposerChipText {
        var canonical = ""
        var chips: [ComposerChipText.Chip] = []
        textStorage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: textStorage.length)) { value, range, _ in
            if let attachment = value as? ComposerMentionAttachment {
                chips.append(.init(range: NSRange(location: canonical.utf16.count, length: attachment.token.utf16.count), item: attachment.item))
                canonical += attachment.token
            } else {
                canonical += (textStorage.string as NSString).substring(with: range)
            }
        }
        return ComposerChipText(text: canonical, chips: chips)
    }

    func render(_ document: ComposerChipText, selection: NSRange, font: UIFont, scheme: ColorScheme) {
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.label]
        let result = NSMutableAttributedString(string: document.text, attributes: attributes)
        for chip in document.chips.reversed() {
            let token = (document.text as NSString).substring(with: chip.range)
            let attachment = ComposerMentionAttachment(token: token, item: chip.item, font: font, scheme: scheme)
            result.replaceCharacters(in: chip.range, with: NSAttributedString(attachment: attachment))
        }
        attributedText = result
        typingAttributes = attributes
        selectedRange = document.renderedRange(selection)
    }

    override func copy(_ sender: Any?) {
        let document = document
        UIPasteboard.general.string = (document.text as NSString).substring(with: document.canonicalRange(selectedRange))
    }

    override func cut(_ sender: Any?) {
        guard isEditable, selectedRange.length > 0 else { return }
        copy(sender)
        insertText("")
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), UIPasteboard.general.hasImages { return isEditable && pastePhotos != nil }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        guard isEditable else { return }
        if UIPasteboard.general.hasImages {
            pastePhotos?(UIPasteboard.general.itemProviders)
            return
        }
        guard let text = UIPasteboard.general.string else { return }
        insertText(text)
    }
}

// Same Tabler glyphs as the transcript, bundled once for both native composers.
extension ComposerSuggestion.Kind {
    var glyph: String {
        switch self { case .skill: "\u{1025A}"; case .agent: "\u{FCBE}"; case .plugin: "\u{F00A}" }
    }

    static let iconFont: UIFont = {
        guard let url = Bundle.main.url(forResource: "mention-icons", withExtension: "ttf", subdirectory: "Web"),
              let data = CGDataProvider(url: url as CFURL), let font = CGFont(data) else {
            return .systemFont(ofSize: 14)
        }
        return CTFontCreateWithGraphicsFont(font, 14, nil, nil) as UIFont
    }()
}

private final class ComposerMentionAttachment: NSTextAttachment {
    let token: String
    let item: ComposerSuggestion

    init(token: String, item: ComposerSuggestion, font: UIFont, scheme: ColorScheme) {
        self.token = token
        self.item = item
        super.init(data: nil, ofType: nil)
        let chipFont = UIFont.preferredFont(forTextStyle: .subheadline)
        let label = item.name as NSString
        let labelWidth = min(220, ceil(label.size(withAttributes: [.font: chipFont]).width))
        let height = ceil(chipFont.lineHeight + 8)
        let size = CGSize(width: labelWidth + 34, height: height)
        let dark = scheme == .dark
        let foreground = dark ? UIColor(red: 11/255, green: 132/255, blue: 1, alpha: 1)
                              : UIColor(red: 27/255, green: 79/255, blue: 178/255, alpha: 1)
        // ChatMentionChip mixes 35% primary-container with surface-lowest in sRGB.
        let fill = dark ? UIColor(red: 31/255, green: 38/255, blue: 44/255, alpha: 1)
                        : UIColor(red: 242/255, green: 245/255, blue: 251/255, alpha: 1)
        image = UIGraphicsImageRenderer(size: size).image { _ in
            let background = UIBezierPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 6)
            fill.setFill()
            background.fill()
            let icon = ComposerSuggestion.Kind.iconFont
            (item.kind.glyph as NSString).draw(at: CGPoint(x: 8, y: (height - icon.lineHeight) / 2),
                                              withAttributes: [.font: icon, .foregroundColor: foreground])
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineBreakMode = .byTruncatingTail
            label.draw(in: CGRect(x: 26, y: 4, width: labelWidth, height: chipFont.lineHeight), withAttributes: [.font: chipFont, .foregroundColor: foreground, .paragraphStyle: paragraph])
        }
        bounds = CGRect(x: 0, y: font.descender - (height - font.lineHeight) / 2, width: size.width, height: height)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
}
