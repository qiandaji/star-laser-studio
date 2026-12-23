package com.starlaser.studio

import android.content.Context
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.Typeface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import kotlin.math.ceil

/**
 * Native font service for the Android port.
 *
 * Mirrors the desktop star-laser-studio/font-service.js shapeText contract:
 * glyph commands are glyph-local, y-up, in font units (unitsPerEm = 1000).
 */
class FontService(context: Context) {

    private val lock = Any()
    private val fontsDir: File = File(context.filesDir, "fonts")

    /** Access-order LRU; guarded by [lock]. */
    private val typefaceCache = LinkedHashMap<String, Typeface>(16, 0.75f, true)
    private val shapeCache = LinkedHashMap<String, JSONObject>(16, 0.75f, true)

    init {
        try {
            if (!fontsDir.exists()) fontsDir.mkdirs()
        } catch (_: Throwable) {
        }
    }

    // ------------------------------------------------------------------ list

    fun listFonts(): JSONObject {
        return try {
            if (!fontsDir.exists()) fontsDir.mkdirs()
            val families = JSONArray()
            for ((family, typefaceName) in CURATED_FAMILIES) {
                families.put(
                    JSONObject()
                        .put("family", family)
                        .put("path", "system:$typefaceName")
                )
            }
            val imported = ArrayList<File>()
            val entries = fontsDir.listFiles()
            if (entries != null) {
                for (f in entries) {
                    if (!f.isFile || f.name.startsWith(".")) continue
                    if (f.extension.lowercase(Locale.ROOT) !in FONT_EXTS) continue
                    if (!hasSupportedMagic(f)) continue
                    if (loadFileTypeface(f.absolutePath, f) == null) continue
                    imported.add(f)
                }
            }
            imported.sortBy { it.name.lowercase(Locale.ROOT) }
            for (f in imported) {
                families.put(
                    JSONObject()
                        .put("family", "导入 · " + importDisplayName(f.nameWithoutExtension))
                        .put("path", f.absolutePath)
                )
            }
            JSONObject()
                .put("ok", true)
                .put("families", families)
                .put("count", families.length())
        } catch (t: Throwable) {
            JSONObject()
                .put("ok", false)
                .put("families", JSONArray())
                .put("count", 0)
                .put("error", t.message ?: "读取字体列表失败")
        }
    }

    // ----------------------------------------------------------------- shape

    fun shape(text: String, fontPath: String): JSONObject {
        return try {
            if (fontPath.trim().isEmpty()) return err("缺少字体路径")
            if (!fontPath.startsWith(SYSTEM_PREFIX)) {
                if (!File(fontPath).exists()) return err("字体文件不存在：$fontPath")
            }
            val cacheKey = fontPath + "\u0000" + text
            synchronized(lock) {
                shapeCache[cacheKey]?.let { return it }
            }
            val typeface = resolveTypeface(fontPath) ?: return err("字体解析失败：$fontPath")

            val paint = Paint()
            paint.textSize = UNITS_PER_EM.toFloat()
            paint.typeface = typeface
            paint.isAntiAlias = false
            paint.textAlign = Paint.Align.LEFT

            val fm = paint.fontMetrics
            var ascent = (-fm.ascent).toDouble()
            if (!ascent.isFinite() || ascent <= 0.0) ascent = 800.0
            var descent = (-fm.descent).toDouble()
            if (!descent.isFinite()) descent = 0.0
            var lineGap = fm.leading.toDouble()
            if (!lineGap.isFinite() || lineGap < 0.0) lineGap = 0.0

            val normalized = text.replace("\r\n", "\n").replace('\r', '\n')
            val lines = JSONArray()
            for (line in normalized.split('\n')) {
                lines.put(JSONObject().put("glyphs", shapeLine(paint, line)))
            }

            val shaped = JSONObject()
                .put("ok", true)
                .put("unitsPerEm", UNITS_PER_EM)
                .put("ascent", ascent)
                .put("descent", descent)
                .put("lineGap", lineGap)
                .put("lines", lines)

            synchronized(lock) {
                shapeCache[cacheKey] = shaped
                while (shapeCache.size > MAX_SHAPE_CACHE) {
                    val it = shapeCache.entries.iterator()
                    if (it.hasNext()) {
                        it.next()
                        it.remove()
                    }
                }
            }
            shaped
        } catch (t: Throwable) {
            err(t.message ?: "字体处理失败")
        }
    }

    // ---------------------------------------------------------------- import

    fun importFont(bytes: ByteArray, fileName: String): JSONObject {
        return try {
            if (bytes.size < 12 || !isSupportedMagic(bytes)) {
                return err("不是受支持的字体文件（TTF/OTF/TTC）")
            }
            if (!fontsDir.exists()) fontsDir.mkdirs()
            if (!fontsDir.isDirectory) return err("字体目录不可用")

            val rawName = fileName.substringAfterLast('/').substringAfterLast('\\')
            val dot = rawName.lastIndexOf('.')
            val rawBase = if (dot > 0) rawName.substring(0, dot) else rawName
            val rawExt = if (dot > 0) rawName.substring(dot + 1).lowercase(Locale.ROOT) else ""
            val ext = if (rawExt in FONT_EXTS) rawExt else "ttf"
            val base = sanitizeBase(rawBase)

            val stamp = System.currentTimeMillis()
            var target = File(fontsDir, "f_${stamp}_${base}.$ext")
            var seq = 1
            while (target.exists()) {
                target = File(fontsDir, "f_${stamp}_${base}_$seq.$ext")
                seq++
            }
            val tmp = File(fontsDir, ".tmp_${stamp}_${System.nanoTime()}_${base}.$ext")

            try {
                tmp.outputStream().use { out ->
                    out.write(bytes)
                    out.flush()
                }
                if (!tmp.renameTo(target)) {
                    target.delete()
                    if (!tmp.renameTo(target)) {
                        target.writeBytes(bytes)
                        tmp.delete()
                    }
                }
            } catch (t: Throwable) {
                try { tmp.delete() } catch (_: Throwable) { }
                try { target.delete() } catch (_: Throwable) { }
                return err(t.message ?: "字体保存失败")
            }

            if (!target.isFile || target.length() < 12 || !validateImportedFont(target)) {
                try { target.delete() } catch (_: Throwable) { }
                return err("字体文件无法解析")
            }

            JSONObject()
                .put("ok", true)
                .put("family", "导入 · $base")
                .put("path", target.absolutePath)
        } catch (t: Throwable) {
            err(t.message ?: "导入字体失败")
        }
    }

    // ---------------------------------------------------------------- remove

    fun removeFont(fontPath: String): JSONObject {
        return try {
            if (fontPath.isBlank() || fontPath.startsWith(SYSTEM_PREFIX)) {
                return err("只能删除导入的字体")
            }
            val dir = fontsDir.canonicalFile
            val file = File(fontPath).canonicalFile
            val parent = file.parentFile?.canonicalFile
            val insideDir = file.path.startsWith(dir.path + File.separator)
            if (parent != dir || !insideDir) return err("只能删除导入的字体")
            if (!file.exists()) return err("字体不存在")
            if (!file.isFile || !file.delete()) return err("字体删除失败")

            val removedPaths = setOf(fontPath, file.absolutePath)
            synchronized(lock) {
                typefaceCache.clear()
                val it = shapeCache.keys.iterator()
                while (it.hasNext()) {
                    val key = it.next()
                    val sep = key.indexOf('\u0000')
                    val cachedPath = if (sep >= 0) key.substring(0, sep) else key
                    if (cachedPath in removedPaths || canonicalOrNull(cachedPath) == file.absolutePath) {
                        it.remove()
                    }
                }
            }
            JSONObject().put("ok", true)
        } catch (t: Throwable) {
            err(t.message ?: "删除字体失败")
        }
    }

    // ------------------------------------------------------- shape internals

    private fun shapeLine(paint: Paint, line: String): JSONArray {
        val glyphs = JSONArray()
        var i = 0
        while (i < line.length) {
            val cp = line.codePointAt(i)
            i += Character.charCount(cp)
            val s = String(Character.toChars(cp))
            val path = Path()
            var commands = JSONArray()
            try {
                paint.getTextPath(s, 0, s.length, 0f, 0f, path)
                commands = flattenPath(path)
            } catch (_: Throwable) {
                commands = JSONArray()
            }
            val advance = round3(paint.measureText(s).toDouble())
            glyphs.put(
                JSONObject()
                    .put("commands", commands)
                    .put("advance", advance)
            )
        }
        return glyphs
    }

    private fun flattenPath(path: Path): JSONArray {
        val commands = JSONArray()
        val approx: FloatArray? = try {
            path.approximate(0.5f)
        } catch (_: Throwable) {
            null
        }
        if (approx != null && approx.size >= 6 && approx.size % 3 == 0) {
            val contours = contoursFromApprox(approx)
            if (contours != null) {
                val rounded = ArrayList<ArrayList<Pt>>()
                for (c in contours) {
                    val pts = roundContour(c.pts, MAX_APPROX_POINTS)
                    if (pts.size >= 2) rounded.add(pts)
                }
                val expected = countNonEmptyContours(path)
                if (expected < 0 || rounded.size == expected) {
                    for (pts in rounded) emitContour(commands, pts)
                    return commands
                }
            }
        }
        return flattenWithPathMeasure(path)
    }

    /**
     * AOSP's Path.approximate() reports a cumulative fraction over the whole path: at a move
     * verb it repeats the previous point's fraction (createVerbSegments -> addMove keeps
     * lengths.back()). Newer/older variants may reset the fraction per contour instead.
     * Both cases are recognised: a new contour starts when the fraction does not increase
     * (<= previous fraction), or the fraction jumps backwards. A same-point duplicate (zero
     * length segment) is skipped. The fraction pattern is validated afterwards and returns
     * null when it does not look like either convention so the caller falls back.
     */
    private fun contoursFromApprox(data: FloatArray): List<ApproxContour>? {
        val raw = ArrayList<ApproxContour>()
        var current: ApproxContour? = null
        var prevFraction = 0f
        var prevX = 0f
        var prevY = 0f
        var first = true
        var i = 0
        while (i + 2 < data.size) {
            val f = data[i]
            val x = data[i + 1]
            val y = data[i + 2]
            i += 3
            if (!f.isFinite() || !x.isFinite() || !y.isFinite()) return null
            val samePoint = Math.abs(x - prevX) < POINT_EPS && Math.abs(y - prevY) < POINT_EPS
            val startsContour = first || f < prevFraction || (f == prevFraction && !samePoint)
            if (startsContour) {
                val c = ApproxContour(f)
                c.pts.add(Pt(x.toDouble(), y.toDouble()))
                raw.add(c)
                current = c
            } else if (f > prevFraction || !samePoint) {
                current!!.pts.add(Pt(x.toDouble(), y.toDouble()))
            }
            current!!.lastFraction = f
            prevFraction = f
            prevX = x
            prevY = y
            first = false
        }
        if (raw.isEmpty()) return null

        val cumulative = raw.size == 1 || fractionsClose(raw[1].firstFraction, raw[0].lastFraction)
        if (cumulative) {
            if (raw[0].firstFraction > FRACTION_EPS) return null
            for (k in 1 until raw.size) {
                if (!fractionsClose(raw[k].firstFraction, raw[k - 1].lastFraction)) return null
            }
            if (!fractionsClose(raw[raw.size - 1].lastFraction, 1f, 1e-3f)) return null
        } else {
            for (k in 0 until raw.size) {
                if (raw[k].firstFraction > FRACTION_EPS) return null
                if (!fractionsClose(raw[k].lastFraction, 1f, 1e-3f)) return null
            }
        }
        return raw
    }

    private fun flattenWithPathMeasure(path: Path): JSONArray {
        val commands = JSONArray()
        try {
            val measure = PathMeasure(path, false)
            val pos = FloatArray(2)
            var guard = 0
            do {
                val length = measure.length
                if (length > 0f && length.isFinite()) {
                    var n = ceil(length / 3f).toInt()
                    if (n < 4) n = 4
                    if (n > MAX_MEASURE_POINTS) n = MAX_MEASURE_POINTS
                    val raw = ArrayList<Pt>(n + 1)
                    for (k in 0..n) {
                        val d = length * (k.toFloat() / n.toFloat())
                        if (!measure.getPosTan(d, pos, null)) continue
                        raw.add(Pt(pos[0].toDouble(), pos[1].toDouble()))
                    }
                    val pts = roundContour(raw, MAX_MEASURE_POINTS)
                    if (pts.size >= 2) emitContour(commands, pts)
                }
                guard++
            } while (guard < MAX_CONTOURS && measure.nextContour())
        } catch (_: Throwable) {
        }
        return commands
    }

    private fun countNonEmptyContours(path: Path): Int {
        return try {
            val measure = PathMeasure(path, false)
            var count = 0
            var guard = 0
            do {
                if (measure.length > 0f) count++
                guard++
            } while (guard < MAX_CONTOURS && measure.nextContour())
            count
        } catch (_: Throwable) {
            -1
        }
    }

    private fun roundContour(rawPts: List<Pt>, cap: Int): ArrayList<Pt> {
        val sampled = if (rawPts.size > cap) decimate(rawPts, cap) else rawPts
        val out = ArrayList<Pt>(sampled.size)
        for (p in sampled) {
            val rx = round3(p.x)
            val ry = round3(-p.y)
            if (out.isNotEmpty()) {
                val last = out[out.size - 1]
                if (last.x == rx && last.y == ry) continue
            }
            out.add(Pt(rx, ry))
        }
        return out
    }

    private fun decimate(rawPts: List<Pt>, cap: Int): List<Pt> {
        if (cap < 2 || rawPts.size <= cap) return rawPts
        val out = ArrayList<Pt>(cap)
        val step = (rawPts.size - 1).toDouble() / (cap - 1).toDouble()
        var lastIdx = -1
        for (i in 0 until cap) {
            val idx = Math.round(i * step).toInt().coerceIn(0, rawPts.size - 1)
            if (idx != lastIdx) {
                out.add(rawPts[idx])
                lastIdx = idx
            }
        }
        if (lastIdx != rawPts.size - 1) out.add(rawPts[rawPts.size - 1])
        return out
    }

    private fun emitContour(commands: JSONArray, pts: List<Pt>) {
        if (pts.size < 2) return
        val first = pts[0]
        commands.put(JSONArray().put("M").put(first.x).put(first.y))
        for (k in 1 until pts.size) {
            val p = pts[k]
            commands.put(JSONArray().put("L").put(p.x).put(p.y))
        }
        commands.put(JSONArray().put("Z"))
    }

    // ------------------------------------------------------- typeface helpers

    private fun resolveTypeface(fontPath: String): Typeface? {
        synchronized(lock) {
            typefaceCache[fontPath]?.let { return it }
        }
        val tf: Typeface? = try {
            if (fontPath.startsWith(SYSTEM_PREFIX)) {
                val name = fontPath.substring(SYSTEM_PREFIX.length).trim().ifEmpty { "sans-serif" }
                Typeface.create(name, Typeface.NORMAL)
                    ?: Typeface.create("sans-serif", Typeface.NORMAL)
            } else {
                val file = File(fontPath)
                if (!file.exists() || !file.isFile) null else Typeface.createFromFile(file)
            }
        } catch (_: Throwable) {
            null
        }
        if (tf != null) {
            synchronized(lock) { putTypefaceLocked(fontPath, tf) }
        }
        return tf
    }

    private fun loadFileTypeface(path: String, file: File): Typeface? {
        synchronized(lock) {
            typefaceCache[path]?.let { return it }
        }
        val tf: Typeface? = try {
            if (!file.exists() || !file.isFile) null else Typeface.createFromFile(file)
        } catch (_: Throwable) {
            null
        }
        if (tf != null) {
            synchronized(lock) { putTypefaceLocked(path, tf) }
        }
        return tf
    }

    private fun putTypefaceLocked(key: String, tf: Typeface) {
        typefaceCache[key] = tf
        while (typefaceCache.size > MAX_TYPEFACE_CACHE) {
            val it = typefaceCache.entries.iterator()
            if (it.hasNext()) {
                it.next()
                it.remove()
            }
        }
    }

    // ----------------------------------------------------------- import utils

    private fun validateImportedFont(file: File): Boolean {
        return try {
            val tf = Typeface.createFromFile(file) ?: return false
            val paint = Paint()
            paint.textSize = UNITS_PER_EM.toFloat()
            paint.typeface = tf
            paint.getTextPath("A", 0, 1, 0f, 0f, Path())
            synchronized(lock) { putTypefaceLocked(file.absolutePath, tf) }
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun sanitizeBase(raw: String): String {
        val sb = StringBuilder(raw.length.coerceAtMost(64))
        var prevReplaced = false
        for (ch in raw) {
            val allowed = (ch in 'A'..'Z') || (ch in 'a'..'z') || (ch in '0'..'9') ||
                (ch in '\u4e00'..'\u9fff') || ch == '_' || ch == '-'
            if (allowed) {
                sb.append(ch)
                prevReplaced = false
            } else if (!prevReplaced && sb.isNotEmpty()) {
                sb.append('_')
                prevReplaced = true
            }
        }
        var s = sb.toString().trim('_', '-')
        if (s.length > 48) s = s.substring(0, 48).trim('_', '-')
        if (s.isEmpty()) s = "imported"
        return s
    }

    private fun hasSupportedMagic(file: File): Boolean {
        return try {
            val head = ByteArray(12)
            var total = 0
            file.inputStream().use { input ->
                while (total < 12) {
                    val r = input.read(head, total, 12 - total)
                    if (r < 0) break
                    total += r
                }
            }
            total >= 12 && isSupportedMagic(head)
        } catch (_: Throwable) {
            false
        }
    }

    private fun isSupportedMagic(bytes: ByteArray): Boolean {
        if (bytes.size < 12) return false
        val b0 = bytes[0].toInt() and 0xFF
        val b1 = bytes[1].toInt() and 0xFF
        val b2 = bytes[2].toInt() and 0xFF
        val b3 = bytes[3].toInt() and 0xFF
        // 0x00010000 (TrueType), 'OTTO' (CFF), 'ttcf' (collection), 'true' (Apple TrueType)
        return (b0 == 0x00 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) ||
            (b0 == 0x4F && b1 == 0x54 && b2 == 0x54 && b3 == 0x4F) ||
            (b0 == 0x74 && b1 == 0x74 && b2 == 0x63 && b3 == 0x66) ||
            (b0 == 0x74 && b1 == 0x72 && b2 == 0x75 && b3 == 0x65)
    }

    // ---------------------------------------------------------------- helpers

    private fun canonicalOrNull(path: String): String? {
        return try {
            File(path).canonicalPath
        } catch (_: Throwable) {
            null
        }
    }

    private fun fractionsClose(a: Float, b: Float, eps: Float = 1e-5f): Boolean {
        return Math.abs(a - b) <= eps
    }

    private fun round3(v: Double): Double {
        if (!v.isFinite()) return 0.0
        val r = Math.round(v * 1000.0) / 1000.0
        return if (r == 0.0) 0.0 else r
    }

    private fun importDisplayName(stem: String): String {
        val m = Regex("^f_\\d+_(.+)$").find(stem)
        return m?.groupValues?.get(1)?.takeIf { it.isNotBlank() } ?: stem
    }

    private fun err(message: String): JSONObject {
        return JSONObject().put("ok", false).put("error", message)
    }

    private class Pt(val x: Double, val y: Double)

    private class ApproxContour(val firstFraction: Float) {
        val pts = ArrayList<Pt>()
        var lastFraction: Float = firstFraction
    }

    companion object {
        private const val UNITS_PER_EM = 1000
        private const val MAX_SHAPE_CACHE = 32
        private const val MAX_TYPEFACE_CACHE = 32
        private const val MAX_APPROX_POINTS = 600
        private const val MAX_MEASURE_POINTS = 2000
        private const val MAX_CONTOURS = 4096
        private const val SYSTEM_PREFIX = "system:"
        private const val POINT_EPS = 1e-5f
        private const val FRACTION_EPS = 1e-4f

        private val FONT_EXTS = setOf("ttf", "otf", "ttc", "otc")

        private val CURATED_FAMILIES: Array<Pair<String, String>> = arrayOf(
            "系统默认 · 无衬线（中文）" to "sans-serif",
            "系统衬线（中文）" to "serif",
            "系统等宽" to "monospace",
            "系统无衬线 · 细体" to "sans-serif-light",
            "系统无衬线 · 中黑" to "sans-serif-medium",
            "系统无衬线 · 窄体" to "sans-serif-condensed",
            "系统手写体" to "casual",
            "系统草书" to "cursive"
        )
    }
}
