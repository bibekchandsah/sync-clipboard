const { app, BrowserWindow, ipcMain, clipboard, nativeImage, Tray, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

let mainWindow;
let tray = null;
let isQuitting = false;

// Enforce single instance lock to prevent duplicate processes/clipboard watchers
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0); // Force exit immediately to prevent any further execution
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// Clipboard tracking variables
let lastText = '';
let lastImgHash = '';
let lastImgSize = null;
let isWatching = true;

// Helper to compute MD5 hash of buffer
function getBufferHash(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

// Config file path
const configPath = path.join(app.getPath('userData'), 'config.json');
let configCache = null;

// Read config
function readConfig() {
  if (configCache) return configCache;
  try {
    if (fs.existsSync(configPath)) {
      configCache = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return configCache;
    }
  } catch (err) {
    console.error('Error reading config:', err);
  }
  configCache = {
    firebaseConfig: null,
    settings: {
      autoSyncText: true,
      autoSyncImages: true
    }
  };
  return configCache;
}

// Write config
function writeConfig(config) {
  try {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
    configCache = config;
    return true;
  } catch (err) {
    console.error('Error writing config:', err);
    return false;
  }
}

// Create Browser Window
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    backgroundColor: '#060913',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
      // sandbox is intentionally NOT set — setting sandbox:true breaks the
      // contextBridge IPC channel used to communicate with the renderer
    },
    show: false
  });

  mainWindow.loadFile('index.html');

  // Uncomment the line below temporarily to debug; remove before shipping
  // mainWindow.webContents.openDevTools();

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Intercept window close to hide to tray instead of quitting
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Create Tray Icon and Menu
function createTray() {
  // Use a simple built-in icon or dynamic visual indicator
  // For standard Windows packaging, we normally use an .ico file,
  // but we can create a simple 16x16 native image dynamically so we don't need external file dependencies
  const icon = nativeImage.createFromBuffer(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAWklEQVQ4jWP8//8/A70Ax0AMPBphGB5g/M+wAVkhw3+G/6QbADPMgFiDGBgYGHzwyv6nsQGMDQx4vUrjM/xn+M8A1oNlAK5wqIZhCMA2nBGB0fgwDCNMw+gYQFAAAJ9gHvv16dJ3AAAAAElFTkSuQmCC',
      'base64'
    )
  );

  tray = new Tray(icon);
  tray.setToolTip('Sync Clipboard Client');

  updateTrayMenu();

  // Double click tray icon to show window
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// Update Tray Context Menu based on config settings
function updateTrayMenu() {
  if (!tray) return;

  const config = readConfig();
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Dashboard',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Auto Sync Text',
      type: 'checkbox',
      checked: config.settings.autoSyncText,
      click: (menuItem) => {
        const currentConfig = readConfig();
        currentConfig.settings.autoSyncText = menuItem.checked;
        writeConfig(currentConfig);
        if (mainWindow) {
          mainWindow.webContents.send('settings:changed', currentConfig.settings);
        }
      }
    },
    {
      label: 'Auto Sync Images',
      type: 'checkbox',
      checked: config.settings.autoSyncImages,
      click: (menuItem) => {
        const currentConfig = readConfig();
        currentConfig.settings.autoSyncImages = menuItem.checked;
        writeConfig(currentConfig);
        if (mainWindow) {
          mainWindow.webContents.send('settings:changed', currentConfig.settings);
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Exit',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

// Clipboard polling loop (1.5 second interval)
function startClipboardWatcher() {
  setInterval(() => {
    if (!isWatching || !mainWindow || mainWindow.isDestroyed()) return;

    const config = readConfig();

    // 1. Watch Text Clipboard
    if (config.settings.autoSyncText) {
      let text = clipboard.readText();
      if (text) {
        text = text.replace(/\r\n/g, '\n'); // Normalize carriage returns to avoid sync loops/duplicates
        if (text.trim() !== '' && text !== lastText) {
          lastText = text;
          mainWindow.webContents.send('clipboard:onTextCopied', text);
        }
      }
    }

    // 2. Watch Image Clipboard
    if (config.settings.autoSyncImages) {
      const formats = clipboard.availableFormats();
      const hasImage = formats.some(f => f.startsWith('image/'));
      if (hasImage) {
        const image = clipboard.readImage();
        if (!image.isEmpty()) {
          const size = image.getSize();

          // Quick reject: if dimensions haven't changed and we have a hash, skip JPEG encoding
          if (lastImgSize && lastImgSize.width === size.width && lastImgSize.height === size.height && lastImgHash) {
            // Same dimensions — do a cheap JPEG + hash check
            const jpegBuf = image.toJPEG(85);
            const hash = getBufferHash(jpegBuf);
            if (hash !== lastImgHash) {
              lastImgSize = size;
              lastImgHash = hash;
              mainWindow.webContents.send('clipboard:onImageCopied', jpegBuf.toString('base64'));
            }
            // Let jpegBuf go out of scope for GC
          } else {
            // New dimensions or first image — always send
            const jpegBuf = image.toJPEG(85);
            lastImgSize = size;
            lastImgHash = getBufferHash(jpegBuf);
            mainWindow.webContents.send('clipboard:onImageCopied', jpegBuf.toString('base64'));
          }
        }
      } else {
        // No image in clipboard — release cached state
        lastImgSize = null;
        lastImgHash = '';
      }
    }
  }, 1500);
}

// IPC Handlers
ipcMain.handle('config:read', () => {
  return readConfig();
});

ipcMain.handle('config:write', (event, config) => {
  const result = writeConfig(config);
  updateTrayMenu();
  return result;
});

ipcMain.on('clipboard:writeText', (event, text) => {
  isWatching = false;
  lastText = text ? text.replace(/\r\n/g, '\n') : ''; // Normalize to match DB
  clipboard.writeText(text);
  // Re-enable watcher after a short delay to allow system write to settle
  setTimeout(() => { isWatching = true; }, 300);
});

ipcMain.on('clipboard:writeImage', (event, base64Data) => {
  isWatching = false;
  const buffer = Buffer.from(base64Data, 'base64');
  lastImgHash = getBufferHash(buffer);
  const image = nativeImage.createFromBuffer(buffer);
  
  // Cache image dimensions to prevent a loop when watcher resumes
  lastImgSize = image.getSize();

  clipboard.writeImage(image);
  setTimeout(() => { isWatching = true; }, 300);
});

ipcMain.on('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window:close', () => {
  if (mainWindow) {
    // By default, close hides the window to tray
    mainWindow.hide();
  }
});

ipcMain.on('settings:update-tray', () => {
  updateTrayMenu();
});

// Auto-Start IPC Handlers
ipcMain.handle('autostart:get', () => {
  const isDev = !app.isPackaged;
  return app.getLoginItemSettings({
    args: isDev ? [app.getAppPath()] : []
  }).openAtLogin;
});

ipcMain.on('autostart:set', (event, enable) => {
  const isDev = !app.isPackaged;
  app.setLoginItemSettings({
    openAtLogin: enable,
    path: process.execPath,
    args: isDev ? [app.getAppPath()] : []
  });
});

// App Lifecycle
app.whenReady().then(() => {
  createWindow();
  createTray();
  startClipboardWatcher();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
