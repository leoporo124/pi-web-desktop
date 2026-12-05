'use strict';

// Rasterize the unmodified official Pi SVG with Chromium, not a hand-drawn
// approximation. Keep PNGs and all Windows ICO sizes from the same source.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.join(__dirname, '..');

app.whenReady().then(async () => {
  const svg = await fs.readFile(path.join(root, 'assets', 'pi-agent-logo.svg'));
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
  try {
    await window.loadURL('about:blank');
    const images = await window.webContents.executeJavaScript(`(async () => {
      const image = new Image();
      image.src = 'data:image/svg+xml;base64,${svg.toString('base64')}';
      await image.decode();
      return [16, 24, 32, 48, 64, 128, 256].map(size => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        canvas.getContext('2d').drawImage(image, 0, 0, size, size);
        return { size, data: canvas.toDataURL('image/png').split(',')[1] };
      });
    })()`);
    const header = Buffer.alloc(6 + images.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);
    let offset = header.length;
    const buffers = images.map(({ size, data }, index) => {
      const png = Buffer.from(data, 'base64');
      const entry = 6 + index * 16;
      header[entry] = header[entry + 1] = size === 256 ? 0 : size;
      header.writeUInt16LE(1, entry + 4);
      header.writeUInt16LE(32, entry + 6);
      header.writeUInt32LE(png.length, entry + 8);
      header.writeUInt32LE(offset, entry + 12);
      offset += png.length;
      return png;
    });
    await fs.mkdir(path.join(root, 'build'), { recursive: true });
    await fs.writeFile(path.join(root, 'build', 'icon.ico'), Buffer.concat([header, ...buffers]));
    for (const name of ['assets/icon.png', 'frontend/public/icon.png']) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), buffers[buffers.length - 1]);
    }
    console.log('Official Pi logo converted to application/sidebar PNGs and multi-size Windows ICO.');
  } finally { window.destroy(); app.quit(); }
}).catch(error => { console.error(error); app.exit(1); });
