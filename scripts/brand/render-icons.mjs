// Renders resources/brand/dainamo-app-icon.svg to the PNG icon set electron-builder expects.
// Usage: npm run brand:icons   (runs this file with the project's Electron)
import { app, BrowserWindow } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
const source = join(root, 'resources', 'brand', 'dainamo-app-icon.svg')
const outputs = [
  { size: 1024, file: 'icon.png' },
  { size: 512, file: '512x512.png' },
  { size: 256, file: '256x256.png' },
  { size: 128, file: '128x128.png' },
  { size: 32, file: '32x32.png' },
]

app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.disableHardwareAcceleration()

async function render() {
  const svg = await readFile(source, 'utf8')
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  for (const { size, file } of outputs) {
    const win = new BrowserWindow({
      width: size,
      height: size,
      show: false,
      frame: false,
      transparent: true,
      useContentSize: true,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true },
    })
    const html = `<body style="margin:0;background:transparent;overflow:hidden"><img src="${src}" width="${size}" height="${size}" style="display:block"></body>`
    await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`)
    await win.webContents.executeJavaScript('document.images[0].decode()')
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })
    await writeFile(join(root, 'resources', 'icons', file), image.toPNG())
    console.log(`resources/icons/${file}  ${image.getSize().width}x${image.getSize().height}`)
    win.destroy()
  }
}

app.on('window-all-closed', () => {
  // Keep running between renders; the app quits explicitly once all icons are written.
})
app
  .whenReady()
  .then(render)
  .then(() => app.quit())
  .catch((error) => {
    console.error('Icon rendering failed', error)
    app.exit(1)
  })
