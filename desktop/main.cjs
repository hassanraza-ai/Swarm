const { once } = require('node:events');
const { pathToFileURL } = require('node:url');
const { companyOrigin } = require('./company.cjs');
const { app, BrowserWindow, dialog, Menu, shell, ipcMain } = require('electron');
const { join, resolve } = require('node:path');
const { openProject, projectArgument, startBackend, quitGuard } = require('./backend.cjs');

app.setName('Swarm');
let pendingProject = projectArgument(process.argv.slice(1), process.cwd());
let window;
let backend;
let starting;
let quitting = false;
let disconnected = false;
let opening = Promise.resolve();
const smoke = process.env.SWARM_DESKTOP_SMOKE === '1';

function showError(error) {
  if (smoke) {
    console.error(error);
    app.exit(1);
  } else {
    dialog.showErrorBox('Swarm', error instanceof Error ? error.message : String(error));
  }
}

const requestQuit = quitGuard({
  ready: async () => {
    await starting?.catch(() => {});
    return disconnected ? undefined : backend;
  },
  confirm: async impact => {
    if (smoke || disconnected) return true;
    const options = {
      type: 'warning', title: 'Quit Swarm?', message: 'Stop the local workspace and runner?',
      detail: impact + '\n\nRunning agents can lose unsaved work. Queued jobs will wait until you reopen Swarm. Interrupted attempts may need a retry and still count toward the run budget.',
      buttons: ['Keep Swarm open', 'Quit Swarm'], defaultId: 0, cancelId: 0, noLink: true,
    };
    const result = window && !window.isDestroyed() ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options);
    return result.response === 1 || disconnected;
  },
  stop: async instance => {
    quitting = true;
    await instance?.stop();
  },
  exit: () => app.quit(),
  fail: error => { quitting = false; showError(error); },
});

function makeWindow() {
  if (window && !window.isDestroyed()) return window;
  const created = new BrowserWindow({
    title: 'Swarm', width: 1280, height: 900, minWidth: 480, minHeight: 540, show: false,
    backgroundColor: '#f3f5ef', icon: join(__dirname, 'icon.png'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  window = created;
  created.once('ready-to-show', () => { if (!smoke) created.show(); });
  // Keep the last window available if the user cancels quitting.
  if (process.platform !== 'darwin') created.on('close', requestQuit);
  created.on('closed', () => { if (window === created) window = undefined; });
  created.webContents.on('will-navigate', (event, address) => {
    if (new URL(address).origin !== backend.origin) event.preventDefault();
  });
  created.webContents.on('will-attach-webview', event => event.preventDefault());
  created.webContents.setWindowOpenHandler(({ url }) => {
    if (URL.canParse(url) && new URL(url).protocol === 'https:') void shell.openExternal(url);
    return { action: 'deny' };
  });
  return created;
}

function showProject(path) {
  if (!backend) {
    pendingProject = path ?? pendingProject;
    return opening;
  }
  opening = opening.then(async () => {
    if (quitting) return;
    const view = makeWindow();
    if (path || !view.webContents.getURL()) {
      let route = '/';
      if (path) {
        try { route = await openProject(backend.origin, path); }
        catch (error) {
          if (smoke) throw error;
          showError(error);
          if (view.webContents.getURL()) return;
        }
      }
      await view.loadURL(backend.origin + route);
    }
    if (!smoke && !view.isDestroyed()) {
      if (view.isMinimized()) view.restore();
      view.show();
      view.focus();
    }
  }).catch(showError);
  return opening;
}

const companyPage = pathToFileURL(join(__dirname, 'company.html')).href;
let companyWindow;
let smokeDestination;

ipcMain.handle('swarm:join', async (event, address) => {
  const child = companyWindow;
  if (!child || child.isDestroyed() || event.sender !== child.webContents ||
    event.senderFrame !== child.webContents.mainFrame || child.webContents.getURL() !== companyPage) return 'failed';
  const origin = companyOrigin(address);
  if (!origin) return 'invalid';
  if (smoke) {
    smokeDestination = origin;
    return 'opened';
  }
  const { response } = await dialog.showMessageBox(child, {
    type: 'question', message: 'Open this company in your browser?', detail: origin,
    buttons: ['Cancel', 'Open workspace'], defaultId: 0, cancelId: 0, noLink: true,
  });
  if (response !== 1 || child.isDestroyed() || child !== companyWindow || quitting) return 'cancelled';
  try {
    await shell.openExternal(origin);
    return 'opened';
  } catch { return 'failed'; }
});

async function joinCompany() {
  if (!window || window.isDestroyed()) await showProject(null);
  if (companyWindow && !companyWindow.isDestroyed()) {
    companyWindow.focus();
    return companyWindow;
  }
  const child = new BrowserWindow({
    parent: makeWindow(), modal: true, show: false, width: 480, height: 390, useContentSize: true,
    minWidth: 370, minHeight: 360, backgroundColor: '#f3f5ef', autoHideMenuBar: true,
    webPreferences: {
      sandbox: true, nodeIntegration: false, contextIsolation: true, partition: 'swarm-company-dialog',
      preload: join(__dirname, 'company-preload.cjs'),
    },
  });
  companyWindow = child;
  child.on('closed', () => { if (companyWindow === child) companyWindow = undefined; });
  child.webContents.on('will-navigate', event => event.preventDefault());
  child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (process.platform !== 'darwin') child.setMenu(null);
  try {
    await child.loadURL(companyPage);
    if (!smoke && !child.isDestroyed()) child.show();
    return child;
  } catch (error) {
    if (!child.isDestroyed()) child.destroy();
    throw error;
  }
}

async function checkCompanyDialog() {
  const before = window.webContents.getURL();
  const dialog = await joinCompany();
  const invalid = await dialog.webContents.executeJavaScript(`
    new Promise(resolve => {
      const output = document.querySelector('output');
      const observer = new MutationObserver(() => {
        if (output.textContent) { observer.disconnect(); resolve(output.textContent); }
      });
      observer.observe(output, { childList: true });
      document.querySelector('input').value = 'https://hq.example.test/?code=sample';
      document.querySelector('form').requestSubmit();
      setTimeout(() => resolve('timeout'), 5000);
    })
  `);
  if (!invalid.includes('HTTPS') || smokeDestination) throw new Error('Company dialog accepted a callback URL');
  const closed = once(dialog, 'closed', { signal: AbortSignal.timeout(5000) });
  await dialog.webContents.executeJavaScript(`
    document.querySelector('input').value = 'https://hq.example.test/';
    document.querySelector('form').requestSubmit();
  `);
  await closed;
  if (smokeDestination !== 'https://hq.example.test' || window.webContents.getURL() !== before) {
    throw new Error('Company dialog did not preserve the local project');
  }
  console.log('Company dialog preserved the project and handed off only the HTTPS origin');
}

function installMenu() {
  const file = {
    label: 'File',
    submenu: [
      { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => {
        void makeWindow().loadURL(backend.origin + '/projects/new').catch(showError);
      } },
      { label: 'Open .swarm Project…', accelerator: 'CmdOrCtrl+O', click: async () => {
        const options = { title: 'Open a .swarm project', properties: ['openDirectory', 'treatPackageAsDirectory'] };
        const result = window && !window.isDestroyed() ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        const path = result.filePaths[0];
        if (!result.canceled && path) await showProject(path);
      } },
      { label: 'Join Shared HQ…', click: () => { void joinCompany().catch(showError); } },
      { label: 'Open in Browser', click: () => {
        const address = window?.webContents.getURL();
        void shell.openExternal(address && new URL(address).origin === backend.origin ? address : backend.origin).catch(showError);
      } },
      { type: 'separator' },
      ...(process.platform === 'darwin' ? [{ label: 'Close Window and Keep Running', accelerator: 'Cmd+W',
        click: () => window?.close() }] : [{ role: 'quit' }]),
    ],
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    file, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
  ]));
}

async function start() {
  const port = Number(process.env.SWARM_DESKTOP_PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('SWARM_DESKTOP_PORT must be between 1024 and 65535.');
  backend = await startBackend(resolve(__dirname, '..'), port, process.execPath, { ELECTRON_RUN_AS_NODE: '1' });
  if (quitting) return;
  backend.exited?.then(() => {
    if (!quitting) {
      disconnected = true;
      showError(new Error('The local Swarm server stopped. Restart the desktop app to reconnect.'));
      app.quit();
    }
  });
  installMenu();
  const project = pendingProject;
  pendingProject = null;
  await showProject(project);
  if (smoke) {
    const ready = await window.webContents.executeJavaScript(`
      new Promise(resolve => {
        const stopAt = Date.now() + 10000;
        let openedTools = false;
        const check = () => {
          if (document.querySelector('main h1')?.textContent === 'Desktop smoke project') {
            if (!openedTools && document.querySelector('#town-hall-message')) {
              const tabs = Array.from(document.querySelectorAll('nav[aria-label="Project sections"] button'));
              const tools = tabs.find(tab => tab.textContent === 'Tools');
              if (tools) { tools.click(); openedTools = true; }
            }
            if (openedTools && document.body.textContent.includes('Town Hall archive') &&
                document.body.textContent.includes('Copy handoff path')) return resolve(true);
          }
          if (Date.now() >= stopAt) resolve(false);
          else setTimeout(check, 100);
        };
        check();
      })
    `, true);
    if (!ready) throw new Error('Town Hall and the project handoff tools did not render in the desktop window.');
    await checkCompanyDialog();
    // GUI executables on Windows may have no stdout. Record only the project
    // route in the throwaway workspace after the rendered checks succeed.
    require('node:fs').writeFileSync(join(process.env.SWARM_HOME, 'smoke-receipt'),
      new URL(window.webContents.getURL()).pathname, { flag: 'wx' });
    console.log('Desktop smoke passed');
    app.quit();
  }
}

if (!app.requestSingleInstanceLock({ project: pendingProject })) {
  app.quit();
} else {
  app.on('open-file', (event, path) => { event.preventDefault(); void showProject(path); });
  app.on('second-instance', (_event, args, cwd, data) => {
    void showProject(data?.project ?? projectArgument(args, cwd));
  });
  app.on('activate', () => { void showProject(null); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', event => { if (starting) requestQuit(event); });
  app.whenReady().then(() => {
    starting = start();
    void starting.catch(error => { showError(error); app.quit(); });
  });
}
