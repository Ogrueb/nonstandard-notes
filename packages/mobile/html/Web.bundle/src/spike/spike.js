/**
 * Embedding spike (throwaway, dev builds only). Adds a small "Spike" button; it opens a panel that runs
 * the embedding tests in a web worker and shows the results. Sources: packages/mobile/spike-embedding/.
 */
;(function () {
  var base = new URL('spike/', location.href).href
  var panel, log, results = {}

  function show(text) {
    log.value = text
  }
  function dump() {
    show(JSON.stringify(results, null, 1))
  }
  function step(t) {
    results.status = t
    dump()
  }

  function xhrText(url) {
    return new Promise(function (res, rej) {
      var x = new XMLHttpRequest()
      x.open('GET', url)
      x.onload = function () {
        res(x.responseText)
      }
      x.onerror = function () {
        rej(new Error('xhr ' + url))
      }
      x.send()
    })
  }

  async function startWorker(mode) {
    if (mode === 'direct') return new Worker(base + 'worker.js')
    var src = await xhrText(base + 'worker.js')
    return new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })))
  }

  function talk(w, msg, timeoutMs) {
    return new Promise(function (res) {
      var to = setTimeout(function () {
        res({ ok: false, error: 'timeout after ' + timeoutMs + ' ms' })
      }, timeoutMs)
      w.onmessage = function (e) {
        if (e.data.type === 'step') return step(e.data.text)
        clearTimeout(to)
        res(e.data)
      }
      w.onerror = function (e) {
        clearTimeout(to)
        res({ ok: false, error: 'worker error: ' + (e.message || 'unknown (often a load failure)') })
      }
      w.postMessage(msg)
    })
  }

  async function idbCheck() {
    var out = {}
    try {
      if (navigator.storage && navigator.storage.persisted) out.persisted = await navigator.storage.persisted()
      if (navigator.storage && navigator.storage.estimate) {
        var est = await navigator.storage.estimate()
        out.quotaMb = Math.round(est.quota / 1048576)
        out.usageMb = Math.round(est.usage / 1048576)
      }
    } catch (e) {
      out.storageApi = 'fail: ' + e
    }
    try {
      var db = await new Promise(function (res, rej) {
        var r = indexedDB.open('nsn-embedding-spike', 1)
        r.onupgradeneeded = function () {
          r.result.createObjectStore('v')
        }
        r.onsuccess = function () {
          res(r.result)
        }
        r.onerror = function () {
          rej(r.error)
        }
      })
      var prev = await new Promise(function (res, rej) {
        var g = db.transaction('v').objectStore('v').get('marker')
        g.onsuccess = function () {
          res(g.result)
        }
        g.onerror = function () {
          rej(g.error)
        }
      })
      if (prev) {
        var arr = new Float32Array(prev.vectors)
        out.previousRun = prev.at + ' (pid ' + prev.page + ')'
        out.previousVectorsIntact = arr.length === 384 * 5000 && arr[12345] === 12345 % 997
      } else out.previousRun = 'none found'
      var vec = new Float32Array(384 * 5000)
      for (var i = 0; i < vec.length; i++) vec[i] = i % 997
      var t = performance.now()
      await new Promise(function (res, rej) {
        var tx = db.transaction('v', 'readwrite')
        tx.objectStore('v').put({ at: new Date().toISOString(), page: results.pageId, vectors: vec.buffer }, 'marker')
        tx.oncomplete = res
        tx.onerror = function () {
          rej(tx.error)
        }
      })
      out.wrote7_7MbMs = Math.round(performance.now() - t)
      db.close()
    } catch (e) {
      out.indexedDB = 'fail: ' + e
    }
    return out
  }

  async function runAll() {
    results = {
      pageId: Math.random().toString(36).slice(2, 8),
      userAgent: navigator.userAgent,
      deviceMemoryGb: navigator.deviceMemory,
      page: location.href,
    }
    step('IndexedDB check')
    results.indexedDB = await idbCheck()

    // 1. Can a worker start from a file URL? Can it read the bundled files with fetch() or only with XHR?
    step('probe: direct worker')
    var w
    try {
      w = await startWorker('direct')
      results.probeDirectWorker = await talk(w, { type: 'probe', base: base }, 15000)
      w.terminate()
    } catch (e) {
      results.probeDirectWorker = { error: 'new Worker threw: ' + e }
    }
    step('probe: blob worker')
    try {
      w = await startWorker('blob')
      results.probeBlobWorker = await talk(w, { type: 'probe', base: base }, 15000)
      w.terminate()
    } catch (e) {
      results.probeBlobWorker = { error: 'blob worker threw: ' + e }
    }

    // 2. Full run: try the plain setup first, then the fallbacks, until one passes
    var plans = [
      { label: 'direct worker + fetch', worker: 'direct', fetchMode: 'fetch' },
      { label: 'direct worker + xhr', worker: 'direct', fetchMode: 'xhr' },
      { label: 'blob worker + fetch', worker: 'blob', fetchMode: 'fetch' },
      { label: 'blob worker + xhr', worker: 'blob', fetchMode: 'xhr' },
    ]
    results.runs = []
    for (var i = 0; i < plans.length; i++) {
      var p = plans[i]
      step('run: ' + p.label)
      var heapBefore = performance.memory ? performance.memory.usedJSHeapSize : null
      try {
        w = await startWorker(p.worker)
        var r = await talk(w, { type: 'run', label: p.label, base: base, fetchMode: p.fetchMode, threads: 1, n: 16 }, 300000)
        w.terminate()
      } catch (e) {
        r = { cfg: p.label, ok: false, error: 'start failed: ' + e }
      }
      if (heapBefore !== null) r.pageJsHeapMb = +(performance.memory.usedJSHeapSize / 1048576).toFixed(1)
      results.runs.push(r)
      if (r.ok) break
    }
    results.status = results.runs.some(function (r) {
      return r.ok
    })
      ? 'PASS'
      : 'FAIL'
    dump()
  }

  function openPanel() {
    if (panel) {
      panel.style.display = 'flex'
      return
    }
    panel = document.createElement('div')
    panel.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;background:#111;color:#eee;display:flex;flex-direction:column;padding:12px;padding-top:max(12px,env(safe-area-inset-top));font:13px sans-serif'
    var bar = document.createElement('div')
    bar.style.cssText = 'display:flex;gap:8px;margin-bottom:8px'
    function btn(label, fn) {
      var b = document.createElement('button')
      b.textContent = label
      b.style.cssText = 'flex:1;padding:10px;font-size:15px;background:#333;color:#fff;border:1px solid #666;border-radius:6px'
      b.onclick = fn
      bar.appendChild(b)
      return b
    }
    var runBtn = btn('Run', async function () {
      runBtn.disabled = true
      try {
        await runAll()
      } catch (e) {
        results.fatal = String(e)
        dump()
      }
      runBtn.disabled = false
    })
    btn('Copy', function () {
      log.focus()
      log.select()
      try {
        document.execCommand('copy')
      } catch (e) {}
      if (navigator.clipboard) navigator.clipboard.writeText(log.value).catch(function () {})
    })
    btn('Close', function () {
      panel.style.display = 'none'
    })
    log = document.createElement('textarea')
    log.readOnly = true
    log.style.cssText = 'flex:1;width:100%;background:#000;color:#9f9;font:12px monospace;border:1px solid #444'
    log.value = 'Embedding spike. Press Run (takes up to a few minutes), then Copy and paste the text to Claude.'
    panel.appendChild(bar)
    panel.appendChild(log)
    document.body.appendChild(panel)
  }

  function addButton() {
    var b = document.createElement('button')
    b.textContent = 'Spike'
    b.style.cssText =
      'position:fixed;right:6px;bottom:calc(70px + env(safe-area-inset-bottom));z-index:2147483646;padding:6px 10px;font:12px sans-serif;background:#7a1fa2;color:#fff;border:none;border-radius:12px;opacity:.75'
    b.onclick = openPanel
    document.body.appendChild(b)
  }
  if (document.body) addButton()
  else document.addEventListener('DOMContentLoaded', addButton)
})()
