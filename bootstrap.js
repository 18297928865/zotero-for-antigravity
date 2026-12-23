/* global Zotero, Services, ChromeUtils, Components, IOUtils, PathUtils */
/**
 * Zotero for Antigravity - Bootstrap Lifecycle Entrypoint (Zotero 7 / 8 / 9 / 10 / 11)
 */

var pluginID = "zotero-for-antigravity@antigravity.local";
var pluginRootURI = null;
var chromeHandle = null;
var registeredMenuIDs = [];
var registeredPrefPaneID = null;
var tabCloseListener = null;

function getSafeTimers() {
  try {
    const mod = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    return {
      setTimeout: mod.setTimeout,
      clearTimeout: mod.clearTimeout,
      setInterval: mod.setInterval,
      clearInterval: mod.clearInterval,
    };
  } catch (_e) {
    return {
      setTimeout: (fn, ms) => Zotero.getMainWindow().setTimeout(fn, ms),
      clearTimeout: (id) => Zotero.getMainWindow().clearTimeout(id),
      setInterval: (fn, ms) => Zotero.getMainWindow().setInterval(fn, ms),
      clearInterval: (id) => Zotero.getMainWindow().clearInterval(id),
    };
  }
}

function getSafeFetch() {
  if (typeof fetch === "function") return fetch;
  if (typeof globalThis !== "undefined" && typeof globalThis.fetch === "function") {
    return globalThis.fetch.bind(globalThis);
  }
  return (...args) => {
    const win = Zotero.getMainWindow();
    if (win && typeof win.fetch === "function") {
      return win.fetch(...args);
    }
    throw new Error("fetch API is unavailable.");
  };
}

function getSafeBase64() {
  const safeBtoa = (str) => {
    if (typeof btoa === "function") return btoa(str);
    const win = Zotero.getMainWindow();
    if (win && typeof win.btoa === "function") return win.btoa(str);
    return Zotero.Utilities.Internal.Base64.encode(str);
  };
  const safeAtob = (str) => {
    if (typeof atob === "function") return atob(str);
    const win = Zotero.getMainWindow();
    if (win && typeof win.atob === "function") return win.atob(str);
    return Zotero.Utilities.Internal.Base64.decode(str);
  };
  return { btoa: safeBtoa, atob: safeAtob };
}

function registerChromePackage(rootURI) {
  try {
    const aomStartup = Components.classes[
      "@mozilla.org/addons/addon-manager-startup;1"
    ].getService(Components.interfaces.amIAddonManagerStartup);
    const manifestURI = Services.io.newURI(rootURI + "manifest.json");
    chromeHandle = aomStartup.registerChrome(manifestURI, [
      ["content", "zotero-antigravity", rootURI + "chrome/content/"],
    ]);
  } catch (err) {
    Zotero.logError(err);
  }
}

function loadPluginModules(rootURI) {
  const timers = getSafeTimers();
  const base64 = getSafeBase64();
  const safeFetch = getSafeFetch();

  Zotero.Antigravity = Zotero.Antigravity || {};
  Zotero.Antigravity.rootURI = rootURI;
  Zotero.Antigravity.chromeURI = "chrome://zotero-antigravity/content/";
  Zotero.Antigravity.pluginID = pluginID;

  const scope = {
    Zotero,
    Services,
    ChromeUtils,
    Components,
    IOUtils,
    PathUtils,
    fetch: safeFetch,
    btoa: base64.btoa,
    atob: base64.atob,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    ZoteroAntigravity: Zotero.Antigravity,
  };
  scope.globalThis = scope;

  const moduleFiles = [
    "chrome/content/modules/config.js",
    "chrome/content/modules/memory-manager.js",
    "chrome/content/modules/bridge.js",
    "chrome/content/modules/ai-client.js",
    "chrome/content/modules/alignment.js",
    "chrome/content/modules/html-renderer.js",
    "chrome/content/modules/integrity-checker.js",
    "chrome/content/modules/translator.js",
    "chrome/content/modules/notes-service.js",
    "chrome/content/modules/reader-hooks.js",
    "chrome/content/modules/sidebar-ui.js",
    "chrome/content/preferences.js",
  ];

  for (const relPath of moduleFiles) {
    // Explicit "UTF-8" 3rd arg is mandatory in Gecko loadSubScript so Chinese string literals never mojibake on Windows!
    Services.scriptloader.loadSubScript(rootURI + relPath, scope, "UTF-8");
  }
}

function getSelectedItems(window) {
  const win = window || Zotero.getMainWindow();
  const zp = win && win.ZoteroPane;
  if (!zp || !zp.getSelectedItems) return [];
  return zp.getSelectedItems() || [];
}

function getSelectedPrimaryItem(window) {
  const items = getSelectedItems(window);
  return items.length > 0 ? items[0] : null;
}

function setToolbarTranslatingState(isTranslating, labelText) {
  try {
    for (const win of Zotero.getMainWindows()) {
      const btn = win && win.document && win.document.getElementById("zotero-antigravity-tb-translate");
      if (!btn) continue;
      if (isTranslating) {
        btn.setAttribute("data-translating", "true");
        btn.setAttribute("tooltiptext", labelText || "Antigravity：正在翻译中...");
        btn.setAttribute("disabled", "true");
      } else {
        btn.removeAttribute("data-translating");
        btn.setAttribute("tooltiptext", "Antigravity：一键翻译文献库中选中的文献");
        btn.removeAttribute("disabled");
      }
    }
  } catch (_e) {
    // ignore
  }
}

async function translateSelectedItems(items) {
  const list = (items && items.length > 0 ? items : getSelectedItems()).filter(Boolean);
  if (list.length === 0) {
    Zotero.alert(null, "Antigravity", "请先在文献库中选中至少一篇文献或具体的 PDF 附件。");
    return;
  }

  const Translator = Zotero.Antigravity.Translator;
  const targets = []; // [{ parentItem, pdfAttachment, label }]
  const seenPdfKeys = new Set();

  // If user selected a single parent item with multiple PDFs (e.g. Main + Extended Data), let them choose!
  if (list.length === 1 && !(list[0].isAttachment && list[0].isAttachment())) {
    const parentItem = list[0];
    const pdfs = Translator.listPdfAttachments(parentItem);
    if (pdfs.length > 1 && Services && Services.prompt && typeof Services.prompt.select === "function") {
      const choices = [`[全部翻译] 依次翻译全部 ${pdfs.length} 个 PDF 文件`].concat(
        pdfs.map((att, idx) => `${idx + 1}. ${Translator.getAttachmentDisplayName(att)}`)
      );
      const selected = {};
      const ok = Services.prompt.select(
        Zotero.getMainWindow(),
        "Antigravity：选择要翻译的文件",
        "该文献条目下包含多个 PDF 附件（如正文与 Extended Data），请选择要翻译的文件：",
        choices,
        selected
      );
      if (!ok) return;
      if (selected.value === 0) {
        for (const att of pdfs) {
          seenPdfKeys.add(att.key);
          targets.push({ parentItem, pdfAttachment: att, label: Translator.getAttachmentDisplayName(att) });
        }
      } else {
        const chosen = pdfs[selected.value - 1];
        if (chosen) {
          seenPdfKeys.add(chosen.key);
          targets.push({ parentItem, pdfAttachment: chosen, label: Translator.getAttachmentDisplayName(chosen) });
        }
      }
    }
  }

  // Otherwise resolve each selected item (supporting direct selection of specific PDF attachments!)
  if (targets.length === 0) {
    for (const it of list) {
      const { parentItem, pdfAttachment } = Translator.resolveParentAndPdf(it);
      if (parentItem && pdfAttachment && !seenPdfKeys.has(pdfAttachment.key)) {
        seenPdfKeys.add(pdfAttachment.key);
        targets.push({
          parentItem,
          pdfAttachment,
          label: Translator.getAttachmentDisplayName(pdfAttachment),
        });
      }
    }
  }

  if (targets.length === 0) {
    Zotero.alert(null, "Antigravity", "所选条目中未找到可翻译的本地 PDF 附件。");
    return;
  }

  setToolbarTranslatingState(true, `Antigravity：正在翻译（共 ${targets.length} 个文件）...`);
  let succeeded = 0;
  const failures = [];
  try {
    for (let i = 0; i < targets.length; i++) {
      const { parentItem, pdfAttachment, label } = targets[i];
      setToolbarTranslatingState(true, `Antigravity：正在翻译第 ${i + 1}/${targets.length} 个文件《${label.slice(0, 28)}》...`);
      try {
        await Translator.translatePaperItem(pdfAttachment, { pdfAttachmentKey: pdfAttachment.key });
        succeeded++;
        Zotero.Antigravity.SidebarUI.refreshActiveSidebar(parentItem.key);
      } catch (err) {
        failures.push(`${label}: ${err && err.message ? err.message : String(err)}`);
      }
    }
  } finally {
    setToolbarTranslatingState(false);
  }

  if (failures.length > 0) {
    Zotero.alert(
      null,
      `Antigravity 翻译结果（成功 ${succeeded}/${targets.length}）`,
      failures.join("\n\n")
    );
  }
}

function registerContextMenus(id, chromeBase) {
  registeredMenuIDs = [];
  if (!Zotero.MenuManager || !Zotero.MenuManager.registerMenu) return;

  const iconUri = chromeBase + "icons/antigravity.svg";

  // 1. Library item right-click menu (NO top-level separator — required by Zotero GROUPED_TARGETS!)
  const itemMenuConfig = {
    menuID: "zotero-antigravity-item-menu",
    pluginID: id,
    target: "main/library/item",
    menus: [
      {
        menuType: "menuitem",
        l10nID: "zotero-antigravity-menu-translate",
        icon: iconUri,
        onCommand: async (_event, context) => {
          const items = (context && context.items && context.items.length ? context.items : getSelectedItems());
          await translateSelectedItems(items);
        },
      },
      {
        menuType: "submenu",
        l10nID: "zotero-antigravity-menu-submenu",
        icon: iconUri,
        menus: [
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-preview-translate",
            onCommand: (_event, context) => {
              const item = (context && context.items && context.items[0]) || getSelectedPrimaryItem();
              if (item) {
                const { parentItem, pdfAttachment } = Zotero.Antigravity.Translator.resolveParentAndPdf(item);
                Zotero.Antigravity.SidebarUI.openAndFocusSidebar(parentItem || item, "translation", {
                  autoPreviewExtract: true,
                  pdfKey: pdfAttachment ? pdfAttachment.key : null,
                });
              }
            },
          },
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-open-translation",
            onCommand: (_event, context) => {
              const item = (context && context.items && context.items[0]) || getSelectedPrimaryItem();
              if (!item) return;
              const { parentItem, pdfAttachment } = Zotero.Antigravity.Translator.resolveParentAndPdf(item);
              const att = Zotero.Antigravity.Translator.findExistingTranslationAttachment(
                parentItem,
                pdfAttachment ? pdfAttachment.key : null
              );
              if (att && Zotero.Reader && Zotero.Reader.open) {
                Zotero.Reader.open(att.id);
              } else {
                Zotero.alert(null, "Antigravity", "该文件尚未生成译文附件，请先点击「一键翻译所选文献」。");
              }
            },
          },
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-recrop-figures",
            onCommand: async (_event, context) => {
              const item = (context && context.items && context.items[0]) || getSelectedPrimaryItem();
              if (!item) return;
              const { parentItem, pdfAttachment } = Zotero.Antigravity.Translator.resolveParentAndPdf(item);
              const pw = new Zotero.ProgressWindow({ closeOnClick: true });
              pw.changeHeadline("Zotero for Antigravity");
              pw.addDescription("正在仅重新裁剪原 PDF 高清插图并重建图表排版（免 AI）...");
              pw.show();
              try {
                const res = await Zotero.Antigravity.Translator.recropFiguresOnly(parentItem || item, {
                  pdfAttachmentKey: pdfAttachment ? pdfAttachment.key : null,
                });
                pw.addDescription(`✓ 已重新裁剪并回填 ${res.figureCount || 0} 张高清插图！`);
                pw.startCloseTimer(3500);
                Zotero.Antigravity.SidebarUI.refreshActiveSidebar((parentItem || item).key);
                if (res && res.attachment && Zotero.Reader && Zotero.Reader.open) {
                  Zotero.Reader.open(res.attachment.id);
                }
              } catch (err) {
                pw.addDescription("失败：" + (err && err.message ? err.message : String(err)));
                pw.startCloseTimer(6000);
              }
            },
          },
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-ask-ai",
            onCommand: (_event, context) => {
              const item = (context && context.items && context.items[0]) || getSelectedPrimaryItem();
              if (item) {
                Zotero.Antigravity.SidebarUI.openTabForItem(item, "qa");
              }
            },
          },
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-image-note",
            onCommand: (_event, context) => {
              const item = (context && context.items && context.items[0]) || getSelectedPrimaryItem();
              if (item) {
                Zotero.Antigravity.SidebarUI.openTabForItem(item, "image-note");
              }
            },
          },
          {
            menuType: "separator",
          },
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-check-models",
            onCommand: async () => {
              try {
                const res = await Zotero.Antigravity.AIClient.checkAllModelsForUpdates({ force: true, silent: false });
                if (res.newModels.length === 0) {
                  const pw = new Zotero.ProgressWindow({ closeOnClick: true });
                  pw.changeHeadline("Zotero for Antigravity");
                  pw.addDescription("模型列表已检查完成，暂无新模型。");
                  pw.show();
                  pw.startCloseTimer(3500);
                }
              } catch (err) {
                Zotero.alert(null, "检查模型更新失败", err && err.message ? err.message : String(err));
              }
            },
          },
        ],
      },
    ],
  };

  // 2. Top Tools menu entry so translation & model check are always 1 click away in Library view
  const toolsMenuConfig = {
    menuID: "zotero-antigravity-tools-menu",
    pluginID: id,
    target: "main/menubar/tools",
    menus: [
      {
        menuType: "submenu",
        l10nID: "zotero-antigravity-menu-submenu",
        icon: iconUri,
        menus: [
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-translate",
            onCommand: async () => {
              await translateSelectedItems(getSelectedItems());
            },
          },
          {
            menuType: "menuitem",
            l10nID: "zotero-antigravity-menu-check-models",
            onCommand: async () => {
              try {
                const res = await Zotero.Antigravity.AIClient.checkAllModelsForUpdates({ force: true, silent: false });
                if (res.newModels.length === 0) {
                  const pw = new Zotero.ProgressWindow({ closeOnClick: true });
                  pw.changeHeadline("Zotero for Antigravity");
                  pw.addDescription("模型列表已检查完成，暂无新模型。");
                  pw.show();
                  pw.startCloseTimer(3500);
                }
              } catch (err) {
                Zotero.alert(null, "检查模型更新失败", err && err.message ? err.message : String(err));
              }
            },
          },
        ],
      },
    ],
  };

  for (const cfg of [itemMenuConfig, toolsMenuConfig]) {
    try {
      const regId = Zotero.MenuManager.registerMenu(cfg);
      if (regId) registeredMenuIDs.push(regId);
    } catch (err) {
      Zotero.logError(err);
    }
  }
}

function injectLibraryToolbarButton(window) {
  try {
    if (!window || !window.document) return;
    const doc = window.document;

    if (!doc.getElementById("zotero-antigravity-tb-style")) {
      const style = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
      style.id = "zotero-antigravity-tb-style";
      style.textContent = `
        #zotero-antigravity-tb-translate {
          min-width: 28px !important;
          height: 26px !important;
          padding: 3px 6px !important;
          margin: 0 2px !important;
          border-radius: 5px !important;
          cursor: pointer !important;
          transition: background-color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease !important;
        }
        #zotero-antigravity-tb-translate:hover {
          background-color: rgba(37, 99, 235, 0.16) !important;
          box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.45) !important;
        }
        #zotero-antigravity-tb-translate:active {
          background-color: rgba(37, 99, 235, 0.28) !important;
          transform: scale(0.95) !important;
        }
        #zotero-antigravity-tb-translate[data-translating="true"] {
          background-color: rgba(37, 99, 235, 0.24) !important;
          box-shadow: inset 0 0 0 1.5px #2563eb !important;
          animation: ag-tb-pulse 1.1s ease-in-out infinite !important;
        }
        @keyframes ag-tb-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.45; }
        }
        /* Prevent any stale text from ever overflowing the far-right sidenav icon button, with crisp hover/click feedback */
        item-pane-sidenav .btn[data-pane="zotero-antigravity-sidebar"] {
          font-size: 0 !important;
          line-height: 0 !important;
          color: transparent !important;
          overflow: hidden !important;
          text-indent: -9999px !important;
          cursor: pointer !important;
          border-radius: 6px !important;
          transition: background-color 0.15s ease, transform 0.12s ease, box-shadow 0.15s ease !important;
        }
        item-pane-sidenav .btn[data-pane="zotero-antigravity-sidebar"]:hover {
          background-color: rgba(37, 99, 235, 0.16) !important;
          box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.45) !important;
          transform: scale(1.06) !important;
        }
        item-pane-sidenav .btn[data-pane="zotero-antigravity-sidebar"]:active {
          background-color: rgba(37, 99, 235, 0.28) !important;
          transform: scale(0.94) !important;
        }
        item-pane-sidenav .btn[data-pane="zotero-antigravity-sidebar"].active,
        item-pane-sidenav .btn[data-pane="zotero-antigravity-sidebar"][aria-selected="true"] {
          background-color: rgba(37, 99, 235, 0.18) !important;
          box-shadow: inset 0 0 0 1.5px #2563eb !important;
        }
      `;
      (doc.head || doc.documentElement).appendChild(style);
    }

    if (doc.getElementById("zotero-antigravity-tb-translate")) return;
    const toolbar = doc.getElementById("zotero-items-toolbar");
    if (!toolbar) return;

    const btn = doc.createXULElement ? doc.createXULElement("toolbarbutton") : doc.createElement("button");
    btn.id = "zotero-antigravity-tb-translate";
    btn.className = "zotero-tb-button";
    btn.setAttribute("tooltiptext", "Antigravity：一键翻译文献库中选中的文献");
    const iconUri =
      (Zotero.Antigravity && Zotero.Antigravity.chromeURI
        ? Zotero.Antigravity.chromeURI
        : pluginRootURI + "chrome/content/") + "icons/antigravity.svg";
    btn.setAttribute("image", iconUri);
    btn.style.listStyleImage = `url("${iconUri}")`;
    btn.addEventListener("command", () => {
      try {
        const pw = new Zotero.ProgressWindow({ closeOnClick: true });
        pw.changeHeadline("Zotero for Antigravity");
        pw.addDescription("已收到翻译指令，正在准备所选文献...");
        pw.show();
        pw.startCloseTimer(2200);
      } catch (_e) {
        // ignore
      }
      translateSelectedItems(getSelectedItems(window));
    });
    toolbar.appendChild(btn);
  } catch (err) {
    Zotero.logError(err);
  }
}

function removeLibraryToolbarButton(window) {
  try {
    const doc = window && window.document;
    if (!doc) return;
    const btn = doc.getElementById("zotero-antigravity-tb-translate");
    if (btn) btn.remove();
    const st = doc.getElementById("zotero-antigravity-tb-style");
    if (st) st.remove();
  } catch (_e) {
    // ignore
  }
}

function attachTabMemoryEviction(window) {
  try {
    const tabs = window && window.Zotero_Tabs;
    if (!tabs || typeof tabs.addListener !== "function") return;
    tabCloseListener = (event, data) => {
      if (event === "close" && data && data.data && data.data.itemID) {
        const att = Zotero.Items.get(data.data.itemID);
        if (att) {
          const parentKey = att.parentItemID ? (Zotero.Items.get(att.parentItemID) || att).key : att.key;
          Zotero.Antigravity.MemoryManager.evictPaperFromRam(parentKey);
        }
      }
    };
    tabs.addListener(tabCloseListener);
  } catch (_e) {
    // non-fatal
  }
}

function injectFTLIntoWindow(window) {
  try {
    if (window && window.MozXULElement && window.MozXULElement.insertFTLIfNeeded) {
      window.MozXULElement.insertFTLIfNeeded("zotero-antigravity-v2.ftl");
      window.MozXULElement.insertFTLIfNeeded("zotero-antigravity.ftl");
    }
  } catch (_e) {
    // ignore
  }
}

function install() {}

async function startup({ id, rootURI }) {
  pluginID = id || pluginID;
  pluginRootURI = rootURI;

  registerChromePackage(rootURI);
  loadPluginModules(rootURI);

  const chromeBase = chromeHandle ? "chrome://zotero-antigravity/content/" : rootURI + "chrome/content/";

  // Inject FTL & Library toolbar button into any already-open windows (e.g., hot-installing while Zotero is open)
  try {
    for (const win of Zotero.getMainWindows()) {
      injectFTLIntoWindow(win);
      injectLibraryToolbarButton(win);
    }
  } catch (_e) {
    // ignore
  }

  // Register Preferences Pane (preferences.js is preloaded with explicit UTF-8 onto Zotero.Antigravity.PrefsUI)
  if (Zotero.PreferencePanes && Zotero.PreferencePanes.register) {
    registeredPrefPaneID = await Zotero.PreferencePanes.register({
      pluginID,
      src: chromeBase + "preferences.xhtml",
      scripts: [],
      stylesheets: [chromeBase + "preferences.css"],
      label: "Antigravity",
      image: chromeBase + "icons/antigravity.svg",
    });
  }

  // Register Sidebar, Reader Hooks, and Context Menus
  Zotero.Antigravity.SidebarUI.registerSection(pluginID);
  Zotero.Antigravity.ReaderHooks.registerAll(pluginID);
  registerContextMenus(pluginID, chromeBase);

  // Start deferred 7-day automatic model update checker
  Zotero.Antigravity.AIClient.startAutoModelCheckScheduler();
}

function onMainWindowLoad({ window }) {
  injectFTLIntoWindow(window);
  injectLibraryToolbarButton(window);
  attachTabMemoryEviction(window);
}

function onMainWindowUnload({ window }) {
  removeLibraryToolbarButton(window);
  try {
    if (tabCloseListener && window && window.Zotero_Tabs && window.Zotero_Tabs.removeListener) {
      window.Zotero_Tabs.removeListener(tabCloseListener);
    }
  } catch (_e) {
    // ignore
  }
  tabCloseListener = null;
}

function shutdown() {
  try {
    for (const win of Zotero.getMainWindows()) {
      removeLibraryToolbarButton(win);
    }
  } catch (_e) {
    // ignore
  }
  try {
    if (Zotero.Antigravity) {
      Zotero.Antigravity.AIClient.stopAutoModelCheckScheduler();
      Zotero.Antigravity.ReaderHooks.unregisterAll();
      Zotero.Antigravity.SidebarUI.unregisterSection();
      Zotero.Antigravity.MemoryManager.shutdown();
    }
    if (Zotero.MenuManager && Zotero.MenuManager.unregisterMenu) {
      for (const mid of registeredMenuIDs) {
        try {
          Zotero.MenuManager.unregisterMenu(mid);
        } catch (_e) {
          // ignore
        }
      }
    }
    if (registeredPrefPaneID && Zotero.PreferencePanes && Zotero.PreferencePanes.unregister) {
      try {
        Zotero.PreferencePanes.unregister(registeredPrefPaneID);
      } catch (_e) {
        // ignore
      }
    }
    if (chromeHandle && typeof chromeHandle.destruct === "function") {
      chromeHandle.destruct();
      chromeHandle = null;
    }
  } catch (err) {
    Zotero.logError(err);
  }
  registeredMenuIDs = [];
  registeredPrefPaneID = null;
  delete Zotero.Antigravity;
}

function uninstall() {}
