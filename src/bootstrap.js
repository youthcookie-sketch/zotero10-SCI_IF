var JM;
var chromeHandle;
function install() {}
function uninstall() {} // User backups/configuration intentionally survive uninstall.
function startup({rootURI,version}) {
  // Local distribution: Zotero 10 requires an update_url; .invalid is reserved.
  // Disable background updates for this addon only. User sync prefs are untouched.
  const {AddonManager}=ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
  AddonManager.getAddonByID('journal-metrics@local.wiki3').then(a=>{if(a)a.applyBackgroundUpdates=AddonManager.AUTOUPDATE_DISABLE;});
  const scope={};
  Services.scriptloader.loadSubScript(rootURI+'engine.js',scope);
  JM={rootURI,version,engine:scope.MetricsEngine,busy:false,windows:new Set(),ready:null};
  Services.scriptloader.loadSubScript(rootURI+'runtime.js',{JM,Zotero,Services,IOUtils,PathUtils,ChromeUtils,Components,crypto,TextEncoder,TextDecoder});
  Services.scriptloader.loadSubScript(rootURI+'environment.js',{JM,Services,PathUtils,ChromeUtils,Components});
  chromeHandle=Components.classes['@mozilla.org/addons/addon-manager-startup;1']
    .getService(Components.interfaces.amIAddonManagerStartup)
    .registerChrome(Services.io.newURI(rootURI+'manifest.json'),[['content','journalmetrics',rootURI]]);
  JM.ready=Zotero.initializationPromise.then(()=>JM.init());
  JM.ready.then(()=>{for(const win of Zotero.getMainWindows()) addMenu(win);}).catch(e=>Zotero.logError(e));
}
function addMenu(win) {
  if(win.document.getElementById('journal-metrics-menu')) return;
  const menu=win.document.createXULElement('menuitem');menu.id='journal-metrics-menu';
  menu.setAttribute('label','更新分区和影响因子…');
  menu.addEventListener('command',()=>JM.open(win));
  win.document.getElementById('menu_ToolsPopup')?.append(menu);
}
function onMainWindowLoad({window}) {JM.ready.then(()=>addMenu(window));}
function onMainWindowUnload({window}) {window.document.getElementById('journal-metrics-menu')?.remove();}
async function shutdown() {
  if(JM) {
    // Allow an in-flight write to finish its evidence before disabling the plugin.
    if(JM.task) await JM.task;
    for(const win of Zotero.getMainWindows()) onMainWindowUnload({window:win});
    for(const win of JM.windows) if(!win.closed) win.close();
  }
  chromeHandle?.destruct();JM=null;
}
