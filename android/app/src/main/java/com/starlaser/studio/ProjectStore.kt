package com.starlaser.studio

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

class ProjectStore(filesDir: File) {

    private val dir: File = File(filesDir, "projects")

    init {
        if (!dir.isDirectory && !dir.mkdirs() && !dir.isDirectory) {
            throw IOException("无法创建项目目录: " + dir.path)
        }
    }

    @Synchronized
    fun list(): JSONArray {
        val names = dir.list() ?: return JSONArray()
        val entries = ArrayList<ListEntry>()
        for (name in names) {
            if (!name.endsWith(EXT)) continue
            val id = name.substring(0, name.length - EXT.length)
            if (!isValidId(id)) continue
            val file = File(dir, name)
            if (!Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)) continue
            val loaded = try {
                readFile(file)
            } catch (e: Exception) {
                null
            }
            val project = loaded ?: continue

            val nameValue = project.opt("name")
            val displayName = if (nameValue is String && nameValue.isNotEmpty()) nameValue else "未命名项目"
            val updatedAt = truthyOrNull(project.opt("updatedAt")) ?: ""
            val createdAt = truthyOrNull(project.opt("createdAt")) ?: ""
            val elements = project.opt("elements")

            val item = JSONObject()
            item.put("id", id)
            item.put("name", displayName)
            item.put("updatedAt", updatedAt)
            item.put("createdAt", createdAt)
            item.put("favorite", jsTruthy(project.opt("favorite")))
            item.put("thumbnail", truthyOrNull(project.opt("thumbnail")) ?: JSONObject.NULL)
            item.put("elementCount", if (elements is JSONArray) elements.length() else 0)
            item.put("size", file.length())
            entries.add(ListEntry(updatedAt.toString(), displayName, item))
        }
        entries.sortWith(Comparator<ListEntry> { a, b ->
            val ta = a.updatedAt
            val tb = b.updatedAt
            if (ta != tb) {
                if (ta < tb) 1 else -1
            } else {
                a.name.compareTo(b.name)
            }
        })
        val result = JSONArray()
        for (entry in entries) result.put(entry.item)
        return result
    }

    @Synchronized
    fun get(id: String?): JSONObject? {
        val file = fileFor(id)
        if (!file.exists()) return null
        return readFile(file)
    }

    @Synchronized
    fun save(project: JSONObject?): JSONObject {
        if (project == null) throw IllegalArgumentException("项目数据无效")
        val rawId = project.opt("id")
        val id = if (!project.has("id") || rawId == null || rawId == JSONObject.NULL || rawId == "") {
            newId()
        } else {
            ensureId(rawId)
        }
        val existing = get(id)
        val now = nowIso()
        val data = copyOf(project)
        data.put("id", id)

        val existingCreatedAt = existing?.opt("createdAt")
        val projectCreatedAt = project.opt("createdAt")
        val createdAt: Any = when {
            existing != null && jsTruthy(existingCreatedAt) -> existingCreatedAt!!
            jsTruthy(projectCreatedAt) -> projectCreatedAt!!
            else -> now
        }
        data.put("createdAt", createdAt)
        data.put("updatedAt", now)

        if (!project.has("favorite") && existing != null && existing.has("favorite")) {
            data.put("favorite", existing.opt("favorite"))
        }
        if (!project.has("thumbnail") && existing != null && existing.has("thumbnail")) {
            data.put("thumbnail", existing.opt("thumbnail"))
        }

        writeAtomic(fileFor(id), data.toString(2))

        project.put("id", id)
        project.put("createdAt", createdAt)
        project.put("updatedAt", now)
        return JSONObject().put("id", id).put("updatedAt", now)
    }

    @Synchronized
    fun delete(id: String?): JSONObject {
        val file = fileFor(id)
        try {
            Files.deleteIfExists(file.toPath())
        } catch (e: NoSuchFileException) {
            // 与桌面 unlinkSync 的 ENOENT 语义一致：忽略
        }
        return JSONObject().put("ok", true)
    }

    @Synchronized
    fun setFavorite(id: String?, favorite: Boolean): JSONObject {
        val file = fileFor(id)
        if (!file.exists()) return notFound()
        val data = readFile(file) ?: return notFound()
        data.put("favorite", favorite)
        writeAtomic(file, data.toString(2))
        return JSONObject().put("ok", true)
    }

    @Synchronized
    fun exportJson(id: String?): String {
        val file = fileFor(id)
        if (!file.exists()) throw IllegalArgumentException("项目不存在")
        return file.readText(Charsets.UTF_8)
    }

    @Synchronized
    fun importJson(text: String?): JSONObject {
        val parsed: Any = try {
            parseStrictJson(text ?: "")
        } catch (e: Exception) {
            throw IllegalArgumentException("导入文件不是有效的 JSON")
        }
        if (parsed !is JSONObject) throw IllegalArgumentException("导入文件不是项目文件")
        if (parsed.opt("elements") !is JSONArray) throw IllegalArgumentException("导入文件缺少 elements 列表")

        val rawId = parsed.opt("id")
        var id = if (rawId is String && isValidId(rawId)) rawId else newId()
        if (File(dir, id + EXT).exists()) id = newId()

        val data = copyOf(parsed)
        data.put("id", id)

        val nameValue = data.opt("name")
        if (nameValue !is String || nameValue.isEmpty()) data.put("name", "导入的项目")
        if (!jsTruthy(data.opt("createdAt"))) data.put("createdAt", nowIso())
        data.remove("updatedAt")

        val saved = save(data)
        val savedId = (saved.opt("id") as? String) ?: id
        return get(savedId) ?: data
    }

    private fun notFound(): JSONObject = JSONObject().put("ok", false).put("error", "项目不存在")

    private fun fileFor(id: String?): File {
        val safeId = ensureId(id)
        return File(dir, safeId + EXT)
    }

    private fun ensureId(id: Any?): String {
        if (id !is String || !isValidId(id)) throw IllegalArgumentException("无效的项目 ID")
        return id
    }

    private fun readFile(file: File): JSONObject? {
        val text = try {
            file.readText(Charsets.UTF_8)
        } catch (e: Exception) {
            return null
        }
        val parsed: Any = try {
            parseStrictJson(text)
        } catch (e: Exception) {
            throw IllegalArgumentException("项目文件已损坏: " + file.name)
        }
        if (parsed !is JSONObject) throw IllegalArgumentException("项目文件格式无效: " + file.name)
        val fileId = file.name.removeSuffix(EXT)
        val currentId = parsed.opt("id")
        if (currentId !is String || currentId.isEmpty()) parsed.put("id", fileId)
        return parsed
    }

    private fun copyOf(source: JSONObject): JSONObject {
        val copy = JSONObject()
        val keyIter = source.keys()
        while (keyIter.hasNext()) {
            val key = keyIter.next()
            copy.put(key, source.opt(key) ?: JSONObject.NULL)
        }
        return copy
    }

    private fun writeAtomic(file: File, text: String) {
        val parent = file.absoluteFile.parentFile
        if (parent != null && !parent.isDirectory && !parent.mkdirs() && !parent.isDirectory) {
            throw IOException("无法创建目录: " + parent.path)
        }
        val tmp = File(parent, file.name + "." + System.nanoTime() + "." + randomSuffix() + ".tmp")
        try {
            FileOutputStream(tmp).use { out -> out.write(text.toByteArray(Charsets.UTF_8)) }
            moveReplacing(tmp, file)
        } catch (e: Exception) {
            try {
                Files.deleteIfExists(tmp.toPath())
            } catch (ignored: Exception) {
            }
            throw e
        }
    }

    private fun moveReplacing(tmp: File, target: File) {
        val tmpPath = tmp.toPath()
        val targetPath = target.toPath()
        try {
            Files.move(tmpPath, targetPath, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            return
        } catch (e: AtomicMoveNotSupportedException) {
            // fall through to non-atomic replace
        } catch (e: UnsupportedOperationException) {
            // fall through to non-atomic replace
        } catch (e: IOException) {
            if (tmp.renameTo(target)) return
            throw e
        }
        try {
            Files.move(tmpPath, targetPath, StandardCopyOption.REPLACE_EXISTING)
        } catch (e: IOException) {
            if (!tmp.renameTo(target)) throw e
        }
    }

    private fun parseStrictJson(text: String): Any {
        val tokener = JSONTokener(text)
        val value: Any? = tokener.nextValue()
        if (tokener.nextClean() != '\u0000') throw JSONException("Unexpected trailing content")
        if (value is String) {
            val first = text.firstOrNull { !it.isWhitespace() }
            if (first != '"') throw JSONException("Unexpected literal")
        }
        return value ?: throw JSONException("End of input")
    }

    private fun nowIso(): String = ISO_FORMATTER.format(Instant.now())

    private fun randomSuffix(): String = UUID.randomUUID().toString().replace("-", "").substring(0, 8)

    private fun jsTruthy(value: Any?): Boolean = when (value) {
        null -> false
        JSONObject.NULL -> false
        is Boolean -> value
        is String -> value.isNotEmpty()
        is Number -> {
            val d = value.toDouble()
            d != 0.0 && !d.isNaN()
        }
        else -> true
    }

    private fun truthyOrNull(value: Any?): Any? = if (jsTruthy(value)) value else null

    private data class ListEntry(val updatedAt: String, val name: String, val item: JSONObject)

    companion object {
        private const val EXT = ".slaser.json"
        private val ID_RE = Regex("[A-Za-z0-9_-]{1,128}")
        private val ISO_FORMATTER: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT).withZone(ZoneOffset.UTC)

        @JvmStatic
        fun isValidId(id: String?): Boolean = id != null && ID_RE.matches(id)

        private fun newId(): String = UUID.randomUUID().toString()
    }
}
