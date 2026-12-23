// Run after `npx vite build`: npx electron scripts/check-capture-protection.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { app, BrowserWindow, ipcMain } from 'electron'

assert.equal(process.platform, 'win32', 'this native capture-protection check requires Windows')

function assertProtected(window, message) {
  const handle = window.getNativeWindowHandle()
  const value = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE())
  const command = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class CaptureAffinity { [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity); }'
[uint32]$affinity = 0
if (-not [CaptureAffinity]::GetWindowDisplayAffinity([IntPtr]::new([long]${value}), [ref]$affinity)) { throw 'GetWindowDisplayAffinity failed' }
Write-Output $affinity
`
  const affinity = Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  }).trim())
  assert.equal(affinity, 0x11, message)
}

const testDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'hearcue-capture-check-'))
app.setPath('userData', testDataPath)
delete process.env.VITE_DEV_SERVER_URL

const timeout = setTimeout(() => {
  console.error('FAIL: window did not become ready within 30 seconds')
  app.exit(1)
}, 30000)

app.once('browser-window-created', (_event, window) => {
  window.once('ready-to-show', () => {
    setImmediate(() => {
      try {
        assert.equal(window.isVisible(), true, 'normal window must remain visible locally')
        assertProtected(window, 'normal mode must be protected')
        ipcMain.emit('toggle-overlay', { sender: window.webContents }, true)
        assert.equal(window.isAlwaysOnTop(), true, 'overlay must remain always on top')
        assertProtected(window, 'overlay must be protected')
        ipcMain.emit('toggle-overlay', { sender: window.webContents }, false)
        assert.equal(window.isAlwaysOnTop(), false, 'normal mode must restore stacking')
        assertProtected(window, 'leaving overlay must keep protection')
        assert.equal(BrowserWindow.getAllWindows().length, 1)
        console.log('PASS: visible local window; capture protection enabled at startup, in overlay, and after exit')
        clearTimeout(timeout)
        app.exit(0)
      } catch (error) {
        console.error('FAIL:', error)
        clearTimeout(timeout)
        app.exit(1)
      }
    })
  })
})

await import(new URL('../dist-electron/main.js', import.meta.url).href)
  .catch((error) => {
    console.error('FAIL: could not start app:', error)
    clearTimeout(timeout)
    app.exit(1)
  })
