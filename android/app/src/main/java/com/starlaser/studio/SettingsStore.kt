package com.starlaser.studio

import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

class SettingsStore(file: File) {

    private val filePath: File = file.absoluteFile

    init {
        val parent = filePath.parentFile
        if (parent != null && !parent.isDirectory && !parent.mkdirs() && !parent.isDirectory) {
            throw IOException("无法创建设置目录: " + parent.path)
        }
    }

    @Synchronized
    fun get(): JSONObject {
        return try {
            if (!filePath.exists()) {
                JSONObject()
            } else {
                val parsed: Any = parseStrictJson(filePath.readText(Charsets.UTF_8))
                if (parsed is JSONObject) parsed else JSONObject()
            }
        } catch (e: Exception) {
            JSONObject()
        }
    }

    @Synchronized
    fun save(settings: JSONObject?): JSONObject {
        val data = settings ?: JSONObject()
        writeAtomic(filePath, data.toString(2))
        return JSONObject().put("ok", true)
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

    private fun randomSuffix(): String = UUID.randomUUID().toString().replace("-", "").substring(0, 8)
}
