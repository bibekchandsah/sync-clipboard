// window.api NeutralinoJS Bridge Implementation
// Mimics the exact API expected by renderer.js

(function() {
  const isWebMode = typeof Neutralino === 'undefined';
  const CONFIG_KEY = 'sync_clipboard_config';
  let isWatching = true;
  let lastText = '';
  let lastImgHash = '';
  let lastImgSize = null;
  let textCopiedCallback = null;
  let imageCopiedCallback = null;
  let settingsChangedCallback = null;
  let reconnectCallback = null;
  let isFirebaseConnected = false;

  // Initialize Neutralino if in Desktop Mode
  if (!isWebMode) {
    Neutralino.init();
  }

  // Helper to compute a lightweight djb2 hash of ArrayBuffer
  function getBufferHash(arrayBuffer) {
    const view = new Uint8Array(arrayBuffer);
    let hash = 5381;
    for (let i = 0; i < view.length; i++) {
      hash = ((hash << 5) + hash + view[i]) >>> 0;
    }
    return 'img_' + hash.toString(36);
  }

  // Helper to compute djb2 hash of string
  function quickHash(str) {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
    }
    return 'img_' + hash.toString(36);
  }

  // Convert raw RGBA/BGRA ArrayBuffer to base64 JPEG, detecting and swapping red/blue channels if BGRA
  function rgbaToBase64JPEG(width, height, arrayBuffer, redShift, blueShift) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(width, height);
    
    const srcArray = new Uint8ClampedArray(arrayBuffer);
    const destArray = imgData.data;
    
    // If redShift is 16, Red and Blue channels are swapped (BGRA). Swap them back to RGBA.
    if (redShift === 16 || blueShift === 0) {
      for (let i = 0; i < srcArray.length; i += 4) {
        destArray[i]     = srcArray[i + 2]; // R
        destArray[i + 1] = srcArray[i + 1]; // G
        destArray[i + 2] = srcArray[i];     // B
        destArray[i + 3] = srcArray[i + 3]; // A
      }
    } else {
      destArray.set(srcArray);
    }
    
    ctx.putImageData(imgData, 0, 0);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return dataUrl.split(',')[1];
  }

  function getBase64DataUrl(base64) {
    const clean = base64.replace(/\s/g, '');
    let mimeType = 'image/png';
    if (clean.startsWith('/9j/')) {
      mimeType = 'image/jpeg';
    } else if (clean.startsWith('iVBORw0KGgo')) {
      mimeType = 'image/png';
    }
    return `data:${mimeType};base64,` + clean;
  }

  if (!isWebMode) {
    // Setup draggable title bar region and handle window controls on load
    Neutralino.events.on('ready', async () => {
      try {
        // Set draggable region excluding minimize/close buttons
        await Neutralino.window.setDraggableRegion('app-title-bar', {
          exclusions: ['#btn-minimize', '#btn-close']
        });
        
        // Wire up custom window events
        document.getElementById('btn-minimize').addEventListener('click', () => {
          Neutralino.window.minimize();
        });
        document.getElementById('btn-close').addEventListener('click', () => {
          Neutralino.window.hide();
        });
        
        // Initial tray setup
        await window.api.updateTray();

        // Check for autostart hidden mode argument
        if (window.NL_ARGS && window.NL_ARGS.includes('--autostart')) {
          await Neutralino.window.hide();
        } else {
          await Neutralino.window.show();
        }
      } catch (e) {
        console.error('Error on ready event:', e);
      }
    });

    // Intercept native window close and hide to tray instead
    Neutralino.events.on('windowClose', () => {
      Neutralino.window.hide();
    });

    // Handle tray item click events
    Neutralino.events.on('trayMenuItemClicked', async (event) => {
      const itemId = event.detail.id;
      const config = await window.api.readConfig();

      if (itemId === 'show') {
        await Neutralino.window.show();
        await Neutralino.window.focus();
      } else if (itemId === 'reconnect') {
        if (reconnectCallback) reconnectCallback();
      } else if (itemId === 'exit') {
        await Neutralino.app.exit();
      } else if (itemId === 'syncText') {
        config.settings.autoSyncText = !config.settings.autoSyncText;
        await window.api.writeConfig(config);
        if (settingsChangedCallback) settingsChangedCallback(config.settings);
      } else if (itemId === 'syncImages') {
        config.settings.autoSyncImages = !config.settings.autoSyncImages;
        await window.api.writeConfig(config);
        if (settingsChangedCallback) settingsChangedCallback(config.settings);
      }
    });
  }
  // Cached settings to prevent IPC flooding on every interval tick
  let localCachedSettings = { autoSyncText: true, autoSyncImages: true };
  
  // Initialize cache on startup
  setTimeout(async () => {
    try {
      const config = await window.api.readConfig();
      if (config && config.settings) {
        localCachedSettings = config.settings;
      }
    } catch (e) {}
  }, 100);

  if (!isWebMode) {
    // Create a Web Worker to act as a reliable background timer
    // This prevents Chromium from throttling our clipboard sync interval to 1 minute when minimized!
    const workerBlob = new Blob([`
      let timerId = null;
      self.onmessage = function(e) {
        if (e.data === 'start') {
          timerId = setInterval(() => self.postMessage('tick'), 1500);
        } else if (e.data === 'stop') {
          clearInterval(timerId);
        }
      };
    `], { type: 'application/javascript' });
    const timerWorker = new Worker(URL.createObjectURL(workerBlob));
    timerWorker.postMessage('start');

    // Clipboard Watcher polling loop (triggered by unthrottled Web Worker)
    let isPolling = false;
    timerWorker.onmessage = async () => {
      if (!isWatching || isPolling) return;
      isPolling = true;

      try {
        const settings = localCachedSettings;

        // 1. Watch Text Clipboard
        if (settings.autoSyncText) {
          try {
            let text = await Neutralino.clipboard.readText();
            if (text) {
              text = text.replace(/\r\n/g, '\n'); // Normalize carriage returns
              if (text.trim() !== '' && text !== lastText) {
                // If it's a base64 image disguised as text, ignore it here, let image handler process it
                if (!text.startsWith('base64_image:')) {
                  lastText = text;
                  console.log('Detected local text copy, sending to main logic...');
                  if (textCopiedCallback) textCopiedCallback(lastText);
                }
              }
            }
          } catch (e) {
            // Ignore readText errors (e.g. if clipboard format is not text)
          }
        }

        // 2. Watch Image Clipboard
        if (settings.autoSyncImages) {
          try {
            const format = await Neutralino.clipboard.getFormat();
            if (format === 'image') {
              const image = await Neutralino.clipboard.readImage();
              if (image && image.width > 0 && image.height > 0) {
                // Quick check by dimensions first
                if (lastImgSize && lastImgSize.width === image.width && lastImgSize.height === image.height && lastImgHash) {
                  const hash = getBufferHash(image.data);
                  if (hash !== lastImgHash) {
                    lastImgSize = { width: image.width, height: image.height };
                    lastImgHash = hash;
                    const base64 = rgbaToBase64JPEG(image.width, image.height, image.data, image.redShift, image.blueShift);
                    if (imageCopiedCallback) imageCopiedCallback(base64);
                  }
                } else {
                  const hash = getBufferHash(image.data);
                  lastImgSize = { width: image.width, height: image.height };
                  lastImgHash = hash;
                  const base64 = rgbaToBase64JPEG(image.width, image.height, image.data, image.redShift, image.blueShift);
                  if (imageCopiedCallback) imageCopiedCallback(base64);
                }
              }
            } else {
              lastImgSize = null;
              lastImgHash = '';
            }
          } catch (e) {
            // Ignore readImage errors
          }
        }
      } catch (e) {
        console.error('Error in clipboard watcher loop:', e);
      } finally {
        isPolling = false;
      }
    };
  } else {
    // WEB MODE: Use standard visibility-based polling
    let webPollingInterval = null;
    const startWebPolling = () => {
      if (webPollingInterval) return;
      webPollingInterval = setInterval(async () => {
        if (!isWatching || !document.hasFocus()) return;
        try {
          if (localCachedSettings.autoSyncText) {
            const text = await navigator.clipboard.readText();
            if (text && text.trim() !== '' && text !== lastText) {
              if (!text.startsWith('base64_image:')) {
                lastText = text.replace(/\r\n/g, '\n');
                if (textCopiedCallback) textCopiedCallback(lastText);
              }
            }
          }
        } catch(e) {
          // Permissions missing or tab not focused
        }
      }, 2000);
    };

    const stopWebPolling = () => {
      if (webPollingInterval) {
        clearInterval(webPollingInterval);
        webPollingInterval = null;
      }
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') startWebPolling();
      else stopWebPolling();
    });

    if (document.visibilityState === 'visible') startWebPolling();
  }

  // Expose API namespace
  window.api = {
    // Config Management
    readConfig: async () => {
      if (isWebMode) {
        try {
          const local = localStorage.getItem(CONFIG_KEY);
          if (local) return JSON.parse(local);
          return { firebaseConfig: null, settings: { autoSyncText: true, autoSyncImages: true } };
        } catch(e) {
          return { firebaseConfig: null, settings: { autoSyncText: true, autoSyncImages: true } };
        }
      }
      try {
        const data = await Neutralino.storage.getData(CONFIG_KEY);
        return JSON.parse(data);
      } catch (err) {
        // Return default configuration
        return {
          firebaseConfig: null,
          settings: {
            autoSyncText: true,
            autoSyncImages: true
          }
        };
      }
    },
    
    writeConfig: async (config) => {
      try {
        if (config && config.settings) {
          localCachedSettings = config.settings;
        }
        if (isWebMode) {
          localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
          return true;
        }
        await Neutralino.storage.setData(CONFIG_KEY, JSON.stringify(config));
        await window.api.updateTray();
        return true;
      } catch (err) {
        console.error('Error writing config:', err);
        return false;
      }
    },

    // Clipboard Controls
    writeText: async (text) => {
      isWatching = false;
      lastText = text ? text.replace(/\r\n/g, '\n') : '';
      try {
        if (isWebMode) {
          await navigator.clipboard.writeText(text);
        } else {
          await Neutralino.clipboard.writeText(text);
        }
      } catch (e) {
        console.error('Failed to write text to clipboard:', e);
      }
      setTimeout(() => { isWatching = true; }, 300);
    },

    writeImage: async (base64) => {
      isWatching = false;
      
      // Cache image hash locally to prevent loop on sync
      lastImgHash = quickHash('base64_image:' + base64);
      
      try {
        if (isWebMode) {
          const res = await fetch(getBase64DataUrl(base64));
          const blob = await res.blob();
          await navigator.clipboard.write([new ClipboardItem({[blob.type]: blob})]);
        } else {
          const img = new Image();
          
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error('Failed to load image from base64'));
            img.src = getBase64DataUrl(base64);
          });
          
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          
          const imgData = ctx.getImageData(0, 0, img.width, img.height);
          lastImgSize = { width: img.width, height: img.height };
          
          const rawBuffer = imgData.data.buffer.slice(imgData.data.byteOffset, imgData.data.byteOffset + imgData.data.byteLength);
          await Neutralino.clipboard.writeImage({
            width: img.width,
            height: img.height,
            bpp: 32,
            bpr: img.width * 4,
            redMask: 0x000000ff,
            greenMask: 0x0000ff00,
            blueMask: 0x00ff0000,
            alphaMask: 0xff000000,
            redShift: 0,
            greenShift: 8,
            blueShift: 16,
            alphaShift: 24,
            data: rawBuffer
          });
        }
        console.log('Image written to clipboard');
      } catch (e) {
        console.error('Failed to write image to clipboard:', e);
      }
      
      setTimeout(() => { isWatching = true; }, 500);
    },
    
    // Local Clipboard Listeners
    onTextCopied: (callback) => {
      textCopiedCallback = callback;
    },
    
    onImageCopied: (callback) => {
      imageCopiedCallback = callback;
    },

    // Settings tray controls
    onSettingsChanged: (callback) => {
      settingsChangedCallback = callback;
    },

    onReconnectTriggered: (callback) => {
      reconnectCallback = callback;
    },

    setConnectedStatus: (isConnected) => {
      isFirebaseConnected = isConnected;
      window.api.updateTray();
    },
    
    updateTray: async () => {
      if (isWebMode) return;
      try {
        const config = await window.api.readConfig();
        const menuItems = [
          { id: 'show', text: 'Open Dashboard' }
        ];
        
        // Only show reconnect option if Firebase is currently disconnected
        if (!isFirebaseConnected) {
          menuItems.push({ id: 'reconnect', text: 'Reconnect to Firebase' });
        }

        menuItems.push(
          { id: 'sep1', text: '-' },
          { id: 'syncText', text: 'Auto Sync Text', isChecked: !!config.settings.autoSyncText },
          { id: 'syncImages', text: 'Auto Sync Images', isChecked: !!config.settings.autoSyncImages },
          { id: 'sep2', text: '-' },
          { id: 'exit', text: 'Exit' }
        );

        const tray = {
          icon: '/resources/icons/trayIcon.png',
          menuItems: menuItems
        };
        await Neutralino.os.setTray(tray);
      } catch (e) {
        console.error('Failed to update tray:', e);
      }
    },

    pingNativeServer: async () => {
      if (isWebMode) return;
      try {
        if (typeof Neutralino !== 'undefined' && Neutralino.window) {
          await Neutralino.window.isMinimized();
        }
      } catch (e) {
        console.warn('Ping to native Neutralino server failed:', e);
      }
    },

    // Auto-Start Controls
    getAutoStart: async () => {
      if (isWebMode) return false;
      try {
        const result = await Neutralino.os.execCommand('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "SyncClipboard"');
        return result.stdOut.includes('SyncClipboard');
      } catch (e) {
        return false;
      }
    },
    
    setAutoStart: async (enable) => {
      if (isWebMode) return;
      const exeName = (window.NL_BINARY || 'sync-clipboard') + '-win_x64.exe';
      const exePath = window.NL_PATH + '\\' + exeName;
      
      if (enable) {
        try {
          const cmd = `reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "SyncClipboard" /t REG_SZ /d "\\"${exePath}\\" --autostart" /f`;
          await Neutralino.os.execCommand(cmd);
        } catch (e) {
          console.error('Failed to enable autostart:', e);
        }
      } else {
        try {
          const cmd = `reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "SyncClipboard" /f`;
          await Neutralino.os.execCommand(cmd);
        } catch (e) {
          // Ignore key not found errors
        }
      }
    },

    // Window Controls
    minimizeWindow: async () => {
      if (isWebMode) return;
      await Neutralino.window.minimize();
    },
    
    closeWindow: async () => {
      if (isWebMode) return;
      await Neutralino.window.hide();
    }
  };
})();
