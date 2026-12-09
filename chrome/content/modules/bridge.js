/* global Zotero, ChromeUtils, IOUtils, PathUtils, fetch */
/**
 * Zotero for Antigravity - Ephemeral Subprocess Bridge
 *
 * Uses Mozilla's official `resource://gre/modules/Subprocess.sys.mjs` to run the
 * bundled `antigravity_bridge.py` strictly ON-DEMAND and exit immediately (0 MB idle RAM).
 */
(function (root) {
  "use strict";

  const NS = (root.ZoteroAntigravity = root.ZoteroAntigravity || {});

  let _Subprocess = null;
  let _cachedPythonExe = null;
  let _helperExtractedPath = null;

  function getSubprocessModule() {
    if (_Subprocess) return _Subprocess;
    if (typeof ChromeUtils !== "undefined" && ChromeUtils.importESModule) {
      const mod = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
      _Subprocess = mod.Subprocess || mod;
      return _Subprocess;
    }
    throw new Error("Subprocess.sys.mjs is unavailable in this environment.");
  }

  async function ensureHelperScript(rootURI) {
    if (_helperExtractedPath && (await IOUtils.exists(_helperExtractedPath))) {
      return _helperExtractedPath;
    }
    const baseDir = NS.MemoryManager.getBaseCacheDir();
    if (!baseDir) throw new Error("Zotero data directory is unavailable.");
    const binDir = PathUtils.join(baseDir, "bin");
    await NS.MemoryManager.ensureDir(binDir);

    const destPath = PathUtils.join(binDir, "antigravity_bridge.py");
    const srcUrl = (rootURI || NS.rootURI) + "chrome/content/helper/antigravity_bridge.py";
    const resp = await fetch(srcUrl);
    if (!resp.ok) {
      throw new Error("Failed to read bundled antigravity_bridge.py: " + resp.status);
    }
    const code = await resp.text();
    await IOUtils.writeUTF8(destPath, code);
    _helperExtractedPath = destPath;
    return destPath;
  }

  async function resolvePythonExecutable(customPath) {
    if (customPath && (await IOUtils.exists(customPath))) {
      return customPath;
    }
    if (_cachedPythonExe && (await IOUtils.exists(_cachedPythonExe))) {
      return _cachedPythonExe;
    }

    const Subprocess = getSubprocessModule();
    const candidates = ["python3", "python", "py"];
    for (const cmd of candidates) {
      try {
        const resolved = await Subprocess.pathSearch(cmd);
        if (resolved) {
          // Verify it's a real Python 3 (not Microsoft Store stub)
          const proc = await Subprocess.call({
            command: resolved,
            arguments: ["--version"],
            stdout: "pipe",
            stderr: "pipe",
          });
          const out = (await proc.stdout.readString()) + (await proc.stderr.readString());
          const { exitCode } = await proc.wait();
          if (exitCode === 0 && /Python\s+3\./i.test(out)) {
            _cachedPythonExe = resolved;
            return resolved;
          }
        }
      } catch (_e) {
        // continue
      }
    }

    // Check common Windows Python install directories
    if (typeof Zotero !== "undefined" && Zotero.isWin) {
      const env = typeof Services !== "undefined" ? Services.env : null;
      const localAppData = env ? env.get("LOCALAPPDATA") : "";
      const userProfile = env ? env.get("USERPROFILE") : "";
      const winCandidates = [
        localAppData && PathUtils.join(localAppData, "Programs", "Python", "Python314", "python.exe"),
        localAppData && PathUtils.join(localAppData, "Programs", "Python", "Python313", "python.exe"),
        localAppData && PathUtils.join(localAppData, "Programs", "Python", "Python312", "python.exe"),
        localAppData && PathUtils.join(localAppData, "Programs", "Python", "Python311", "python.exe"),
        userProfile && PathUtils.join(userProfile, "miniconda3", "python.exe"),
        userProfile && PathUtils.join(userProfile, "anaconda3", "python.exe"),
        "C:\\Python314\\python.exe",
        "C:\\Python313\\python.exe",
        "C:\\Python312\\python.exe",
      ].filter(Boolean);

      for (const p of winCandidates) {
        try {
          if (await IOUtils.exists(p)) {
            _cachedPythonExe = p;
            return p;
          }
        } catch (_e) {
          // continue
        }
      }
    }

    throw new Error(
      "未找到 Python 3 可执行文件。请在插件设置中指定 Python 路径（或在系统安装 Python 3）。"
    );
  }

  async function readAllPipe(pipe) {
    const chunks = [];
    let chunk;
    while ((chunk = await pipe.readString())) {
      chunks.push(chunk);
    }
    return chunks.join("");
  }

  /**
   * Execute a single-shot request against `antigravity_bridge.py` using a temp JSON input file
   * (avoids Windows command-line length limits and stdin pipe deadlocks).
   */
  async function invokeBridge(payload, options = {}) {
    const settings = NS.Config.loadSettings();
    const pythonExe = await resolvePythonExecutable(options.pythonPath || settings.pythonPath);
    const scriptPath = await ensureHelperScript(options.rootURI || NS.rootURI);

    const baseDir = NS.MemoryManager.getBaseCacheDir();
    const tmpDir = PathUtils.join(baseDir, "tmp");
    await NS.MemoryManager.ensureDir(tmpDir);
    const reqFile = PathUtils.join(
      tmpDir,
      "req_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8) + ".json"
    );

    await IOUtils.writeUTF8(reqFile, JSON.stringify(payload));

    const Subprocess = getSubprocessModule();
    try {
      const proc = await Subprocess.call({
        command: pythonExe,
        arguments: [scriptPath, "--input", reqFile],
        environmentAppend: true,
        environment: {
          PYTHONUTF8: "1",
          PYTHONIOENCODING: "utf-8",
        },
        stdout: "pipe",
        stderr: "pipe",
      });

      const [stdoutText, stderrText, waitResult] = await Promise.all([
        readAllPipe(proc.stdout),
        readAllPipe(proc.stderr),
        proc.wait(),
      ]);

      const trimmed = (stdoutText || "").trim();
      if (!trimmed) {
        return {
          ok: false,
          error:
            "Python 桥接脚本未返回数据 (exit " +
            waitResult.exitCode +
            "): " +
            (stderrText || "未知错误"),
        };
      }

      try {
        return JSON.parse(trimmed);
      } catch (_parseErr) {
        // Attempt to extract the last JSON object line in case a library printed warnings
        const lastBrace = trimmed.lastIndexOf("{");
        if (lastBrace >= 0) {
          try {
            return JSON.parse(trimmed.slice(lastBrace));
          } catch (_e2) {
            // fall through
          }
        }
        return {
          ok: false,
          error: "无法解析桥接输出: " + trimmed.slice(0, 400) + (stderrText ? " | " + stderrText.slice(0, 300) : ""),
        };
      }
    } finally {
      try {
        await IOUtils.remove(reqFile, { ignoreAbsent: true });
      } catch (_e) {
        // ignore cleanup errors
      }
    }
  }

  function resetCache() {
    _cachedPythonExe = null;
    _helperExtractedPath = null;
  }

  NS.Bridge = {
    ensureHelperScript,
    resolvePythonExecutable,
    invokeBridge,
    resetCache,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
