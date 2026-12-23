package com.starlaser.studio

import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class JsBridge(
    private val activity: MainActivity,
    private val webView: WebView,
    private val fonts: FontService,
    private val projects: ProjectStore,
    private val settings: SettingsStore,
    private val bluetooth: BluetoothSppService
) {
    companion object {
        private const val TAG = "StarLaserBridge"
        private const val ID_RE = "^[A-Za-z0-9_-]{1,128}$"
    }

    private val main = Handler(Looper.getMainLooper())
    private val work: ExecutorService = Executors.newSingleThreadExecutor()
    private val serial: ExecutorService = Executors.newSingleThreadExecutor()

    @Volatile
    private var destroyed = false

    private val serialListener = object : BluetoothSppService.Listener {
        override fun onData(chunk: String) {
            emit("serial:data", JSONObject.quote(chunk))
        }

        override fun onClose() {
            emit("serial:close", "null")
        }

        override fun onError(message: String) {
            emit("serial:error", JSONObject.quote(message))
        }
    }

    init {
        bluetooth.listener = serialListener
    }

    @JavascriptInterface
    fun invoke(id: String, method: String, argsJson: String) {
        try {
            val args = parseArgs(argsJson)
            dispatch(id, method, args)
        } catch (t: Throwable) {
            Log.e(TAG, "invoke failed: $method", t)
            reject(id, t.message ?: "原生调用失败")
        }
    }

    private fun parseArgs(argsJson: String): JSONObject {
        if (argsJson.isBlank() || argsJson == "null") return JSONObject()
        return try {
            JSONObject(argsJson)
        } catch (t: Throwable) {
            JSONObject()
        }
    }

    private fun dispatch(id: String, method: String, args: JSONObject) {
        when (method) {
            "app.info" -> resolve(id, appInfo().toString())
            "ui.setChrome" -> {
                activity.setChrome(args.stringOrNull("color") ?: "")
                resolve(id, JSONObject().put("ok", true).toString())
            }
            "android.openBluetoothSettings" -> {
                activity.openSystemBluetoothSettings()
                resolve(id, JSONObject().put("ok", true).toString())
            }
            "settings.get" -> onWorker(work, id) { settings.get().toString() }
            "settings.save" -> onWorker(work, id) {
                val s = args.optJSONObject("settings") ?: JSONObject()
                settings.save(s).toString()
            }
            "projects.list" -> onWorker(work, id) { projects.list().toString() }
            "projects.get" -> onWorker(work, id) {
                val p = projects.get(args.stringOrNull("id") ?: "")
                p?.toString() ?: "null"
            }
            "projects.save" -> onWorker(work, id) {
                val p = args.optJSONObject("project") ?: throw IllegalArgumentException("缺少项目数据")
                projects.save(p).toString()
            }
            "projects.delete" -> onWorker(work, id) {
                projects.delete(args.stringOrNull("id") ?: "").toString()
            }
            "projects.setFavorite" -> onWorker(work, id) {
                projects.setFavorite(args.stringOrNull("id") ?: "", args.optBoolean("favorite", false)).toString()
            }
            "projects.export" -> handleExport(id, args)
            "projects.import" -> handleImport(id)

            "fonts.list" -> onWorker(work, id) { fonts.listFonts().toString() }
            "fonts.shape" -> onWorker(work, id) {
                fonts.shape(args.stringOrNull("text") ?: "", args.stringOrNull("fontPath") ?: "").toString()
            }
            "fonts.importFont" -> handleFontImport(id)
            "fonts.removeFont" -> onWorker(work, id) {
                fonts.removeFont(args.stringOrNull("path") ?: "").toString()
            }

            "dialog.openImage" -> handleOpenImage(id)
            "dialog.openGcode" -> handleOpenText(id)
            "dialog.openSvg" -> handleOpenText(id)
            "dialog.saveGcode" -> handleSaveGcode(id, args)

            "serial.list" -> {
                activity.ensureBluetoothPermission { _ ->
                    serial.execute {
                        val arr: JSONArray = try {
                            bluetooth.listBonded()
                        } catch (t: Throwable) {
                            JSONArray()
                        }
                        resolve(id, arr.toString())
                    }
                }
            }
            "serial.open" -> handleSerialOpen(id, args)
            "serial.write" -> handleSerialWrite(id, args)
            "serial.close" -> serial.execute {
                val res = try {
                    bluetooth.close()
                } catch (t: Throwable) {
                    errObj(t.message ?: "关闭失败")
                }
                activity.setKeepScreenOnUi(false)
                resolve(id, res.toString())
            }

            else -> reject(id, "不支持的方法：$method")
        }
    }

    private fun appInfo(): JSONObject {
        val info = JSONObject()
        info.put("name", activity.getString(R.string.app_name))
        info.put("version", BuildConfig.VERSION_NAME)
        info.put("platform", "android")
        info.put("android", Build.VERSION.RELEASE)
        info.put("model", Build.MODEL)
        info.put("userData", activity.filesDir.absolutePath)
        info.put("electron", JSONObject.NULL)
        return info
    }

    // ---------------------------------------------------------------- serial

    private fun handleSerialOpen(id: String, args: JSONObject) {
        val path = args.stringOrNull("path") ?: ""
        if (path.isBlank()) {
            resolve(id, errObj("未选择串口").toString())
            return
        }
        activity.ensureBluetoothPermission { granted ->
            if (!granted) {
                resolve(id, errObj("缺少蓝牙权限，请授予“附近设备”权限后重试").toString())
                return@ensureBluetoothPermission
            }
            serial.execute {
                val res = try {
                    bluetooth.open(path)
                } catch (t: Throwable) {
                    errObj(t.message ?: "连接失败")
                }
                if (res.optBoolean("ok", false)) activity.setKeepScreenOnUi(true)
                resolve(id, res.toString())
            }
        }
    }

    private fun handleSerialWrite(id: String, args: JSONObject) {
        val text: String? = args.stringOrNull("text")
        val bytes: IntArray? = args.optJSONArray("bytes")?.let { a ->
            IntArray(a.length()) { i -> a.optInt(i, 0) }
        }
        serial.execute {
            val res = try {
                bluetooth.write(text, bytes)
            } catch (t: Throwable) {
                errObj(t.message ?: "发送失败")
            }
            resolve(id, res.toString())
        }
    }

    // ---------------------------------------------------------------- dialogs

    private fun handleOpenImage(id: String) {
        activity.startOpenDocument(arrayOf("image/*")) { uri, err ->
            if (err != null) {
                reject(id, err)
                return@startOpenDocument
            }
            if (uri == null) {
                resolve(id, "null")
                return@startOpenDocument
            }
            work.execute {
                try {
                    val bytes = activity.readBytes(uri)
                    val name = activity.displayNameOf(uri)
                    val mime = guessImageMime(activity.mimeTypeOf(uri), name)
                    val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                    val out = JSONObject()
                        .put("name", name)
                        .put("dataUrl", "data:$mime;base64,$b64")
                    resolve(id, out.toString())
                } catch (t: Throwable) {
                    reject(id, t.message ?: "读取图片失败")
                }
            }
        }
    }

    private fun handleOpenText(id: String) {
        activity.startOpenDocument(arrayOf("*/*")) { uri, err ->
            if (err != null) {
                reject(id, err)
                return@startOpenDocument
            }
            if (uri == null) {
                resolve(id, "null")
                return@startOpenDocument
            }
            work.execute {
                try {
                    val bytes = activity.readBytes(uri)
                    val name = activity.displayNameOf(uri)
                    val out = JSONObject()
                        .put("name", name)
                        .put("text", String(bytes, Charsets.UTF_8))
                    resolve(id, out.toString())
                } catch (t: Throwable) {
                    reject(id, t.message ?: "读取文件失败")
                }
            }
        }
    }

    private fun handleSaveGcode(id: String, args: JSONObject) {
        val text = args.stringOrNull("text") ?: ""
        val defaultName = (args.stringOrNull("defaultName") ?: "").ifBlank { "engraving.gcode" }
        activity.startCreateDocument(defaultName, "application/octet-stream") { uri, err ->
            if (err != null) {
                reject(id, err)
                return@startCreateDocument
            }
            if (uri == null) {
                resolve(id, "null")
                return@startCreateDocument
            }
            work.execute {
                try {
                    activity.writeBytes(uri, text.toByteArray(Charsets.UTF_8))
                    resolve(id, JSONObject().put("path", activity.displayNameOf(uri)).toString())
                } catch (t: Throwable) {
                    reject(id, t.message ?: "保存失败")
                }
            }
        }
    }

    private fun handleExport(id: String, args: JSONObject) {
        val pid = args.stringOrNull("id") ?: ""
        work.execute {
            val json: String
            try {
                json = projects.exportJson(pid)
            } catch (t: Throwable) {
                reject(id, t.message ?: "导出失败")
                return@execute
            }
            val suggested = if (pid.matches(Regex(ID_RE))) "$pid.slaser" else "project.slaser"
            activity.startCreateDocument(suggested, "application/json") { uri, err ->
                if (err != null) {
                    reject(id, err)
                    return@startCreateDocument
                }
                if (uri == null) {
                    resolve(id, "null")
                    return@startCreateDocument
                }
                work.execute {
                    try {
                        activity.writeBytes(uri, json.toByteArray(Charsets.UTF_8))
                        resolve(id, JSONObject().put("path", activity.displayNameOf(uri)).toString())
                    } catch (t: Throwable) {
                        reject(id, t.message ?: "导出失败")
                    }
                }
            }
        }
    }

    private fun handleImport(id: String) {
        activity.startOpenDocument(arrayOf("*/*")) { uri, err ->
            if (err != null) {
                reject(id, err)
                return@startOpenDocument
            }
            if (uri == null) {
                resolve(id, "null")
                return@startOpenDocument
            }
            work.execute {
                try {
                    val bytes = activity.readBytes(uri)
                    val project = projects.importJson(String(bytes, Charsets.UTF_8))
                    resolve(id, project.toString())
                } catch (t: Throwable) {
                    reject(id, t.message ?: "导入失败")
                }
            }
        }
    }

    private fun handleFontImport(id: String) {
        activity.startOpenDocument(arrayOf("*/*")) { uri, err ->
            if (err != null) {
                reject(id, err)
                return@startOpenDocument
            }
            if (uri == null) {
                resolve(id, "null")
                return@startOpenDocument
            }
            work.execute {
                try {
                    val bytes = activity.readBytes(uri)
                    val name = activity.displayNameOf(uri)
                    resolve(id, fonts.importFont(bytes, name).toString())
                } catch (t: Throwable) {
                    resolve(id, errObj(t.message ?: "字体导入失败").toString())
                }
            }
        }
    }

    // ---------------------------------------------------------------- plumbing

    private fun onWorker(executor: ExecutorService, id: String, block: () -> String) {
        executor.execute {
            try {
                resolve(id, block())
            } catch (t: Throwable) {
                reject(id, t.message ?: "操作失败")
            }
        }
    }

    fun resolve(id: String, json: String) {
        evaluate("window.__lnResolve(" + JSONObject.quote(id) + "," + JSONObject.quote(json) + ");")
    }

    fun reject(id: String, message: String) {
        evaluate("window.__lnReject(" + JSONObject.quote(id) + "," + JSONObject.quote(message) + ");")
    }

    private fun emit(channel: String, payloadJson: String) {
        evaluate("window.__lnEvent(" + JSONObject.quote(channel) + "," + JSONObject.quote(payloadJson) + ");")
    }

    private fun evaluate(script: String) {
        if (destroyed) return
        main.post {
            if (destroyed) return@post
            try {
                webView.evaluateJavascript(script, null)
            } catch (t: Throwable) {
                Log.w(TAG, "evaluateJavascript failed", t)
            }
        }
    }

    private fun errObj(message: String): JSONObject = JSONObject().put("ok", false).put("error", message)

    private fun guessImageMime(reported: String?, name: String): String {
        if (!reported.isNullOrBlank() && reported.startsWith("image/")) return reported
        val ext = name.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            "bmp" -> "image/bmp"
            "svg" -> "image/svg+xml"
            else -> "image/png"
        }
    }

    fun shutdown() {
        destroyed = true
        bluetooth.listener = null
        try {
            bluetooth.close()
        } catch (_: Throwable) {
        }
        try {
            work.shutdownNow()
        } catch (_: Throwable) {
        }
        try {
            serial.shutdownNow()
        } catch (_: Throwable) {
        }
    }
}

private fun JSONObject.stringOrNull(key: String): String? {
    if (!has(key) || isNull(key)) return null
    return try {
        optString(key, "")
    } catch (t: Throwable) {
        null
    }
}
