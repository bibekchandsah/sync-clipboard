// Universal Web Fallback Setup
if (typeof Neutralino === 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    const titleBar = document.getElementById('app-title-bar');
    if (titleBar) titleBar.style.display = 'none';
    
    const appContainer = document.querySelector('.app-container');
    if (appContainer) {
      appContainer.style.height = '100vh';
      appContainer.style.borderRadius = '0';
    }
    
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) {
      sidebar.style.borderRadius = '0';
      sidebar.style.paddingTop = '16px';
    }
  });
}

// Global App State
let db = null;
let auth = null;
let currentUid = null;
let deviceId = null;
let deviceModel = 'Desktop';
let localSettings = { autoSyncText: true, autoSyncImages: true, theme: 'system' };
let historyListenerRef = null;
let profileListenerRef = null;
let devicesListenerRef = null;
let devicesCache = {};
let historyCache = {};
let startTime = Date.now();
let isInitialLoadComplete = false;
const MAX_HISTORY_ITEMS = 50;
let devicesRenderTimer = null;

// Admin Mode State
const ADMIN_EMAIL = 'bibekchandsah@gmail.com';
let isAdminMode = false;
let adminUsersCache = {};
let viewingUid = null; // null = viewing own data, set to a UID when admin views another user
let adminUsersListenerRef = null;

// Resolve correct image MIME type dynamically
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

// Lightweight string hash (djb2) — used to fingerprint base64 images
// without keeping the full string in memory
function quickHash(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
  }
  return 'img_' + hash.toString(36);
}

// Store a lightweight version of an item in historyCache
// For images: replace the huge base64 text with a short hash
function cacheItem(key, item) {
  if (item.text && item.text.startsWith('base64_image:')) {
    const rawBase64 = item.text.replace('base64_image:', '').replace(/\s/g, '');
    historyCache[key] = {
      deviceId: item.deviceId,
      pinned: item.pinned,
      timestamp: item.timestamp,
      isImage: true,
      imgHash: quickHash(item.text),
      imgData: rawBase64
    };
  } else {
    historyCache[key] = {
      deviceId: item.deviceId,
      pinned: item.pinned,
      timestamp: item.timestamp,
      text: item.text
    };
  }
}

// DOM elements
const screens = {
  firebase: document.getElementById('screen-firebase'),
  auth: document.getElementById('screen-auth'),
  dashboard: document.getElementById('screen-dashboard')
};

const tabs = {
  sync: document.getElementById('tab-sync'),
  profile: document.getElementById('tab-profile'),
  devices: document.getElementById('tab-devices'),
  settings: document.getElementById('tab-settings'),
  keylogs: document.getElementById('tab-keylogs')
};

// Toast notification helper
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span class="toast-message">${message}</span>
    <button class="toast-close">✕</button>
  `;
  container.appendChild(toast);
  
  const closeBtn = toast.querySelector('.toast-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => toast.remove());
  }

  setTimeout(() => {
    if (toast.parentNode) {
      toast.style.opacity = '0';
      setTimeout(() => {
        if (toast.parentNode) toast.remove();
      }, 200);
    }
  }, 4000);
}

// Window control event listeners
document.getElementById('btn-minimize').addEventListener('click', () => window.api.minimizeWindow());
document.getElementById('btn-close').addEventListener('click', () => window.api.closeWindow());

// Switch screens
function showScreen(screenKey) {
  Object.keys(screens).forEach(key => {
    if (key === screenKey) {
      screens[key].classList.add('active');
    } else {
      screens[key].classList.remove('active');
    }
  });
}

// Switch dashboard tabs
function switchDashboardTab(tabKey) {
  // Access control guard: Restrict keylogs tab to admin only
  if (tabKey === 'keylogs' && !isAdminMode) {
    showToast('Keylogs are restricted to administrator access only', 'error');
    tabKey = 'sync';
  }

  Object.keys(tabs).forEach(key => {
    if (tabs[key]) {
      if (key === tabKey) {
        tabs[key].classList.add('active');
      } else {
        tabs[key].classList.remove('active');
      }
    }
  });
  
  // Highlight active sidebar navigation item
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(item => {
    if (item.id === 'nav-tab-' + tabKey) {
      item.classList.add('active');
    } else {
      item.classList.remove('active');
    }
  });

  // Auto-populate users when switching to keylogs tab
  if (tabKey === 'keylogs' && isAdminMode) {
    populateKeylogsUserSelect();
  }
}

// Auth Tabs switching (Login/Signup/Forgot)
function switchAuthTab(tab) {
  const tabLogin = document.getElementById('auth-tab-login');
  const tabRegister = document.getElementById('auth-tab-register');
  const formLogin = document.getElementById('form-login');
  const formRegister = document.getElementById('form-register');
  const formForgot = document.getElementById('form-forgot');
  const authTabs = document.querySelector('.auth-tabs');

  if (authTabs) authTabs.style.display = (tab === 'forgot') ? 'none' : 'flex';

  if (tab === 'login') {
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    formLogin.classList.add('active');
    formRegister.classList.remove('active');
    if (formForgot) formForgot.classList.remove('active');
  } else if (tab === 'register') {
    tabLogin.classList.remove('active');
    tabRegister.classList.add('active');
    formLogin.classList.remove('active');
    formRegister.classList.add('active');
    if (formForgot) formForgot.classList.remove('active');
  } else if (tab === 'forgot') {
    tabLogin.classList.remove('active');
    tabRegister.classList.remove('active');
    formLogin.classList.remove('active');
    formRegister.classList.remove('active');
    if (formForgot) formForgot.classList.add('active');
  }
}

// Firebase configuration views (Paste vs Manual)
function switchConfigMode(mode) {
  const pasteTab = document.getElementById('config-tab-paste');
  const manualTab = document.getElementById('config-tab-manual');
  const pasteView = document.getElementById('config-paste-view');
  const manualView = document.getElementById('config-manual-view');

  if (mode === 'paste') {
    pasteTab.classList.add('active');
    manualTab.classList.remove('active');
    pasteView.classList.add('active');
    manualView.classList.remove('active');
  } else {
    pasteTab.classList.remove('active');
    manualTab.classList.add('active');
    pasteView.classList.remove('active');
    manualView.classList.add('active');
  }
}

// Device UUID Generator / Loader
function getOrCreateDeviceId(config) {
  if (config.deviceId) {
    return config.deviceId;
  }
  // Generate simple random device UUID
  const newId = 'desktop-' + Math.random().toString(36).substr(2, 9) + '-' + Math.random().toString(36).substr(2, 9);
  config.deviceId = newId;
  window.api.writeConfig(config);
  return newId;
}

// Theme Mode Logic
const systemThemeMedia = window.matchMedia('(prefers-color-scheme: dark)');

function handleSystemThemeChange(e) {
  if (localSettings.theme === 'system') {
    if (e.matches) {
      document.body.classList.remove('light-mode');
    } else {
      document.body.classList.add('light-mode');
    }
  }
}
systemThemeMedia.addEventListener('change', handleSystemThemeChange);

function applyThemeMode(theme) {
  if (theme === 'dark') {
    document.body.classList.remove('light-mode');
  } else if (theme === 'light') {
    document.body.classList.add('light-mode');
  } else {
    // System default
    if (systemThemeMedia.matches) {
      document.body.classList.remove('light-mode');
    } else {
      document.body.classList.add('light-mode');
    }
  }
}

// Initialize Application
async function initApp() {
  const config = await window.api.readConfig();
  deviceId = getOrCreateDeviceId(config);
  
  // Set local settings
  if (config.settings) {
    localSettings = {
      autoSyncText: config.settings.autoSyncText !== false,
      autoSyncImages: config.settings.autoSyncImages !== false,
      theme: config.settings.theme || 'system'
    };
  }
  document.getElementById('toggle-sync-text').checked = localSettings.autoSyncText;
  document.getElementById('toggle-sync-image').checked = localSettings.autoSyncImages;
  document.getElementById('select-theme').value = localSettings.theme;

  // Apply startup theme
  applyThemeMode(localSettings.theme);

  // Listen to Tray settings changes
  window.api.onSettingsChanged((newSettings) => {
    localSettings = newSettings;
    document.getElementById('toggle-sync-text').checked = localSettings.autoSyncText;
    document.getElementById('toggle-sync-image').checked = localSettings.autoSyncImages;
    showToast('Sync settings updated', 'info');
  });

  // Display device details in settings tab
  document.getElementById('display-device-id').textContent = deviceId;
  const currentDeviceName = config.deviceName || 'Desktop (' + navigator.platform + ')';
  document.getElementById('display-device-name').textContent = currentDeviceName;
  document.getElementById('device-name-input').value = currentDeviceName;

  // Load autostart preference setting from system
  try {
    const isAutoStart = await window.api.getAutoStart();
    document.getElementById('toggle-autostart').checked = isAutoStart;
  } catch (err) {
    console.error('Failed to load autostart preference:', err);
  }

  let envConfig = null;
  try {
    const envResponse = await fetch('/.env');
    if (envResponse.ok) {
      const envText = await envResponse.text();
      const apiKeyMatch = envText.match(/API_KEY=(.+)/i);
      const dbUrlMatch = envText.match(/DATABASE_URL=(.+)/i);
      if (apiKeyMatch && dbUrlMatch) {
        envConfig = {
          apiKey: apiKeyMatch[1].trim(),
          databaseURL: dbUrlMatch[1].trim()
        };
      }
    }
  } catch (e) {}

  if (!config.firebaseConfig) {
    if (envConfig) {
      initializeFirebase(envConfig);
    } else {
      showScreen('firebase');
    }
  } else {
    initializeFirebase(config.firebaseConfig);
  }
}

// Parse custom copy-pasted configuration
function parseFirebaseConfig(input) {
  try {
    // 1. Try standard JSON parse
    return JSON.parse(input);
  } catch (e) {
    // 2. If it's a JS object, extract key-values using regex (extremely robust for console code copy-paste)
    const config = {};
    const keys = ['apiKey', 'authDomain', 'databaseURL', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];
    
    keys.forEach(key => {
      const regex = new RegExp(`${key}\\s*:\\s*["'\`]([^"'\`]+)["'\`]`, 'i');
      const match = input.match(regex);
      if (match && match[1]) {
        config[key] = match[1];
      }
    });

    if (config.apiKey && config.databaseURL) {
      return config;
    }
  }
  return null;
}

// Handle Save Configuration
document.getElementById('btn-save-config').addEventListener('click', async () => {
  let configObj = null;
  const isPasteMode = document.getElementById('config-paste-view').classList.contains('active');

  if (isPasteMode) {
    const rawJson = document.getElementById('firebase-json-raw').value.trim();
    if (!rawJson) {
      showToast('Please enter your Firebase config JSON', 'error');
      return;
    }
    configObj = parseFirebaseConfig(rawJson);
  } else {
    configObj = {
      apiKey: document.getElementById('conf-api-key').value.trim(),
      databaseURL: document.getElementById('conf-db-url').value.trim(),
      authDomain: document.getElementById('conf-auth-domain').value.trim(),
      projectId: document.getElementById('conf-project-id').value.trim(),
      appId: document.getElementById('conf-app-id').value.trim(),
      messagingSenderId: document.getElementById('conf-sender-id').value.trim()
    };
  }

  if (!configObj || !configObj.apiKey || !configObj.databaseURL) {
    showToast('Invalid Firebase configuration. Ensure API Key and Database URL are set.', 'error');
    return;
  }

  const currentConfig = await window.api.readConfig();
  currentConfig.firebaseConfig = configObj;
  
  const saved = await window.api.writeConfig(currentConfig);
  if (saved) {
    showToast('Firebase credentials saved successfully', 'success');
    initializeFirebase(configObj);
  } else {
    showToast('Failed to save config', 'error');
  }
});

// Initialize Firebase SDK
function initializeFirebase(firebaseConfig) {
  try {
    // Sanitize config: strip trailing slash from databaseURL (Firebase SDK rejects it)
    if (firebaseConfig.databaseURL) {
      firebaseConfig.databaseURL = firebaseConfig.databaseURL.replace(/\/$/, '');
    }
    // Auto-derive authDomain from projectId when left blank
    if ((!firebaseConfig.authDomain || firebaseConfig.authDomain === '') && firebaseConfig.projectId) {
      firebaseConfig.authDomain = firebaseConfig.projectId + '.firebaseapp.com';
    }

    // If firebase app already exists, delete it first to reinitialize
    if (firebase.apps.length > 0) {
      firebase.app().delete().then(() => initFirebaseApp(firebaseConfig));
    } else {
      initFirebaseApp(firebaseConfig);
    }
  } catch (err) {
    console.error('Firebase initialization error:', err);
    showToast('Firebase connection failed: ' + err.message, 'error');
    showScreen('firebase');
  }
}

function initFirebaseApp(firebaseConfig) {
  firebase.initializeApp(firebaseConfig);
  db = firebase.database();
  auth = firebase.auth();

  // Display configuration settings in settings view
  document.getElementById('display-project-id').textContent = firebaseConfig.projectId || 'N/A';
  document.getElementById('display-db-url').textContent = firebaseConfig.databaseURL;

  // Global auto-login helper
  let autoLoginRetryTimer = null;
  async function attemptAutoLogin() {
    if (autoLoginRetryTimer) {
      clearTimeout(autoLoginRetryTimer);
      autoLoginRetryTimer = null;
    }
    if (auth && auth.currentUser) return;

    const config = await window.api.readConfig();
    if (config.auth && config.auth.email && config.auth.password) {
      console.log('Attempting auto-login...');
      auth.signInWithEmailAndPassword(config.auth.email, config.auth.password)
        .then(() => {
          if (autoLoginRetryTimer) {
            clearTimeout(autoLoginRetryTimer);
            autoLoginRetryTimer = null;
          }
        })
        .catch(err => {
          console.error('Auto-login failed:', err);
          const invalidCredCodes = [
            'auth/invalid-credential',
            'auth/invalid-email',
            'auth/user-disabled',
            'auth/user-not-found',
            'auth/wrong-password'
          ];
          if (invalidCredCodes.includes(err.code)) {
            // Delete invalid/expired credentials to prevent loop
            delete config.auth;
            window.api.writeConfig(config);
            showScreen('auth');
            showToast('Session expired. Please log in again.', 'error');
          } else {
            showToast('Connection failed. Retrying in background...', 'warning');
            showScreen('auth');
            // Schedule self-healing background auto-login retry
            autoLoginRetryTimer = setTimeout(attemptAutoLogin, 15000);
          }
        });
    } else {
      showScreen('auth');
    }
  }

  // Attach auth state listener
  auth.onAuthStateChanged(async (user) => {
    if (user) {
      currentUid = user.uid;
      isAdminMode = (user.email === ADMIN_EMAIL);
      viewingUid = null;
      showToast('Signed in as ' + (user.displayName || user.email), 'success');
      setupDashboard(user);
      showScreen('dashboard');

      // Show admin UI if admin
      const keylogsNav = document.getElementById('nav-tab-keylogs');
      if (isAdminMode) {
        const adminBar = document.getElementById('admin-users-bar');
        if (adminBar) adminBar.style.display = 'flex';
        const adminNav = document.getElementById('nav-tab-admin');
        if (adminNav) adminNav.style.display = '';
        if (keylogsNav) keylogsNav.style.display = '';
        loadAdminUsersBar();
      } else {
        if (keylogsNav) keylogsNav.style.display = 'none';
        const activeTab = document.querySelector('.dashboard-tab-content.active');
        if (activeTab && activeTab.id === 'tab-keylogs') {
          switchDashboardTab('sync');
        }
      }
    } else {
      currentUid = null;
      isAdminMode = false;
      viewingUid = null;
      cleanupDashboard();
      // Hide admin UI
      const adminBar = document.getElementById('admin-users-bar');
      if (adminBar) adminBar.style.display = 'none';
      const adminNav = document.getElementById('nav-tab-admin');
      if (adminNav) adminNav.style.display = 'none';
      const keylogsNav = document.getElementById('nav-tab-keylogs');
      if (keylogsNav) keylogsNav.style.display = 'none';
      attemptAutoLogin();
    }
  });

  // Watch for network status changes to force reconnection immediately
  window.addEventListener('online', () => {
    console.log('Network online. Reconnecting database and auth...');
    if (db) db.goOnline();
    if (auth && !auth.currentUser) {
      attemptAutoLogin();
    }
  });

  // Start background worker keepalive to prevent WebView2 throttling when window is hidden
  try {
    const worker = new Worker('js/keepalive-worker.js');
    worker.onmessage = () => {
      // This wakes up the WebView2 event loop even if the window is occluded/hidden
      console.log('Keep-alive ping from worker');
      
      // Ping native server to keep the IPC WebSocket connection alive
      if (window.api && window.api.pingNativeServer) {
        window.api.pingNativeServer();
      }

      const statusBadge = document.getElementById('sync-status');
      if (db && statusBadge && statusBadge.classList.contains('disconnected')) {
        console.log('Detected disconnected state in keep-alive. Reconnecting...');
        db.goOnline();
      }
    };
  } catch (e) {
    console.error('Failed to initialize background keep-alive worker:', e);
  }
}

// Redirect back to config if connection needs to be re-setup
document.getElementById('link-setup-firebase').addEventListener('click', (e) => {
  e.preventDefault();
  showScreen('firebase');
});
document.getElementById('btn-reconfigure').addEventListener('click', () => {
  showScreen('firebase');
});

// Setup Clearable Search Inputs (shows "✕" clear button when text is typed)
function setupClearableInputs() {
  const wrappers = document.querySelectorAll('.search-input-wrapper');
  wrappers.forEach(wrapper => {
    const input = wrapper.querySelector('input');
    const clearBtn = wrapper.querySelector('.btn-clear-search');
    if (!input || !clearBtn) return;

    const toggleClearBtn = () => {
      clearBtn.style.display = input.value.trim().length > 0 ? 'flex' : 'none';
    };

    input.addEventListener('input', toggleClearBtn);

    clearBtn.addEventListener('click', (e) => {
      e.preventDefault();
      input.value = '';
      toggleClearBtn();
      input.focus();
      // Dispatch input event so live search filter handlers update immediately
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
}

// Password Visibility Toggles
document.querySelectorAll('.btn-toggle-password').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const wrapper = btn.closest('.password-input-wrapper');
    if (!wrapper) return;
    const input = wrapper.querySelector('input');
    const eyeOpen = btn.querySelector('.eye-open');
    const eyeClosed = btn.querySelector('.eye-closed');

    if (input.type === 'password') {
      input.type = 'text';
      if (eyeOpen) eyeOpen.style.display = 'none';
      if (eyeClosed) eyeClosed.style.display = 'block';
      btn.setAttribute('title', 'Hide password');
    } else {
      input.type = 'password';
      if (eyeOpen) eyeOpen.style.display = 'block';
      if (eyeClosed) eyeClosed.style.display = 'none';
      btn.setAttribute('title', 'Show password');
    }
  });
});

// AUTHENTICATION HANDLERS
// Login form
document.getElementById('form-login').addEventListener('submit', (e) => {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;

  const btn = e.target.querySelector('button[type="submit"]');
  const originalText = btn.innerHTML;
  btn.innerHTML = `<svg viewBox="0 0 50 50" style="width: 20px; height: 20px; vertical-align: middle; margin-right: 8px;"><style>@keyframes rotate { 100% { transform: rotate(360deg); } } @keyframes dash { 0% { stroke-dasharray: 1, 150; stroke-dashoffset: 0; } 50% { stroke-dasharray: 90, 150; stroke-dashoffset: -35; } 100% { stroke-dasharray: 90, 150; stroke-dashoffset: -124; } }</style><circle cx="25" cy="25" r="20" fill="none" stroke-width="5" style="stroke: currentColor; stroke-linecap: round; animation: dash 1.5s ease-in-out infinite;"></circle><circle cx="25" cy="25" r="20" fill="none" stroke-width="0" style="animation: rotate 2s linear infinite;"></circle></svg><span style="vertical-align: middle; display: inline-block; animation: rotate 2s linear infinite;">⟳</span> Signing in...`;
  // Simplify spinner to use a CSS spinning icon since inline keyframes inside SVG can be clunky
  btn.innerHTML = `<span style="display: inline-block; animation: spin 1s linear infinite; margin-right: 8px;">⟳</span> Signing in...`;
  // Actually, let's use a nice SVG spinner with global CSS
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 18px; height: 18px; vertical-align: middle; margin-right: 8px; animation: spin 1s linear infinite;"><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line></svg> Signing in...`;
  btn.disabled = true;

  auth.signInWithEmailAndPassword(email, password)
    .then(async () => {
      // Save credentials for auto-login on restart
      const config = await window.api.readConfig();
      config.auth = { email, password };
      await window.api.writeConfig(config);
      
      btn.innerHTML = originalText;
      btn.disabled = false;
    })
    .catch(err => {
      showToast(err.message, 'error');
      btn.innerHTML = originalText;
      btn.disabled = false;
    });
});

// Register form
document.getElementById('form-register').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = document.getElementById('reg-name').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-password').value;

  if (password.length < 6) {
    showToast('Password must be at least 6 characters long', 'error');
    return;
  }

  const btn = e.target.querySelector('button[type="submit"]');
  const originalText = btn.innerHTML;
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 18px; height: 18px; vertical-align: middle; margin-right: 8px; animation: spin 1s linear infinite;"><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line></svg> Creating Account...`;
  btn.disabled = true;

  auth.createUserWithEmailAndPassword(email, password)
    .then(async (userCredential) => {
      // Save credentials for auto-login on restart
      const config = await window.api.readConfig();
      config.auth = { email, password };
      await window.api.writeConfig(config);

      const user = userCredential.user;
      await user.updateProfile({ displayName: name });
      
      // Save profile name to Database matching mobile client structure
      await db.ref('users/' + user.uid + '/profile').set({
        name: name,
        photo: 'sunset:🦊',
        email: email,
        createdAt: Date.now()
      });
      showToast('Registration successful', 'success');
      
      btn.innerHTML = originalText;
      btn.disabled = false;
    })
    .catch(err => {
      showToast(err.message, 'error');
      btn.innerHTML = originalText;
      btn.disabled = false;
    });
});

// Forgot Password form submit
document.getElementById('form-forgot').addEventListener('submit', (e) => {
  e.preventDefault();
  const email = document.getElementById('forgot-email').value.trim();
  if (!email) {
    showToast('Please enter your email address', 'error');
    return;
  }

  const btn = document.getElementById('btn-submit-forgot');
  const originalText = btn.innerHTML;
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 18px; height: 18px; vertical-align: middle; margin-right: 8px; animation: spin 1s linear infinite;"><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line></svg> Sending Reset Link...`;
  btn.disabled = true;

  auth.sendPasswordResetEmail(email)
    .then(() => {
      const banner = document.getElementById('forgot-success-banner');
      if (banner) banner.style.display = 'block';
      showToast('Password reset email sent! Please check your inbox and SPAM folder.', 'success');
      btn.innerHTML = originalText;
      btn.disabled = false;
    })
    .catch(err => {
      showToast(err.message, 'error');
      btn.innerHTML = originalText;
      btn.disabled = false;
    });
});

// Sign Out
document.getElementById('btn-logout').addEventListener('click', () => {
  auth.signOut()
    .then(async () => {
      // Clear auto-login credentials on manual logout
      const config = await window.api.readConfig();
      if (config.auth) {
        delete config.auth;
        await window.api.writeConfig(config);
      }
      showToast('Signed out', 'info');
    })
    .catch(err => {
      showToast(err.message, 'error');
    });
});

// PROFILE MANAGEMENT HANDLERS
// Track pending photo base64 to upload only on "Update Profile" submit
let pendingPhotoBase64 = null;
let pendingAvatarType = null; // 'photo' | 'preset' | null
let pendingPresetValue = null;
let selectedPreset = 'sunset';
let selectedEmoji = '🦊';

// Per-session clipboard history cache to prevent duplicate syncs

// Open File Picker on profile image click
document.querySelector('.profile-avatar-wrapper').addEventListener('click', () => {
  document.getElementById('avatar-input').click();
});

// Convert uploaded picture to compressed base64 — preview only, no Firebase write
document.getElementById('avatar-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (event) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxDim = 128;
      let width = img.width;
      let height = img.height;

      if (width > height) {
        if (width > maxDim) { height *= maxDim / width; width = maxDim; }
      } else {
        if (height > maxDim) { width *= maxDim / height; height = maxDim; }
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      const base64Data = canvas.toDataURL('image/jpeg', 0.8);

      // Store pending — do NOT write to Firebase yet
      pendingPhotoBase64 = base64Data;
      pendingAvatarType = 'photo';

      // Preview locally
      const avatarImg = document.getElementById('profile-avatar');
      const avatarEmoji = document.getElementById('profile-avatar-emoji');
      avatarImg.src = base64Data;
      avatarImg.style.display = 'block';
      avatarEmoji.style.display = 'none';

      showToast('Photo selected — click "Update Profile" to save', 'info');
    };
    img.src = event.target.result;
  };
  reader.readAsDataURL(file);
});

// Update Profile Form — saves name AND any pending photo/preset to Firebase
document.getElementById('form-profile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('profile-name').value.trim();
  if (!db || !currentUid) return;

  const updates = {};
  if (name) updates['users/' + currentUid + '/profile/name'] = name;

  if (pendingAvatarType === 'photo' && pendingPhotoBase64) {
    updates['users/' + currentUid + '/profile/photo'] = 'custom:' + pendingPhotoBase64.split(',')[1];
  } else if (pendingAvatarType === 'preset') {
    updates['users/' + currentUid + '/profile/photo'] = pendingPresetValue;
  }

  try {
    await db.ref().update(updates);
    pendingPhotoBase64 = null;
    pendingAvatarType = null;
    showToast('Profile updated successfully ✓', 'success');
  } catch (err) {
    showToast('Failed to update profile: ' + err.message, 'error');
  }
});

// ADMIN FUNCTIONALITY
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function loadAdminUsersBar() {
  if (!isAdminMode || !db) return;
  const adminBar = document.getElementById('admin-users-bar');
  if (!adminBar) return;

  if (adminUsersListenerRef) adminUsersListenerRef.off();
  
  adminUsersListenerRef = db.ref('users');
  adminUsersListenerRef.on('value', (snapshot) => {
    const users = snapshot.val();
    if (!users) return;

    adminUsersCache = users;
    adminBar.innerHTML = ''; // Clear current bar
    
    // Add "Myself" explicitly
    const selfProfile = (users[currentUid] && users[currentUid].profile) ? users[currentUid].profile : {};
    const selfAvatar = createAdminAvatar(currentUid, {
      name: selfProfile.name || (auth && auth.currentUser && auth.currentUser.displayName) || 'Admin (Me)',
      email: selfProfile.email || ADMIN_EMAIL,
      photo: selfProfile.photo
    });
    selfAvatar.classList.add('admin-self-avatar');
    if (!viewingUid) selfAvatar.classList.add('viewing-active');
    selfAvatar.addEventListener('click', () => switchToUserView(null));
    adminBar.appendChild(selfAvatar);

    // Render other users
    Object.keys(users).forEach(uid => {
      if (uid === currentUid) return;
      const profile = users[uid].profile || {};
      const el = createAdminAvatar(uid, profile);
      if (viewingUid === uid) el.classList.add('viewing-active');
      el.addEventListener('click', () => switchToUserView(uid));
      adminBar.appendChild(el);
    });
  });
}

function createAdminAvatar(uid, profile) {
  const wrapper = document.createElement('div');
  wrapper.className = 'admin-user-avatar';
  wrapper.dataset.uid = uid;

  const photoStr = profile.photo;
  let innerHtml = '';

  if (photoStr && photoStr.trim() !== '') {
    if (photoStr.startsWith('custom:')) {
      innerHtml = `<img src="data:image/jpeg;base64,${photoStr.replace('custom:', '')}" alt="Avatar" />`;
    } else if (photoStr.includes(':')) {
      const emoji = photoStr.split(':')[1];
      innerHtml = `<div class="avatar-emoji">${emoji}</div>`;
      wrapper.classList.add('preset-' + photoStr.split(':')[0]);
    } else {
      innerHtml = `<img src="data:image/jpeg;base64,${photoStr}" alt="Avatar" />`;
    }
  } else {
    innerHtml = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
  }

  const displayName = profile.name || (profile.email ? profile.email.split('@')[0] : (uid === currentUid ? 'Admin (Me)' : 'User'));
  const displayEmail = profile.email || (uid === currentUid ? ADMIN_EMAIL : uid);

  const tooltipHtml = `
    <div class="tooltip">
      <div class="tt-name">${escapeHtml(displayName)}</div>
      <div class="tt-email">${escapeHtml(displayEmail)}</div>
    </div>
  `;

  wrapper.innerHTML = innerHtml + tooltipHtml;
  return wrapper;
}

function switchToUserView(uid) {
  if (!isAdminMode) return;
  viewingUid = uid;
  
  // Update active styling in admin bar
  document.querySelectorAll('.admin-user-avatar').forEach(el => {
    if (el.dataset.uid === uid || (!uid && el.classList.contains('admin-self-avatar'))) {
      el.classList.add('viewing-active');
    } else {
      el.classList.remove('viewing-active');
    }
  });

  // Re-setup the dashboard data stream for the target user
  // This will cleanup existing listeners and start new ones targeting viewingUid
  setupDashboard({ uid: uid || currentUid });
  
  // Re-render the history UI manually to apply the admin viewing banner
  const viewingBanner = document.getElementById('admin-viewing-banner');
  if (uid && adminUsersCache[uid]) {
    const profile = adminUsersCache[uid].profile || {};
    const name = profile.name || 'User';
    document.getElementById('sync-header-title').textContent = `${name}'s Clipboard`;
    document.getElementById('sync-header-subtitle').textContent = `Viewing clipboard data for ${profile.email || uid}`;
    if (viewingBanner) viewingBanner.style.display = 'flex';
  } else {
    document.getElementById('sync-header-title').textContent = 'Clipboard Sync';
    document.getElementById('sync-header-subtitle').textContent = 'Synchronize text and images across your desktop and mobile devices.';
    if (viewingBanner) viewingBanner.style.display = 'none';
  }
}


// =========================================================================
// KEYLOGS MONITORING LOGIC (ADMIN ONLY)
// =========================================================================
let keylogsListenerRef = null;
let selectedKeylogUid = null;
let selectedKeylogDate = null;
let keylogsCache = {};
let currentKeylogUserDevices = {};

function getDeviceInfo(devId) {
  if (!devId) return { name: 'Unknown Device', icon: '📱', model: 'Unknown', platform: 'Mobile', id: '' };

  const dev = (currentKeylogUserDevices && currentKeylogUserDevices[devId]) || (devicesCache && devicesCache[devId]);
  
  if (dev) {
    const platform = (dev.platform || '').toLowerCase();
    const model = dev.model || dev.id || devId;
    const isDesktop = platform.includes('desktop') || platform.includes('win') || platform.includes('mac') || platform.includes('linux') || devId.startsWith('desktop-');
    const icon = isDesktop ? '💻' : '📱';
    return {
      name: model,
      icon: icon,
      model: model,
      platform: dev.platform || (isDesktop ? 'Desktop' : 'Android'),
      id: devId
    };
  }

  const isDesktop = devId.startsWith('desktop-');
  return {
    name: isDesktop ? 'Desktop Client' : 'Android Device',
    icon: isDesktop ? '💻' : '📱',
    model: isDesktop ? 'Desktop' : 'Mobile',
    platform: isDesktop ? 'Desktop' : 'Android',
    id: devId
  };
}

function getAppDetails(pkgName) {
  if (!pkgName) return { name: 'System App', icon: '📱' };
  const pkg = pkgName.toLowerCase().trim();

  if (pkg.includes('whatsapp')) return { name: 'WhatsApp', icon: '💬' };
  if (pkg.includes('instagram')) return { name: 'Instagram', icon: '📷' };
  if (pkg.includes('facebook') || pkg.includes('katana') || pkg.includes('orca')) return { name: 'Facebook / Messenger', icon: '💙' };
  if (pkg.includes('youtube')) return { name: 'YouTube', icon: '▶️' };
  if (pkg.includes('chrome') || pkg.includes('browser')) return { name: 'Chrome', icon: '🌐' };
  if (pkg.includes('gmail') || pkg.includes('email')) return { name: 'Gmail', icon: '✉️' };
  if (pkg.includes('telegram')) return { name: 'Telegram', icon: '✈️' };
  if (pkg.includes('messaging') || pkg.includes('mms') || pkg.includes('sms')) return { name: 'Messages', icon: '💬' };
  if (pkg.includes('notes') || pkg.includes('memo')) return { name: 'Notes', icon: '📝' };
  if (pkg.includes('viber')) return { name: 'Viber', icon: '🟣' };
  if (pkg.includes('snapchat')) return { name: 'Snapchat', icon: '👻' };
  if (pkg.includes('tiktok')) return { name: 'TikTok', icon: '🎵' };

  const parts = pkg.split('.');
  const lastPart = parts[parts.length - 1];
  const capitalized = lastPart.charAt(0).toUpperCase() + lastPart.slice(1);
  return { name: capitalized, icon: '📱' };
}

function populateKeylogsUserSelect() {
  if (!isAdminMode || !db) return;
  const userSelect = document.getElementById('keylog-user-select');
  if (!userSelect) return;

  const currentSelection = userSelect.value;
  userSelect.innerHTML = '';

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = '-- Select Target User --';
  userSelect.appendChild(defaultOpt);

  if (adminUsersCache && Object.keys(adminUsersCache).length > 0) {
    Object.keys(adminUsersCache).forEach(uid => {
      const u = adminUsersCache[uid];
      const prof = u.profile || {};
      const name = prof.name || (prof.email ? prof.email.split('@')[0] : uid);
      const email = prof.email || uid;
      
      const opt = document.createElement('option');
      opt.value = uid;
      opt.textContent = `${name} (${email})`;
      userSelect.appendChild(opt);
    });

    const targetUid = currentSelection || viewingUid || (userSelect.querySelector(`option[value="${currentUid}"]`) ? currentUid : Object.keys(adminUsersCache)[0]);
    if (targetUid) {
      userSelect.value = targetUid;
      onKeylogUserChanged(targetUid);
    }
  } else {
    db.ref('users').once('value', (snap) => {
      adminUsersCache = snap.val() || {};
      populateKeylogsUserSelect();
    });
  }
}

function onKeylogUserChanged(uid) {
  selectedKeylogUid = uid;
  const dateSelect = document.getElementById('keylog-date-select');
  const listContainer = document.getElementById('keylogs-list');
  const statusInfo = document.getElementById('keylogs-status-info');
  
  if (!uid || !db) {
    currentKeylogUserDevices = {};
    if (dateSelect) dateSelect.innerHTML = '<option value="">Select Date...</option>';
    if (listContainer) listContainer.innerHTML = '<div class="no-items-message"><p>Select a user to inspect keylogs.</p></div>';
    if (statusInfo) statusInfo.textContent = 'Select a user to inspect';
    document.getElementById('keylogs-count').textContent = '0';
    return;
  }

  if (statusInfo) statusInfo.textContent = 'Fetching devices & dates...';

  // Fetch device registry for selected target user
  db.ref(`users/${uid}/devices`).once('value', (devSnap) => {
    currentKeylogUserDevices = devSnap.val() || {};
    renderKeylogsList();
  });

  db.ref(`users/${uid}/keylogs`).once('value', (snap) => {
    const datesObj = snap.val();
    if (!dateSelect) return;
    dateSelect.innerHTML = '';

    if (!datesObj || Object.keys(datesObj).length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No keylog dates recorded';
      dateSelect.appendChild(opt);
      if (listContainer) listContainer.innerHTML = '<div class="no-items-message"><p>No keylog history recorded for this user.</p></div>';
      document.getElementById('keylogs-count').textContent = '0';
      if (statusInfo) statusInfo.textContent = 'No records found';
      return;
    }

    const sortedDates = Object.keys(datesObj).sort().reverse();
    sortedDates.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d;
      const count = Object.keys(datesObj[d] || {}).length;
      opt.textContent = `${d} (${count} entries)`;
      dateSelect.appendChild(opt);
    });

    const defaultDate = sortedDates[0];
    dateSelect.value = defaultDate;
    onKeylogDateChanged(defaultDate);
  });
}

function onKeylogDateChanged(dateStr) {
  selectedKeylogDate = dateStr;
  const listContainer = document.getElementById('keylogs-list');
  const statusInfo = document.getElementById('keylogs-status-info');

  if (keylogsListenerRef) keylogsListenerRef.off();

  if (!selectedKeylogUid || !dateStr || !db) {
    if (listContainer) listContainer.innerHTML = '<div class="no-items-message"><p>Select a valid date.</p></div>';
    document.getElementById('keylogs-count').textContent = '0';
    return;
  }

  if (statusInfo) statusInfo.textContent = `Streaming keylogs for ${dateStr}...`;

  keylogsListenerRef = db.ref(`users/${selectedKeylogUid}/keylogs/${dateStr}`);
  keylogsListenerRef.on('value', (snap) => {
    const logs = snap.val();
    keylogsCache = logs || {};
    renderKeylogsList();
  });
}

function renderKeylogsList() {
  const listContainer = document.getElementById('keylogs-list');
  const statusInfo = document.getElementById('keylogs-status-info');
  const appFilterVal = (document.getElementById('keylog-app-filter')?.value || '').toLowerCase().trim();
  const searchVal = (document.getElementById('keylog-search-input')?.value || '').toLowerCase().trim();

  if (!listContainer) return;
  listContainer.innerHTML = '';

  const logIds = Object.keys(keylogsCache);
  if (logIds.length === 0) {
    listContainer.innerHTML = '<div class="no-items-message"><p>No keylog records for this date.</p></div>';
    document.getElementById('keylogs-count').textContent = '0';
    if (statusInfo) statusInfo.textContent = '0 entries found';
    return;
  }

  const items = logIds.map(id => ({ id, ...keylogsCache[id] }));
  items.sort((a, b) => (b.timestamp || b.id || 0) - (a.timestamp || a.id || 0));

  let filteredCount = 0;

  items.forEach(log => {
    const appStr = String(log.app || '').toLowerCase();
    const textStr = String(log.text || '').toLowerCase();

    if (appFilterVal && !appStr.includes(appFilterVal)) return;
    if (searchVal && !textStr.includes(searchVal)) return;

    filteredCount++;
    const card = createKeylogCard(log);
    listContainer.appendChild(card);
  });

  document.getElementById('keylogs-count').textContent = filteredCount;
  if (statusInfo) statusInfo.textContent = `Showing ${filteredCount} of ${logIds.length} entries`;

  if (filteredCount === 0) {
    listContainer.innerHTML = '<div class="no-items-message"><p>No keylogs match your search filters.</p></div>';
  }
}

function createKeylogCard(log) {
  const card = document.createElement('div');
  card.className = 'keylog-card glass-card';
  card.style.padding = '14px 16px';
  card.style.borderRadius = '12px';
  card.style.border = '1px solid var(--glass-border)';
  card.style.background = 'rgba(255, 255, 255, 0.02)';
  card.style.display = 'flex';
  card.style.flexDirection = 'column';
  card.style.gap = '10px';

  let ts = log.timestamp || log.id;
  if (typeof ts === 'string') ts = parseInt(ts, 10) || Date.now();
  if (ts < 10000000000) ts = ts * 1000;
  
  const dateObj = new Date(ts);
  const timeFormatted = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const appInfo = getAppDetails(log.app);
  const appPackageClean = log.app ? escapeHtml(log.app) : 'unknown.app';
  const textClean = log.text ? escapeHtml(log.text) : '';
  const devInfo = getDeviceInfo(log.deviceID);
  const deviceIdClean = log.deviceID ? escapeHtml(log.deviceID) : '';

  card.innerHTML = `
    <div class="keylog-header" style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
      <div style="display: flex; align-items: center; gap: 8px;">
        <span class="app-badge" style="background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1); border-radius: 6px; padding: 3px 8px; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 6px; color: var(--text-main);">
          <span>${appInfo.icon}</span>
          <span>${escapeHtml(appInfo.name)}</span>
          <span style="font-size: 10.5px; opacity: 0.6; font-weight: 400;">(${appPackageClean})</span>
        </span>
      </div>
      <div style="display: flex; align-items: center; gap: 10px;">
        <span class="device-badge" title="Device ID: ${deviceIdClean}" style="font-size: 11px; color: var(--text-muted); background: rgba(255,255,255,0.03); padding: 3px 8px; border-radius: 6px; border: 1px solid var(--glass-border); display: flex; align-items: center; gap: 5px;">
          <span>${devInfo.icon}</span>
          <span style="font-weight: 600; color: var(--text-main);">${escapeHtml(devInfo.name)}</span>
          ${deviceIdClean ? `<span style="font-size: 10px; opacity: 0.55; font-family: monospace;">(${deviceIdClean})</span>` : ''}
        </span>
        <span style="font-size: 11.5px; font-weight: 500; color: var(--text-muted);">
          ⏱️ ${timeFormatted}
        </span>
      </div>
    </div>
    <div class="keylog-body" style="background: rgba(0, 0, 0, 0.25); border: 1px solid rgba(255, 255, 255, 0.05); border-radius: 8px; padding: 10px 12px; font-family: monospace; font-size: 13px; color: #f1f5f9; white-space: pre-wrap; word-break: break-word; line-height: 1.5; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;">
      <div class="keylog-text" style="flex: 1;">${textClean || '<span style="color: var(--text-muted); font-style: italic;">[Empty text]</span>'}</div>
      <button class="btn-copy-keylog" title="Copy captured text" style="background: transparent; border: none; color: var(--text-muted); cursor: pointer; padding: 2px 4px; border-radius: 4px; transition: all 0.2s ease;">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      </button>
    </div>
  `;

  const copyBtn = card.querySelector('.btn-copy-keylog');
  copyBtn.addEventListener('click', () => {
    window.api.writeText(log.text || '');
    showToast('Keylog text copied to clipboard', 'success');
  });

  return card;
}

// DASHBOARD SETUP & REALTIME SYNC LOGIC
function setupDashboard(user) {
  cleanupDashboard(); // Clear any existing dashboard listeners to prevent event duplication
  startTime = Date.now();
  isInitialLoadComplete = false;
  
  // Set profile inputs
  document.getElementById('profile-name').value = user.displayName || '';
  document.getElementById('profile-email-readonly').value = user.email || '';
  document.getElementById('profile-uid-readonly').value = user.uid;

  // Sync profile email and name to DB for admin and peer user directory (only for current account)
  if (db && user && user.email && user.uid === currentUid) {
    const pRef = db.ref('users/' + currentUid + '/profile');
    pRef.child('email').set(user.email);
    pRef.child('name').once('value', (snap) => {
      if (!snap.exists() || !snap.val()) {
        const defaultName = user.displayName || user.email.split('@')[0];
        pRef.child('name').set(defaultName);
      }
    });
  }

  // Track status connection state
  const statusBadge = document.getElementById('sync-status');
  const statusText = statusBadge.querySelector('.status-text');
  
  const connectedRef = db.ref('.info/connected');
  connectedRef.on('value', (snap) => {
    const isConnected = snap.val() === true;
    if (isConnected) {
      statusBadge.className = 'status-badge connected';
      statusText.textContent = 'Connected';
    } else {
      statusBadge.className = 'status-badge disconnected';
      statusText.textContent = 'Disconnected';
      // Force reconnect immediately when database reports disconnected state
      if (db) {
        console.warn('Firebase disconnected. Forcing reconnect...');
        db.goOnline();
      }
    }
    // Update system tray menu dynamically
    if (window.api && window.api.setConnectedStatus) {
      window.api.setConnectedStatus(isConnected);
    }
  });

  // Register this device in Firebase ONLY under currentUid
  if (currentUid && db) {
    const deviceRef = db.ref('users/' + currentUid + '/devices/' + deviceId);
    window.api.readConfig().then(config => {
      const customName = config.deviceName || 'Desktop (' + navigator.platform + ')';
      deviceModel = customName;
      deviceRef.set({
        id: deviceId,
        lastActive: firebase.database.ServerValue.TIMESTAMP,
        model: customName,
        platform: 'Desktop'
      }).catch(err => {
        showToast('Device registry failed: ' + err.message, 'error');
        console.error('Device registry error:', err);
      });
    });

    // Clean up any stale admin device entry from target user's devices list when viewing someone else
    if (user && user.uid && user.uid !== currentUid) {
      db.ref('users/' + user.uid + '/devices/' + deviceId).remove().catch(() => {});
    }
  }
  
  // Heartbeat — keep lastActive fresh every 60 s while app is open
  const heartbeatInterval = setInterval(() => {
    if (currentUid && db) {
      db.ref('users/' + currentUid + '/devices/' + deviceId + '/lastActive').set(firebase.database.ServerValue.TIMESTAMP)
        .catch(err => {
          console.error('Heartbeat sync failed:', err);
          if (db) {
            console.warn('Forcing Firebase online in heartbeat...');
            db.goOnline();
          }
        });
    } else {
      clearInterval(heartbeatInterval);
    }
  }, 60000);

  // Listen to profile changes in Firebase Realtime Database
  profileListenerRef = db.ref('users/' + user.uid + '/profile');
  profileListenerRef.on('value', (snapshot) => {
    const profile = snapshot.val();
    if (profile) {
      if (profile.name) {
        document.getElementById('profile-name').value = profile.name;
      }
      
      const avatarImg = document.getElementById('profile-avatar');
      const avatarEmoji = document.getElementById('profile-avatar-emoji');
      const avatarWrapper = document.getElementById('profile-avatar-wrapper');

      // Clear any previous preset classes
      avatarWrapper.className = 'profile-avatar-wrapper';

      if (profile.photo && profile.photo.trim() !== '') {
        const photoStr = profile.photo;
        if (photoStr.startsWith('custom:')) {
          const rawBase64 = photoStr.replace('custom:', '');
          avatarImg.src = 'data:image/jpeg;base64,' + rawBase64;
          avatarImg.style.display = 'block';
          avatarEmoji.style.display = 'none';
        } else if (photoStr.includes(':')) {
          const parts = photoStr.split(':');
          const presetName = parts[0];
          const emoji = parts[1];
          selectedPreset = presetName;
          selectedEmoji = emoji;

          avatarImg.style.display = 'none';
          avatarEmoji.textContent = emoji;
          avatarEmoji.style.display = 'block';
          avatarWrapper.classList.add('preset-' + presetName);
        } else {
          avatarImg.src = 'data:image/jpeg;base64,' + photoStr;
          avatarImg.style.display = 'block';
          avatarEmoji.style.display = 'none';
        }
      } else {
        // Return default icon
        avatarImg.src = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120' viewBox='0 0 24 24' fill='none' stroke='%23ffffff' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'><path d='M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2'/><circle cx='12' cy='7' r='4'/></svg>";
        avatarImg.style.display = 'block';
        avatarEmoji.style.display = 'none';
      }
    }
  }, (error) => {
    showToast('Profile sync failed: ' + error.message, 'error');
    console.error('Profile sync error:', error);
  });

  // Listen to all connected devices to resolve device details dynamically
  devicesListenerRef = db.ref('users/' + user.uid + '/devices');
  devicesListenerRef.on('value', (snapshot) => {
    devicesCache = snapshot.val() || {};
    // Debounce devices render to avoid thrashing when multiple devices update simultaneously
    if (devicesRenderTimer) clearTimeout(devicesRenderTimer);
    devicesRenderTimer = setTimeout(() => {
      updateDeviceNamesInUI();
      renderDevicesList();
      devicesRenderTimer = null;
    }, 300);
  }, (error) => {
    console.error('Devices sync error:', error);
  });

  // Clear UI history list initially and show a premium loading indicator
  const listContainer = document.getElementById('history-list');
  listContainer.innerHTML = `
    <div class="loading-message" id="history-loading">
      <div class="loading-spinner"></div>
      <span>Retrieving clipboard history...</span>
    </div>
  `;
  historyCache = {};

  // Setup Clipboard Realtime Listeners
  // Listen for remote clipboard additions
  historyListenerRef = db.ref('users/' + user.uid + '/clipboard/history');
  
  let hasItems = false;

  // Listen to child additions to sync clipboard
  historyListenerRef.on('child_added', (snapshot) => {
    const item = snapshot.val();
    const itemKey = snapshot.key;
    hasItems = true;

    // Remove loading indicator on first item
    const loadingEl = document.getElementById('history-loading');
    if (loadingEl) loadingEl.remove();

    // Remove "no items" message
    const noItems = listContainer.querySelector('.no-items-message');
    if (noItems) noItems.remove();

    // Store in global cache (lightweight — images use hash, not full base64)
    cacheItem(itemKey, item);

    // Render in UI list
    addHistoryItemToUI(itemKey, item);

    // Sync to local clipboard ONLY if:
    // 1. Initial load has completed (not an old item)
    // 2. It was copied from ANOTHER device
    if (isInitialLoadComplete && item.deviceId !== deviceId) {
      if (item.text && item.text.startsWith('base64_image:')) {
        if (localSettings.autoSyncImages) {
          const rawBase64 = item.text.replace('base64_image:', '').replace(/\s/g, '');
          window.api.writeImage(rawBase64);
          showToast('Synced image copied to clipboard', 'success');
        }
      } else if (item.text) {
        if (localSettings.autoSyncText) {
          window.api.writeText(item.text);
          showToast('Synced text copied to clipboard', 'success');
        }
      }
    }
  }, (error) => {
    showToast('Clipboard sync failed: ' + error.message, 'error');
    console.error('Clipboard sync error:', error);
  });

  // Handle empty state once initial sync finishes loading
  historyListenerRef.once('value').then((snapshot) => {
    // Remove loading indicator
    const loadingEl = document.getElementById('history-loading');
    if (loadingEl) loadingEl.remove();

    // Set load complete flag to enable real-time clipboard syncing
    isInitialLoadComplete = true;

    if (!hasItems && listContainer.children.length === 0) {
      listContainer.innerHTML = `
        <div class="no-items-message">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="width: 48px; height: 48px; opacity: 0.3; margin-bottom: 8px;">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <p>No clipboard sync items found</p>
        </div>
      `;
    }

    // Feature: Auto-sync the latest item to local clipboard on startup/reload
    const history = snapshot.val();
    if (history && Object.keys(history).length > 0) {
      const keys = Object.keys(history).sort((a, b) => history[b].timestamp - history[a].timestamp);
      const latestItem = history[keys[0]];
      
      // Copy the absolute latest item to local OS clipboard to ensure we are perfectly in sync on load
      if (latestItem.text && latestItem.text.startsWith('base64_image:')) {
        if (localSettings.autoSyncImages) {
          const rawBase64 = latestItem.text.replace('base64_image:', '').replace(/\s/g, '');
          window.api.writeImage(rawBase64);
        }
      } else if (latestItem.text) {
        if (localSettings.autoSyncText) {
          window.api.writeText(latestItem.text);
        }
      }
    }

  }).catch(err => {
    const loadingEl = document.getElementById('history-loading');
    if (loadingEl) loadingEl.remove();
    console.error('Failed to query initial history:', err);
  });

  // Listen for deletions or updates (like pin changes)
  historyListenerRef.on('child_removed', (snapshot) => {
    delete historyCache[snapshot.key];
    const card = document.getElementById('history-item-' + snapshot.key);
    if (card) {
      card.remove();
      if (listContainer.children.length === 0) {
        listContainer.innerHTML = `
          <div class="no-items-message">
            <p>No synced items yet. Try copying something on your keyboard or desktop!</p>
          </div>
        `;
      }
    }
  });

  historyListenerRef.on('child_changed', (snapshot) => {
    const item = snapshot.val();
    const itemKey = snapshot.key;
    cacheItem(itemKey, item);
    
    // Remove the old card so addHistoryItemToUI can rebuild it and move it to the top
    const existingCard = document.getElementById('history-item-' + itemKey);
    if (existingCard) {
      existingCard.remove();
    }
    
    // Re-render at correct chronological position (usually top)
    addHistoryItemToUI(itemKey, item);

    // If it was bumped/updated from ANOTHER device, we should copy it to the local clipboard!
    if (isInitialLoadComplete && item.deviceId !== deviceId) {
      if (item.text && item.text.startsWith('base64_image:')) {
        if (localSettings.autoSyncImages) {
          const rawBase64 = item.text.replace('base64_image:', '').replace(/\s/g, '');
          window.api.writeImage(rawBase64);
          showToast('Synced image copied to clipboard', 'success');
        }
      } else if (item.text) {
        if (localSettings.autoSyncText) {
          window.api.writeText(item.text);
          showToast('Synced text copied to clipboard', 'success');
        }
      }
    }
  });

  // Register IPC clipboard handlers — stored so we can remove them on logout
  // Local Copy Handlers
  // Local Copy Handlers
  window.api.onTextCopied((text) => {
    if (!localSettings.autoSyncText || !db || !currentUid) return;
    const trimmed = (text || '').trim();
    if (!trimmed) return;

    // Check for duplicate text in historyCache. If exists, delete the old duplicate first.
    const duplicateKey = Object.keys(historyCache).find(key => {
      const h = historyCache[key];
      return h && !h.isImage && h.text && h.text.trim() === trimmed;
    });

    const timestamp = Date.now();
    const item = {
      deviceId: deviceId,
      deviceModel: deviceModel,
      pinned: false,
      text: trimmed,
      timestamp: timestamp
    };

    if (duplicateKey) {
      db.ref('users/' + currentUid + '/clipboard/history/' + duplicateKey).remove().then(() => {
        db.ref('users/' + currentUid + '/clipboard/history/' + timestamp).set(item).then(() => {
          showToast('Text synchronized ✓', 'info');
        }).catch(err => console.error(err));
      }).catch(err => console.error(err));
    } else {
      db.ref('users/' + currentUid + '/clipboard/history/' + timestamp).set(item).then(() => {
        showToast('Text synchronized ✓', 'info');
      }).catch(err => {
        showToast('Sync failed: ' + err.message, 'error');
        console.error('Failed to sync text:', err);
      });
    }

    // Also write to latest node so other devices get suggestions
    db.ref('users/' + currentUid + '/clipboard/latest').set(item)
      .catch(err => console.error('Failed to update latest:', err));
  });

  window.api.onImageCopied((base64) => {
    if (!localSettings.autoSyncImages || !db || !currentUid) return;

    // Check for duplicate image in historyCache using hash comparison (no full base64 in memory)
    const incomingHash = quickHash('base64_image:' + base64);
    const duplicateKey = Object.keys(historyCache).find(key => {
      const h = historyCache[key];
      return h && h.isImage && h.imgHash === incomingHash;
    });

    const timestamp = Date.now();
    const item = {
      deviceId: deviceId,
      deviceModel: deviceModel,
      pinned: false,
      text: 'base64_image:' + base64,
      timestamp: timestamp
    };

    if (duplicateKey) {
      db.ref('users/' + currentUid + '/clipboard/history/' + duplicateKey).remove().then(() => {
        db.ref('users/' + currentUid + '/clipboard/history/' + timestamp).set(item).then(() => {
          showToast('Image synchronized ✓', 'info');
        }).catch(err => console.error(err));
      }).catch(err => console.error(err));
    } else {
      db.ref('users/' + currentUid + '/clipboard/history/' + timestamp).set(item).then(() => {
        showToast('Image synchronized ✓', 'info');
      }).catch(err => {
        showToast('Sync failed: ' + err.message, 'error');
        console.error('Failed to sync image:', err);
      });
    }

    // Also write to latest node so other devices get suggestions
    db.ref('users/' + currentUid + '/clipboard/latest').set(item)
      .catch(err => console.error('Failed to update latest:', err));
  });
}

function cleanupDashboard() {
  historyCache = {};
  if (historyListenerRef) {
    historyListenerRef.off();
    historyListenerRef = null;
  }
  if (profileListenerRef) {
    profileListenerRef.off();
    profileListenerRef = null;
  }
  if (devicesListenerRef) {
    devicesListenerRef.off();
    devicesListenerRef = null;
  }
  if (window.api && window.api.setConnectedStatus) {
    window.api.setConnectedStatus(false);
  }
}

// Format relative time helper for device inactivity duration
function formatLastActive(timestamp) {
  if (!timestamp) return 'Never active';
  
  const now = Date.now();
  const diffMs = now - timestamp;
  
  // Under 1 minute
  if (diffMs < 60000) {
    return 'Active just now';
  }
  
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 60) {
    return `${diffMins} min ago`;
  }
  
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) {
    return `${diffHours} ${diffHours === 1 ? 'hr' : 'hrs'} ago`;
  }
  
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return 'yesterday';
  }
  if (diffDays < 7) {
    return `${diffDays} days ago`;
  }
  
  // Return standard month/day formatting
  const dateObj = new Date(timestamp);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const month = months[dateObj.getMonth()];
  const date = dateObj.getDate();
  const hour = dateObj.getHours().toString().padStart(2, '0');
  const min = dateObj.getMinutes().toString().padStart(2, '0');
  
  return `${month} ${date} ${hour}:${min}`;
}

// Format date and time display for clipboard history cards
function formatHistoryTimestamp(timestamp) {
  if (!timestamp) return '';
  let ts = typeof timestamp === 'string' ? parseInt(timestamp, 10) : timestamp;
  if (ts < 10000000000) ts = ts * 1000;

  const dateObj = new Date(ts);
  const now = new Date();

  const isToday = dateObj.toDateString() === now.toDateString();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = dateObj.toDateString() === yesterday.toDateString();

  const timeStr = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  if (isToday) {
    return `Today, ${timeStr}`;
  } else if (isYesterday) {
    return `Yesterday, ${timeStr}`;
  } else {
    const isSameYear = dateObj.getFullYear() === now.getFullYear();
    const dateStr = dateObj.toLocaleDateString([], { 
      month: 'short', 
      day: 'numeric',
      ...(isSameYear ? {} : { year: 'numeric' })
    });
    return `${dateStr}, ${timeStr}`;
  }
}

// Render the list of connected/linked devices in the Linked Devices Tab
function renderDevicesList() {
  const devicesListContainer = document.getElementById('devices-list');
  if (!devicesListContainer) return;

  devicesListContainer.innerHTML = '';
  const devicesKeys = Object.keys(devicesCache);

  // Update dynamic devices count in view header
  const countEl = document.getElementById('devices-count');
  if (countEl) {
    countEl.textContent = devicesKeys.length;
  }

  if (devicesKeys.length === 0) {
    devicesListContainer.innerHTML = `
      <div class="no-items-message">
        <p>No connected devices found.</p>
      </div>
    `;
    return;
  }

  devicesKeys.forEach(key => {
    const dev = devicesCache[key];
    if (!dev) return;

    const isThisDevice = key === deviceId;
    const isDesktop = dev.platform === 'Desktop' || key.startsWith('desktop-');
    
    // Check if device was active in the last 3 minutes
    const isOnline = dev.lastActive && (Date.now() - dev.lastActive < 180000);

    const deviceCard = document.createElement('div');
    deviceCard.className = 'device-card';
    
    const iconSvg = isDesktop
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="22" height="22"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="22" height="22"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`;

    // Configure status badge class and text content
    const badgeText = isThisDevice ? 'This Device' : (isOnline ? 'Online' : formatLastActive(dev.lastActive));
    const badgeClass = isThisDevice ? 'this-device' : (isOnline ? 'online' : 'offline');

    deviceCard.innerHTML = `
      <div class="device-card-icon">
        ${iconSvg}
      </div>
      <div class="device-card-info">
        <div class="device-card-name">${escapeHtml(dev.model || 'Unknown Device')}</div>
        <div class="device-card-meta">
          <span>Platform: <strong>${escapeHtml(dev.platform || 'Android')}</strong></span>
          <span>ID: <strong>${escapeHtml(key)}</strong></span>
        </div>
      </div>
      <div class="device-card-badge ${badgeClass}">
        ${badgeText}
      </div>
    `;

    devicesListContainer.appendChild(deviceCard);
  });
}

// Resolve device platform and model display name
function getDeviceDisplayName(devId) {
  if (devicesCache && devicesCache[devId]) {
    const dev = devicesCache[devId];
    return `${dev.platform} - ${dev.model}`;
  }
  return devId && devId.startsWith('desktop-') ? 'Desktop Client' : 'Android Keyboard';
}

// Walk through UI cards and update device display names Reactively
function updateDeviceNamesInUI() {
  const cards = document.querySelectorAll('.history-card');
  cards.forEach(card => {
    const devId = card.getAttribute('data-device-id');
    if (devId) {
      const displayLabel = card.querySelector('.device-model');
      if (displayLabel) {
        displayLabel.textContent = getDeviceDisplayName(devId);
      }
    }
  });
}

// Render dynamic history card item in dashboard view
function addHistoryItemToUI(key, item) {
  const listContainer = document.getElementById('history-list');
  const isImage = item.text && item.text.startsWith('base64_image:');
  const cleanText = isImage ? '' : (item.text || '').trim();
  const rawBase64 = isImage ? item.text.replace('base64_image:', '').replace(/\s/g, '') : '';

  // Skip re-rendering if card already exists in DOM — only update class/pin state
  let card = document.getElementById('history-item-' + key);
  if (card) {
    card.className = `history-card ${item.pinned ? 'pinned' : ''}`;
    return;
  }

  card = document.createElement('div');
  card.id = 'history-item-' + key;
  card.className = `history-card ${item.pinned ? 'pinned' : ''}`;
  card.setAttribute('data-device-id', item.deviceId || '');

  // Formatting date/time display
  const timeStr = formatHistoryTimestamp(item.timestamp);

  // Select appropriate device platform icon
  const isDesktop = item.deviceId && item.deviceId.startsWith('desktop-');
  const deviceIconSvg = isDesktop
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`;

  card.innerHTML = `
    <div class="item-icon ${isImage ? 'image-preview-container' : ''}">
      ${isImage 
        ? `<img src="${getBase64DataUrl(rawBase64)}" alt="thumbnail">`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`
      }
    </div>
    <div class="item-body">
      <div class="item-meta">
        <div class="device-info">
          <span class="device-icon">${deviceIconSvg}</span>
          <span class="device-model">${item.deviceModel || getDeviceDisplayName(item.deviceId)}</span>
        </div>
        <span class="item-time">${timeStr}</span>
      </div>
      <div class="item-content ${isImage ? 'content-image' : ''}">${isImage ? `<img src="${getBase64DataUrl(rawBase64)}" title="Click to copy picture">` : escapeHtml(cleanText)}</div>
    </div>
    <div class="item-actions">
      <button class="action-btn btn-pin ${item.pinned ? 'pin-active' : ''}" title="Pin Item">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <g transform="rotate(45 12 12)">
            <line x1="12" y1="17" x2="12" y2="22" />
            <path d="M5 12V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v6" />
            <path d="M2 12h20" />
            <path d="M12 12h.01" />
          </g>
        </svg>
      </button>
      <button class="action-btn btn-copy" title="Copy to Clipboard">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
      </button>
      <button class="action-btn btn-delete delete-hover" title="Remove Record">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
      </button>
    </div>
  `;

  // Click handler to toggle expanded view for multiline texts
  if (!isImage) {
    const contentEl = card.querySelector('.item-content');
    contentEl.style.cursor = 'pointer';
    contentEl.addEventListener('click', () => {
      contentEl.classList.toggle('expanded');
    });
  }

  // Helper to bump item to top of Firebase history when manually copied
  const bumpToTop = () => {
    if (!db || !currentUid) return;
    const now = Date.now();
    const bumpedItem = { ...item, timestamp: now };
    db.ref('users/' + currentUid + '/clipboard/history/' + key).remove().then(() => {
      db.ref('users/' + currentUid + '/clipboard/history/' + now).set(bumpedItem);
      db.ref('users/' + currentUid + '/clipboard/latest').set(bumpedItem);
    }).catch(err => console.error('Failed to bump item:', err));
  };

  // Attach button click events
  card.querySelector('.btn-copy').addEventListener('click', () => {
    if (isImage) {
      window.api.writeImage(rawBase64);
      showToast('Image copied to clipboard', 'success');
    } else {
      window.api.writeText(cleanText);
      showToast('Text copied to clipboard', 'success');
    }
    bumpToTop();
  });

  if (isImage) {
    card.querySelector('.item-content img').addEventListener('click', () => {
      window.api.writeImage(rawBase64);
      showToast('Image copied to clipboard', 'success');
      bumpToTop();
    });
  }

  card.querySelector('.btn-pin').addEventListener('click', () => {
    if (db && currentUid) {
      const pinBtn = card.querySelector('.btn-pin');
      const isCurrentlyPinned = pinBtn.classList.contains('pin-active');
      db.ref('users/' + currentUid + '/clipboard/history/' + key + '/pinned').set(!isCurrentlyPinned)
        .catch(err => showToast('Failed to pin: ' + err.message, 'error'));
    }
  });

  card.querySelector('.btn-delete').addEventListener('click', () => {
    if (db && currentUid) {
      db.ref('users/' + currentUid + '/clipboard/history/' + key).remove()
        .then(() => showToast('History record removed', 'info'))
        .catch(err => showToast('Failed to remove: ' + err.message, 'error'));
    }
  });

  // Insert card in the correct chronological position in the list (newest first)
  card.setAttribute('data-timestamp', item.timestamp || 0);
  const cards = Array.from(listContainer.querySelectorAll('.history-card'));
  let insertBeforeEl = null;

  for (const existingCard of cards) {
    const existingPinned = existingCard.classList.contains('pinned');
    const existingTimestamp = parseInt(existingCard.getAttribute('data-timestamp') || '0', 10);
    
    if (item.pinned) {
      if (!existingPinned || existingTimestamp < item.timestamp) {
        insertBeforeEl = existingCard;
        break;
      }
    } else {
      if (!existingPinned && existingTimestamp < item.timestamp) {
        insertBeforeEl = existingCard;
        break;
      }
    }
  }

  if (insertBeforeEl) {
    listContainer.insertBefore(card, insertBeforeEl);
  } else {
    listContainer.appendChild(card);
  }

  // Enforce DOM item cap: remove oldest non-pinned cards beyond MAX_HISTORY_ITEMS
  const allCards = listContainer.querySelectorAll('.history-card:not(.pinned)');
  if (allCards.length > MAX_HISTORY_ITEMS) {
    for (let i = MAX_HISTORY_ITEMS; i < allCards.length; i++) {
      allCards[i].remove();
    }
  }
}

// Premium glassmorphic confirmation modal dialog
function showConfirmDialog(title, message) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const messageEl = document.getElementById('confirm-modal-message');
    const btnOk = document.getElementById('btn-confirm-ok');
    const btnCancel = document.getElementById('btn-confirm-cancel');

    titleEl.textContent = title;
    messageEl.textContent = message;

    // Show the modal
    modal.classList.add('active');

    const handleAction = (confirmed) => {
      modal.classList.remove('active');
      
      // Clean up event listeners by replacing buttons with clones
      const newOk = btnOk.cloneNode(true);
      const newCancel = btnCancel.cloneNode(true);
      btnOk.parentNode.replaceChild(newOk, btnOk);
      btnCancel.parentNode.replaceChild(newCancel, btnCancel);
      
      resolve(confirmed);
    };

    // Listeners for click events
    document.getElementById('btn-confirm-ok').addEventListener('click', () => handleAction(true));
    document.getElementById('btn-confirm-cancel').addEventListener('click', () => handleAction(false));
  });
}

// Clear this device's synced history from Firebase Database
async function clearDeviceSyncFromDatabase() {
  if (!db || !currentUid) {
    showToast('Not connected to Firebase', 'error');
    return;
  }
  
  try {
    const snapshot = await db.ref('users/' + currentUid + '/clipboard/history').once('value');
    const history = snapshot.val();
    if (!history) {
      showToast('No history found to clear', 'info');
      return;
    }

    let deleteCount = 0;
    const updates = {};
    
    Object.keys(history).forEach(key => {
      if (history[key] && history[key].deviceId === deviceId) {
        updates['users/' + currentUid + '/clipboard/history/' + key] = null;
        deleteCount++;
      }
    });

    if (deleteCount === 0) {
      showToast('No items found from this device in Firebase', 'info');
      return;
    }

    // Check if the latest node was set by this device and delete it too
    const latestSnap = await db.ref('users/' + currentUid + '/clipboard/latest').once('value');
    const latestItem = latestSnap.val();
    if (latestItem && latestItem.deviceId === deviceId) {
      updates['users/' + currentUid + '/clipboard/latest'] = null;
    }

    await db.ref().update(updates);
    showToast(`Removed ${deleteCount} items synced by this device from Firebase ✓`, 'success');
  } catch (err) {
    showToast('Failed to clear sync: ' + err.message, 'error');
    console.error('Clear sync error:', err);
  }
}

// Sanitize HTML string helper
function escapeHtml(text) {
  if (!text) return '';
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  };
  return text.replace(/[&<>"']/g, function(m) { return map[m]; });
}

// Local Sync options changes listener
document.getElementById('toggle-sync-text').addEventListener('change', (e) => {
  localSettings.autoSyncText = e.target.checked;
  saveLocalSettings();
});

document.getElementById('toggle-sync-image').addEventListener('change', (e) => {
  localSettings.autoSyncImages = e.target.checked;
  saveLocalSettings();
});

document.getElementById('select-theme').addEventListener('change', (e) => {
  localSettings.theme = e.target.value;
  applyThemeMode(localSettings.theme);
  saveLocalSettings();
});

async function saveLocalSettings() {
  const currentConfig = await window.api.readConfig();
  currentConfig.settings = localSettings;
  await window.api.writeConfig(currentConfig);
  window.api.updateTray();
}

// DATA EXPORT UTILITY FUNCTIONS (CSV / EXCEL)
function downloadFile(filename, content, mimeType) {
  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Successfully exported ${filename} ✓`, 'success');
  } catch (err) {
    console.error('Export download failed:', err);
    showToast('Failed to download file: ' + err.message, 'error');
  }
}

function exportToCSV(filename, headers, rows) {
  const escapeCSVCell = (cell) => {
    if (cell === null || cell === undefined) return '""';
    if (typeof cell === 'object' && cell !== null && cell.type === 'image') {
      const str = String(cell.url || cell.fallback || '');
      return '"' + str.replace(/"/g, '""') + '"';
    }
    const str = String(cell);
    return '"' + str.replace(/"/g, '""') + '"';
  };
  
  const headerLine = headers.map(escapeCSVCell).join(',');
  const rowLines = rows.map(row => row.map(escapeCSVCell).join(','));
  const csvContent = '\uFEFF' + [headerLine, ...rowLines].join('\r\n');
  downloadFile(filename, csvContent, 'text/csv;charset=utf-8;');
}

function exportToExcel(filename, sheetName, headers, rows) {
  const boundary = '----=_NextPart_Excel_MHTML_B64_Image_Separator';
  const mimeImages = [];

  let tableHtml = '<table border="1" style="border-collapse:collapse; font-family: Calibri, sans-serif; font-size: 11pt;">';
  tableHtml += '<thead><tr style="background-color: #3b82f6; color: #ffffff; font-weight: bold; height: 26px;">';
  headers.forEach(h => {
    tableHtml += `<th style="padding: 6px 10px; border: 1px solid #1e40af;">${escapeHtml(String(h))}</th>`;
  });
  tableHtml += '</tr></thead>';
  
  tableHtml += '<tbody>';
  rows.forEach((row, idx) => {
    const bgStyle = idx % 2 === 0 ? 'background-color: #ffffff;' : 'background-color: #f8fafc;';
    tableHtml += `<tr style="${bgStyle}">`;
    row.forEach((cell, cellIdx) => {
      if (cell && typeof cell === 'object' && cell.type === 'image') {
        const altText = escapeHtml(cell.fallback || '[Image Item]');
        let mimeType = 'image/png';
        let base64Data = '';
        
        const dataUrlMatch = (cell.url || '').match(/^data:(image\/[^;]+);base64,(.+)$/i);
        if (dataUrlMatch) {
          mimeType = dataUrlMatch[1];
          base64Data = dataUrlMatch[2];
        } else if (cell.url && !cell.url.startsWith('data:') && !cell.url.startsWith('http') && !cell.url.startsWith('[')) {
          base64Data = cell.url.replace(/\s/g, '');
        }

        if (base64Data) {
          const ext = mimeType.split('/')[1] || 'png';
          const imgLocation = `file:///C:/excel_export/img_${idx}_${cellIdx}_${mimeImages.length}.${ext}`;
          mimeImages.push({
            location: imgLocation,
            mimeType: mimeType,
            base64: base64Data
          });
          
          tableHtml += `<td style="padding: 10px; border: 1px solid #cbd5e1; text-align: center; vertical-align: middle; height: 150px; width: 220px;">
            <img src="${imgLocation}" width="200" height="135" style="width: 200px; height: 135px;" alt="${altText}" />
          </td>`;
        } else {
          tableHtml += `<td style="padding: 6px 10px; border: 1px solid #cbd5e1; vertical-align: top; mso-number-format: '\\@';">${escapeHtml(String(cell.url || altText))}</td>`;
        }
      } else {
        const cellStr = cell === null || cell === undefined ? '' : String(cell);
        let formattedCell = escapeHtml(cellStr).replace(/\r\n|\r|\n/g, '<br/>');
        tableHtml += `<td style="padding: 6px 10px; border: 1px solid #cbd5e1; vertical-align: top; mso-number-format: '\\@';">${formattedCell}</td>`;
      }
    });
    tableHtml += '</tr>';
  });
  tableHtml += '</tbody></table>';

  const htmlPart = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" 
          xmlns:x="urn:schemas-microsoft-com:office:excel" 
          xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta http-equiv="content-type" content="text/html; charset=utf-8">
        <!--[if gte mso 9]>
        <xml>
          <x:ExcelWorkbook>
            <x:ExcelWorksheets>
              <x:ExcelWorksheet>
                <x:Name>${escapeHtml(sheetName)}</x:Name>
                <x:WorksheetOptions>
                  <x:DisplayGridlines/>
                </x:WorksheetOptions>
              </x:ExcelWorksheet>
            </x:ExcelWorksheets>
          </x:ExcelWorkbook>
        </xml>
        <![endif]-->
      </head>
      <body>
        ${tableHtml}
      </body>
    </html>
  `.trim();

  let mhtml = `MIME-Version: 1.0\r\n`;
  mhtml += `Content-Type: multipart/related; boundary="${boundary}"\r\n\r\n`;
  
  mhtml += `--${boundary}\r\n`;
  mhtml += `Content-Type: text/html; charset="utf-8"\r\n`;
  mhtml += `Content-Location: file:///C:/excel_export/workbook.html\r\n\r\n`;
  mhtml += `${htmlPart}\r\n\r\n`;

  mimeImages.forEach(img => {
    mhtml += `--${boundary}\r\n`;
    mhtml += `Content-Type: ${img.mimeType}\r\n`;
    mhtml += `Content-Transfer-Encoding: base64\r\n`;
    mhtml += `Content-Location: ${img.location}\r\n\r\n`;
    const formattedBase64 = img.base64.replace(/(.{76})/g, '$1\r\n').trim();
    mhtml += `${formattedBase64}\r\n\r\n`;
  });

  mhtml += `--${boundary}--\r\n`;

  downloadFile(filename, '\uFEFF' + mhtml, 'application/vnd.ms-excel;charset=utf-8;');
}

function exportClipboardHistory(format) {
  const keys = Object.keys(historyCache);
  if (keys.length === 0) {
    showToast('No clipboard history records available to export', 'error');
    return;
  }

  const items = keys.map(id => ({ id, ...historyCache[id] }));
  items.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  const headers = ['Date & Time', 'Timestamp (ms)', 'Type', 'Device Name', 'Device ID', 'Pinned', 'Content'];
  const rows = items.map(item => {
    let timeStr = 'N/A';
    if (item.timestamp) {
      timeStr = new Date(item.timestamp).toLocaleString();
    }
    const typeStr = item.isImage ? 'Image' : 'Text';
    const devName = item.deviceModel || (typeof getDeviceDisplayName === 'function' ? getDeviceDisplayName(item.deviceId) : item.deviceId) || 'Unknown Device';
    const devId = item.deviceId || '';
    const pinnedStr = item.pinned ? 'Yes' : 'No';
    let contentCell = '';
    if (item.isImage) {
      let dataUrl = '';
      const imgEl = document.querySelector(`#history-item-${item.id} .content-image img`) || document.querySelector(`#history-item-${item.id} img`);
      if (imgEl && imgEl.src) {
        dataUrl = imgEl.src;
      } else if (item.imgData) {
        dataUrl = typeof getBase64DataUrl === 'function' ? getBase64DataUrl(item.imgData) : `data:image/png;base64,${item.imgData}`;
      } else {
        dataUrl = `[Image Unavailable - Hash: ${item.imgHash || 'N/A'}]`;
      }

      if (format === 'csv') {
        contentCell = dataUrl;
      } else {
        contentCell = {
          type: 'image',
          url: dataUrl,
          fallback: `[Image - Hash: ${item.imgHash || 'N/A'}]`
        };
      }
    } else {
      contentCell = (item.text || '').trim();
    }

    return [timeStr, item.timestamp || '', typeStr, devName, devId, pinnedStr, contentCell];
  });

  const dateTag = new Date().toISOString().slice(0, 10);
  if (format === 'csv') {
    exportToCSV(`clipboard_sync_history_${dateTag}.csv`, headers, rows);
  } else {
    exportToExcel(`clipboard_sync_history_${dateTag}.xls`, 'Clipboard History', headers, rows);
  }
}

function exportKeylogs(format) {
  const logIds = Object.keys(keylogsCache);
  if (logIds.length === 0) {
    showToast('No keylog records available to export for this selection', 'error');
    return;
  }

  const appFilterVal = (document.getElementById('keylog-app-filter')?.value || '').toLowerCase().trim();
  const searchVal = (document.getElementById('keylog-search-input')?.value || '').toLowerCase().trim();

  const items = logIds.map(id => ({ id, ...keylogsCache[id] }));
  items.sort((a, b) => (b.timestamp || b.id || 0) - (a.timestamp || a.id || 0));

  const filteredItems = items.filter(log => {
    const appStr = String(log.app || '').toLowerCase();
    const textStr = String(log.text || '').toLowerCase();
    if (appFilterVal && !appStr.includes(appFilterVal)) return false;
    if (searchVal && !textStr.includes(searchVal)) return false;
    return true;
  });

  if (filteredItems.length === 0) {
    showToast('No keylogs match your current filter selection to export', 'error');
    return;
  }

  const headers = ['Date & Time', 'Timestamp (ms)', 'Application Name', 'Package Name', 'Device Name', 'Device ID', 'Captured Keystrokes'];
  const rows = filteredItems.map(log => {
    let ts = log.timestamp || log.id;
    if (typeof ts === 'string') ts = parseInt(ts, 10) || Date.now();
    if (ts < 10000000000) ts = ts * 1000;
    
    const dateObj = new Date(ts);
    const timeFormatted = dateObj.toLocaleString();
    
    const appInfo = typeof getAppDetails === 'function' ? getAppDetails(log.app) : null;
    const appName = appInfo && appInfo.name ? appInfo.name : (log.app || 'Unknown App');
    const appPackage = log.app || 'unknown';
    
    const devInfo = typeof getDeviceInfo === 'function' ? getDeviceInfo(log.deviceID) : null;
    const devName = devInfo && devInfo.name ? devInfo.name : (log.deviceID || 'Unknown Device');
    const devId = log.deviceID || '';
    
    const keystrokes = log.text || '';

    return [timeFormatted, ts, appName, appPackage, devName, devId, keystrokes];
  });

  const dateTag = (selectedKeylogDate || new Date().toISOString().slice(0, 10));
  if (format === 'csv') {
    exportToCSV(`keylog_monitor_${dateTag}.csv`, headers, rows);
  } else {
    exportToExcel(`keylog_monitor_${dateTag}.xls`, 'Keylogs', headers, rows);
  }
}

// Clear history view locally (disconnect listeners and empty container)
document.getElementById('btn-clear-history').addEventListener('click', () => {
  const listContainer = document.getElementById('history-list');
  listContainer.innerHTML = `
    <div class="no-items-message">
      <p>No synced items yet. Try copying something on your keyboard or desktop!</p>
    </div>
  `;
  showToast('Clipboard view cleared locally', 'info');
});

// Run Setup on load
window.addEventListener('DOMContentLoaded', () => {
  initApp();
  setupClearableInputs();

  // Load and apply sidebar collapsed state on load
  const isCollapsed = localStorage.getItem('sync_clipboard_sidebar_collapsed') === 'true';
  const sidebar = document.querySelector('.sidebar');
  if (isCollapsed && sidebar) {
    sidebar.classList.add('collapsed');
  }
  
  // Sidebar toggle event listener
  const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
  if (btnToggleSidebar && sidebar) {
    btnToggleSidebar.addEventListener('click', () => {
      sidebar.classList.toggle('collapsed');
      const collapsed = sidebar.classList.contains('collapsed');
      localStorage.setItem('sync_clipboard_sidebar_collapsed', collapsed ? 'true' : 'false');
    });
  }

  // Auto-hide scrollbar: show thumb on scroll, hide after 1s of inactivity
  const scrollTimers = new WeakMap();
  const scrollTargets = [
    document.getElementById('history-list'),
    document.getElementById('tab-profile'),
    document.getElementById('tab-devices'),
    document.getElementById('tab-settings')
  ].filter(Boolean);

  scrollTargets.forEach(el => {
    el.addEventListener('scroll', () => {
      el.classList.add('is-scrolling');
      if (scrollTimers.has(el)) clearTimeout(scrollTimers.get(el));
      scrollTimers.set(el, setTimeout(() => {
        el.classList.remove('is-scrolling');
      }, 1000));
    }, { passive: true });
  });

  // Tab bindings to replace forbidden inline onclick Handlers (for strict CSP compliance)
  document.getElementById('nav-tab-sync').addEventListener('click', () => switchDashboardTab('sync'));
  document.getElementById('nav-tab-profile').addEventListener('click', () => switchDashboardTab('profile'));
  document.getElementById('nav-tab-devices').addEventListener('click', () => switchDashboardTab('devices'));
  document.getElementById('nav-tab-settings').addEventListener('click', () => switchDashboardTab('settings'));
  
  const navKeylogs = document.getElementById('nav-tab-keylogs');
  if (navKeylogs) {
    navKeylogs.addEventListener('click', () => switchDashboardTab('keylogs'));
  }

  // Keylogs Filter & Selector bindings
  const keylogUserSelect = document.getElementById('keylog-user-select');
  if (keylogUserSelect) {
    keylogUserSelect.addEventListener('change', (e) => onKeylogUserChanged(e.target.value));
  }

  const keylogDateSelect = document.getElementById('keylog-date-select');
  if (keylogDateSelect) {
    keylogDateSelect.addEventListener('change', (e) => onKeylogDateChanged(e.target.value));
  }

  const keylogAppFilter = document.getElementById('keylog-app-filter');
  if (keylogAppFilter) {
    keylogAppFilter.addEventListener('input', () => renderKeylogsList());
  }

  const keylogSearchInput = document.getElementById('keylog-search-input');
  if (keylogSearchInput) {
    keylogSearchInput.addEventListener('input', () => renderKeylogsList());
  }

  const btnRefreshKeylogs = document.getElementById('btn-refresh-keylogs');
  if (btnRefreshKeylogs) {
    btnRefreshKeylogs.addEventListener('click', () => {
      if (selectedKeylogUid) {
        onKeylogUserChanged(selectedKeylogUid);
        showToast('Keylogs refreshed ✓', 'info');
      }
    });
  }

  const btnExportSyncCsv = document.getElementById('btn-export-sync-csv');
  if (btnExportSyncCsv) {
    btnExportSyncCsv.addEventListener('click', () => exportClipboardHistory('csv'));
  }

  const btnExportSyncExcel = document.getElementById('btn-export-sync-excel');
  if (btnExportSyncExcel) {
    btnExportSyncExcel.addEventListener('click', () => exportClipboardHistory('excel'));
  }

  const btnExportKeylogsCsv = document.getElementById('btn-export-keylogs-csv');
  if (btnExportKeylogsCsv) {
    btnExportKeylogsCsv.addEventListener('click', () => exportKeylogs('csv'));
  }

  const btnExportKeylogsExcel = document.getElementById('btn-export-keylogs-excel');
  if (btnExportKeylogsExcel) {
    btnExportKeylogsExcel.addEventListener('click', () => exportKeylogs('excel'));
  }

  // Reconnect button handler
  document.getElementById('btn-reconnect').addEventListener('click', (e) => {
    e.stopPropagation();
    window.location.reload();
  });

  // Tray menu reconnect listener
  window.api.onReconnectTriggered(() => {
    if (db) {
      console.log('Reconnect triggered from system tray.');
      db.goOnline();
      showToast('Attempting to reconnect...', 'info');
    }
  });

  document.getElementById('config-tab-paste').addEventListener('click', () => switchConfigMode('paste'));
  document.getElementById('config-tab-manual').addEventListener('click', () => switchConfigMode('manual'));

  document.getElementById('auth-tab-login').addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('auth-tab-register').addEventListener('click', () => switchAuthTab('register'));

  const linkForgot = document.getElementById('link-forgot-password');
  if (linkForgot) {
    linkForgot.addEventListener('click', (e) => {
      e.preventDefault();
      const loginEmail = document.getElementById('login-email').value.trim();
      if (loginEmail) {
        document.getElementById('forgot-email').value = loginEmail;
      }
      const banner = document.getElementById('forgot-success-banner');
      if (banner) banner.style.display = 'none';
      switchAuthTab('forgot');
    });
  }

  const linkBackLogin = document.getElementById('link-back-to-login');
  if (linkBackLogin) {
    linkBackLogin.addEventListener('click', (e) => {
      e.preventDefault();
      switchAuthTab('login');
    });
  }

  // Preset Avatar Creator event listeners
  const presetCircles = document.querySelectorAll('.preset-circle');
  const emojiItems = document.querySelectorAll('.emoji-item');
  const avatarWrapper = document.getElementById('profile-avatar-wrapper');
  const avatarImg = document.getElementById('profile-avatar');
  const avatarEmoji = document.getElementById('profile-avatar-emoji');


  // Preset/emoji selection — live preview + store pending value

  presetCircles.forEach(circle => {
    circle.addEventListener('click', () => {
      presetCircles.forEach(c => c.classList.remove('active'));
      circle.classList.add('active');
      selectedPreset = circle.getAttribute('data-preset');
      pendingPresetValue = selectedPreset + ':' + selectedEmoji;
      pendingAvatarType = 'preset';

      // Live preview
      avatarImg.style.display = 'none';
      avatarEmoji.textContent = selectedEmoji;
      avatarEmoji.style.display = 'block';
      avatarWrapper.className = 'profile-avatar-wrapper preset-' + selectedPreset;
    });
  });

  emojiItems.forEach(item => {
    if (item.id === 'btn-custom-emoji') return; // handled separately
    item.addEventListener('click', () => {
      emojiItems.forEach(i => i.classList.remove('active'));
      item.classList.add('active');
      selectedEmoji = item.getAttribute('data-emoji');
      pendingPresetValue = selectedPreset + ':' + selectedEmoji;
      pendingAvatarType = 'preset';

      // Live preview
      avatarImg.style.display = 'none';
      avatarEmoji.textContent = selectedEmoji;
      avatarEmoji.style.display = 'block';
      avatarWrapper.className = 'profile-avatar-wrapper preset-' + selectedPreset;
    });
  });

  // Custom emoji + button toggle
  const customEmojiInput = document.getElementById('custom-emoji-input');
  const btnCustomEmoji = document.getElementById('btn-custom-emoji');
  btnCustomEmoji.addEventListener('click', () => {
    customEmojiInput.classList.toggle('visible');
    if (customEmojiInput.classList.contains('visible')) customEmojiInput.focus();
  });
  customEmojiInput.addEventListener('input', () => {
    const val = [...customEmojiInput.value].slice(0, 2).join('');
    if (!val) return;
    selectedEmoji = val;
    pendingPresetValue = selectedPreset + ':' + selectedEmoji;
    pendingAvatarType = 'preset';

    // Live preview
    avatarImg.style.display = 'none';
    avatarEmoji.textContent = selectedEmoji;
    avatarEmoji.style.display = 'block';
    avatarWrapper.className = 'profile-avatar-wrapper preset-' + selectedPreset;

    emojiItems.forEach(i => i.classList.remove('active'));
    btnCustomEmoji.classList.add('active');
  });

  // Windows Startup preference toggle listener
  document.getElementById('toggle-autostart').addEventListener('change', (e) => {
    window.api.setAutoStart(e.target.checked);
    showToast(e.target.checked ? 'App set to launch on Windows startup ✓' : 'App removed from Windows startup', 'success');
  });

  // Clear this device's sync listener
  document.getElementById('btn-clear-device-sync').addEventListener('click', async () => {
    const confirmed = await showConfirmDialog(
      'Clear Synced Items',
      'Are you sure you want to delete all clipboard items synced by THIS device from the database? This action cannot be undone.'
    );
    if (confirmed) {
      clearDeviceSyncFromDatabase();
    }
  });

  // Inline Device Name Edit Toggles
  const btnEditName = document.getElementById('btn-edit-device-name');
  const btnCancelEditName = document.getElementById('btn-cancel-edit-device-name');
  const displayNameRow = document.getElementById('device-name-display-row');
  const editNameForm = document.getElementById('form-device-name');
  const nameInput = document.getElementById('device-name-input');

  btnEditName.addEventListener('click', () => {
    displayNameRow.style.display = 'none';
    editNameForm.style.display = 'flex';
    nameInput.focus();
  });

  btnCancelEditName.addEventListener('click', () => {
    // Reset to current display text
    nameInput.value = document.getElementById('display-device-name').textContent;
    editNameForm.style.display = 'none';
    displayNameRow.style.display = 'flex';
  });

  // Device name update form submission
  editNameForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const customName = nameInput.value.trim();
    if (!customName) return;

    try {
      const config = await window.api.readConfig();
      config.deviceName = customName;
      await window.api.writeConfig(config);

      document.getElementById('display-device-name').textContent = customName;

      // Close the inline edit form
      editNameForm.style.display = 'none';
      displayNameRow.style.display = 'flex';

      if (db && currentUid) {
        await db.ref('users/' + currentUid + '/devices/' + deviceId).update({
          model: customName,
          lastActive: firebase.database.ServerValue.TIMESTAMP
        });
        showToast('Device name updated successfully ✓', 'success');
      } else {
        showToast('Device name updated locally ✓', 'success');
      }
    } catch (err) {
      showToast('Failed to update device name: ' + err.message, 'error');
      console.error('Failed to update device name:', err);
    }
  });
});
