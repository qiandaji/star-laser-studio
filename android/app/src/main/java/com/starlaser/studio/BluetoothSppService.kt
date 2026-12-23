package com.starlaser.studio

import android.Manifest
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.InputStream
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantLock

/**
 * Bluetooth Classic SPP transport for GRBL laser controllers.
 *
 * Thread model:
 *  - open() blocks the caller until the RFCOMM socket connects or a ~10 s watchdog fires.
 *  - A dedicated reader thread owns InputStream reads and invokes Listener.onData / onClose.
 *  - write() and the M5 reset sent by close() serialize on writeLock.
 *  - Listener callbacks are always invoked without holding stateLock / writeLock.
 *  - Every public method catches Throwable and reports failures through the JSON return value.
 */
class BluetoothSppService(context: Context) {

    interface Listener {
        fun onData(chunk: String)
        fun onClose()
        fun onError(message: String)
    }

    @Volatile
    var listener: Listener? = null

    private val appContext: Context = context.applicationContext ?: context

    private class Session(
        val socket: BluetoothSocket,
        val input: InputStream,
        val output: OutputStream,
    ) {
        @Volatile var intentionalClose: Boolean = false
        @Volatile var closeNotified: Boolean = false
        @Volatile var thread: Thread? = null
    }

    @Volatile
    private var session: Session? = null

    private val stateLock = Any()
    private val writeLock = ReentrantLock()
    private val openLock = Any()

    val isOpen: Boolean
        get() = session != null

    // ---------------------------------------------------------------- adapter / permissions

    private fun adapter(): BluetoothAdapter? {
        return try {
            val manager = appContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
            manager?.adapter
        } catch (_: Throwable) {
            null
        }
    }

    private fun hasConnectPermission(): Boolean {
        return try {
            Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                appContext.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
        } catch (_: Throwable) {
            false
        }
    }

    fun isEnabled(): Boolean {
        return try {
            if (!hasConnectPermission()) return false
            val adapter = adapter() ?: return false
            adapter.isEnabled
        } catch (_: Throwable) {
            false
        }
    }

    fun listBonded(): JSONArray {
        val result = JSONArray()
        try {
            val adapter = adapter() ?: return result
            if (!hasConnectPermission()) return result
            val enabled = try {
                adapter.isEnabled
            } catch (_: Throwable) {
                false
            }
            if (!enabled) return result
            val bonded = try {
                adapter.bondedDevices
            } catch (_: Throwable) {
                null
            } ?: return result
            for (device in bonded) {
                try {
                    val address = try {
                        device.address
                    } catch (_: Throwable) {
                        null
                    }
                    if (address.isNullOrEmpty()) continue
                    val name = try {
                        device.name
                    } catch (_: Throwable) {
                        null
                    }
                    val entry = JSONObject()
                        .put("path", "BT:$address")
                        .put("name", if (name.isNullOrEmpty()) address else name)
                        .put("address", address)
                        .put("manufacturer", "Bluetooth SPP")
                        .put("kind", "bt")
                    result.put(entry)
                } catch (_: Throwable) {
                    // skip malformed entry, never throw
                }
            }
        } catch (_: Throwable) {
            // never throw from listBonded
        }
        return result
    }

    // ---------------------------------------------------------------- open

    fun open(path: String?): JSONObject {
        try {
            synchronized(openLock) {
                val adapter = adapter() ?: return failure(DEVICE_UNSUPPORTED)
                val mac = parseMac(path) ?: return failure(INVALID_MAC)
                if (!hasConnectPermission()) return failure(PERMISSION_ERROR)
                val enabled = try {
                    adapter.isEnabled
                } catch (_: SecurityException) {
                    return failure(PERMISSION_ERROR)
                } catch (_: Throwable) {
                    false
                }
                if (!enabled) return failure(BLUETOOTH_OFF)

                // Tear down any previous session without the M5/120 ms close handshake.
                closeInternal(sendReset = false, joinMs = 200L)

                try {
                    adapter.cancelDiscovery()
                } catch (_: Throwable) {
                }

                val device = try {
                    adapter.getRemoteDevice(mac)
                } catch (_: IllegalArgumentException) {
                    return failure(INVALID_MAC)
                } catch (_: SecurityException) {
                    return failure(PERMISSION_ERROR)
                } catch (t: Throwable) {
                    return failure("连接失败：" + messageOf(t))
                }

                val socket = try {
                    device.createRfcommSocketToServiceRecord(SPP_UUID)
                } catch (_: SecurityException) {
                    return failure(PERMISSION_ERROR)
                } catch (t: Throwable) {
                    return failure("连接失败：" + messageOf(t))
                }

                val timedOut = AtomicBoolean(false)
                val connectFinished = AtomicBoolean(false)
                val watchdog = Thread({
                    try {
                        Thread.sleep(CONNECT_TIMEOUT_MS)
                    } catch (_: InterruptedException) {
                        return@Thread
                    }
                    if (connectFinished.compareAndSet(false, true)) {
                        timedOut.set(true)
                        try {
                            socket.close()
                        } catch (_: Throwable) {
                        }
                    }
                }, "BluetoothSppConnectWatchdog")
                watchdog.isDaemon = true
                watchdog.start()

                var connectError: Throwable? = null
                try {
                    socket.connect()
                } catch (t: Throwable) {
                    connectError = t
                } finally {
                    connectFinished.set(true)
                    watchdog.interrupt()
                }

                if (timedOut.get()) {
                    try {
                        socket.close()
                    } catch (_: Throwable) {
                    }
                    return failure(CONNECT_TIMEOUT)
                }
                if (connectError != null) {
                    try {
                        socket.close()
                    } catch (_: Throwable) {
                    }
                    if (connectError is SecurityException) return failure(PERMISSION_ERROR)
                    return failure("连接失败：" + messageOf(connectError))
                }

                val input: InputStream
                val output: OutputStream
                try {
                    input = socket.inputStream
                    output = socket.outputStream
                } catch (t: Throwable) {
                    try {
                        socket.close()
                    } catch (_: Throwable) {
                    }
                    return failure("连接失败：" + messageOf(t))
                }

                val newSession = Session(socket, input, output)
                val reader = Thread({ readLoop(newSession) }, "BluetoothSppReader")
                reader.isDaemon = true
                newSession.thread = reader
                synchronized(stateLock) {
                    session = newSession
                }
                reader.start()
                return success()
            }
        } catch (t: Throwable) {
            return failure("连接失败：" + messageOf(t))
        }
    }

    // ---------------------------------------------------------------- write

    fun write(text: String?, bytes: IntArray?): JSONObject {
        try {
            val current = session ?: return failure(ERROR_NOT_CONNECTED)
            val payload: ByteArray = when {
                bytes != null -> ByteArray(bytes.size) { i -> bytes[i].toByte() }
                text != null -> ByteArray(text.length) { i -> (text[i].code and 0xFF).toByte() }
                else -> ByteArray(0)
            }
            var writeError: Throwable? = null
            writeLock.lock()
            try {
                if (session !== current || current.intentionalClose) {
                    return failure(ERROR_NOT_CONNECTED)
                }
                try {
                    current.output.write(payload)
                    current.output.flush()
                } catch (t: Throwable) {
                    writeError = t
                }
            } finally {
                writeLock.unlock()
            }
            if (writeError != null) {
                // Broken pipe / closed socket: tear down and notify once, outside all locks.
                disconnectAndNotify(current)
                return failure("发送失败：" + messageOf(writeError))
            }
            return success()
        } catch (t: Throwable) {
            return failure("发送失败：" + messageOf(t))
        }
    }

    // ---------------------------------------------------------------- close

    fun close(): JSONObject {
        try {
            closeInternal(sendReset = true, joinMs = 600L)
        } catch (_: Throwable) {
        }
        return try {
            success()
        } catch (_: Throwable) {
            JSONObject()
        }
    }

    private fun closeInternal(sendReset: Boolean, joinMs: Long) {
        val closing = synchronized(stateLock) {
            val current = session
            if (current != null) {
                current.intentionalClose = true
                session = null
            }
            current
        } ?: return

        if (sendReset) {
            // Best effort: if a write is wedged on a stalled RFCOMM link, skip the M5
            // handshake rather than blocking close(); closing the socket below unblocks it.
            var locked = false
            try {
                locked = writeLock.tryLock(200L, TimeUnit.MILLISECONDS)
                if (locked) {
                    closing.output.write("M5\n".toByteArray(Charsets.US_ASCII))
                    closing.output.flush()
                }
            } catch (_: Throwable) {
            } finally {
                if (locked) writeLock.unlock()
            }
            try {
                Thread.sleep(CLOSE_RESET_DELAY_MS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        try {
            closing.socket.close()
        } catch (_: Throwable) {
        }
        try {
            closing.input.close()
        } catch (_: Throwable) {
        }
        try {
            closing.output.close()
        } catch (_: Throwable) {
        }

        val reader = closing.thread
        if (joinMs > 0L && reader != null && reader !== Thread.currentThread()) {
            reader.interrupt()
            try {
                reader.join(joinMs)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
    }

    // ---------------------------------------------------------------- reader thread

    private fun readLoop(s: Session) {
        try {
            val buffer = ByteArray(4096)
            while (true) {
                val n = try {
                    s.input.read(buffer)
                } catch (_: InterruptedException) {
                    break
                } catch (_: Throwable) {
                    break
                }
                if (n < 0) break
                if (n == 0) continue
                if (s.intentionalClose || session !== s) break
                val chars = CharArray(n)
                for (i in 0 until n) {
                    chars[i] = (buffer[i].toInt() and 0xFF).toChar()
                }
                val chunk = String(chars)
                val target = listener
                if (target != null && !s.intentionalClose) {
                    try {
                        target.onData(chunk)
                    } catch (_: Throwable) {
                    }
                }
            }
        } catch (_: Throwable) {
        }
        disconnectAndNotify(s)
    }

    private fun disconnectAndNotify(s: Session?) {
        if (s == null) return
        val shouldNotify = synchronized(stateLock) {
            if (session !== s || s.intentionalClose || s.closeNotified) {
                false
            } else {
                s.closeNotified = true
                session = null
                true
            }
        }
        try {
            s.socket.close()
        } catch (_: Throwable) {
        }
        try {
            s.input.close()
        } catch (_: Throwable) {
        }
        try {
            s.output.close()
        } catch (_: Throwable) {
        }
        if (shouldNotify) {
            val target = listener
            try {
                target?.onClose()
            } catch (_: Throwable) {
            }
        }
    }

    // ---------------------------------------------------------------- helpers

    private fun parseMac(path: String?): String? {
        if (path == null) return null
        var candidate = path.trim()
        if (candidate.startsWith("BT:", ignoreCase = true)) {
            candidate = candidate.substring(3).trim()
        }
        return if (MAC_REGEX.matches(candidate)) candidate else null
    }

    private fun messageOf(t: Throwable?): String {
        val message = t?.message
        return if (!message.isNullOrBlank()) message else (t?.javaClass?.simpleName ?: "未知错误")
    }

    private fun success(): JSONObject = JSONObject().put("ok", true)

    private fun failure(message: String): JSONObject {
        return try {
            JSONObject().put("ok", false).put("error", message)
        } catch (_: Throwable) {
            JSONObject()
        }
    }

    companion object {
        private const val SPP_UUID_STRING = "00001101-0000-1000-8000-00805F9B34FB"
        private val SPP_UUID: UUID = UUID.fromString(SPP_UUID_STRING)
        private const val CONNECT_TIMEOUT_MS = 10_000L
        private const val CLOSE_RESET_DELAY_MS = 120L
        private val MAC_REGEX = Regex("^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")
        private const val PERMISSION_ERROR = "缺少蓝牙权限，请授予“附近设备”权限后重试"
        private const val DEVICE_UNSUPPORTED = "设备不支持蓝牙"
        private const val BLUETOOTH_OFF = "蓝牙未开启，请先打开蓝牙"
        private const val INVALID_MAC = "无效的蓝牙地址"
        private const val CONNECT_TIMEOUT = "连接超时（请确认设备已配对并开机）"
        private const val ERROR_NOT_CONNECTED = "蓝牙未连接"
    }
}
