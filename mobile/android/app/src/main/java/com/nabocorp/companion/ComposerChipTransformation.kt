package com.nabocorp.companion

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.sp

// Same Tabler glyphs as the transcript, bundled once for both native composers.
internal fun mentionGlyph(kind: String) = when (kind) {
    "skill" -> "\uD800\uDE5A"
    "agent" -> "\uFCBE"
    else -> "\uF00A"
}

@Composable internal fun mentionFont(): FontFamily {
    val assets = LocalContext.current.assets
    return remember(assets) { FontFamily(Font("web/mention-icons.ttf", assets)) }
}

@Composable internal fun composerChipTransformation(chips: List<ComposerChip>): VisualTransformation {
    if (chips.isEmpty()) return VisualTransformation.None
    val dark = isSystemInDarkTheme()
    // Transcript theme primary, mixed at 16% × 70% over surface-lowest.
    val ink = if (dark) Color(0xFF0B84FF) else Color(0xFF1B4FB2)
    val fill = ink.copy(alpha = 0.112f).compositeOver(if (dark) Color(0xFF202020) else Color.White)
    return ComposerChipTransformation(chips, SpanStyle(color = ink, background = fill, fontSize = 15.sp), mentionFont())
}

/** Only presentation changes: selection and the clipboard retain the canonical tokens. */
private class ComposerChipTransformation(private val chips: List<ComposerChip>, private val style: SpanStyle, private val icons: FontFamily) : VisualTransformation {
    private data class Span(val sourceStart: Int, val sourceEnd: Int, val displayStart: Int, val displayEnd: Int)
    override fun filter(text: AnnotatedString): TransformedText {
        val rendered = AnnotatedString.Builder()
        val spans = mutableListOf<Span>()
        var copied = 0
        chips.filter { it.start >= 0 && it.end <= text.length }.forEach { chip ->
            rendered.append(text.subSequence(copied, chip.start))
            val start = rendered.length
            rendered.pushStyle(style)
            rendered.append('\u00a0')
            rendered.pushStyle(SpanStyle(fontFamily = icons, fontSize = 14.sp))
            rendered.append(mentionGlyph(chip.item.kind))
            rendered.pop()
            rendered.append("\u00a0${chip.item.name.replace(' ', '\u00a0')}\u00a0")
            rendered.pop()
            spans.add(Span(chip.start, chip.end, start, rendered.length)); copied = chip.end
        }
        rendered.append(text.subSequence(copied, text.length))
        val result = rendered.toAnnotatedString()
        return TransformedText(result, object : OffsetMapping {
            override fun originalToTransformed(offset: Int): Int {
                var delta = 0
                spans.forEach { span ->
                    if (offset <= span.sourceStart) return (offset + delta).coerceIn(0, result.length)
                    if (offset < span.sourceEnd) return if ((offset - span.sourceStart) * 2 < span.sourceEnd - span.sourceStart) span.displayStart else span.displayEnd
                    delta += (span.displayEnd - span.displayStart) - (span.sourceEnd - span.sourceStart)
                }
                return (offset + delta).coerceIn(0, result.length)
            }
            override fun transformedToOriginal(offset: Int): Int {
                var delta = 0
                spans.forEach { span ->
                    if (offset <= span.displayStart) return (offset + delta).coerceIn(0, text.length)
                    if (offset < span.displayEnd) return if ((offset - span.displayStart) * 2 < span.displayEnd - span.displayStart) span.sourceStart else span.sourceEnd
                    delta += (span.sourceEnd - span.sourceStart) - (span.displayEnd - span.displayStart)
                }
                return (offset + delta).coerceIn(0, text.length)
            }
        })
    }
}
