import { MODEL_PROFILES, ModelProfile, xhrReadFile } from '@standardnotes/semantic-search'

/**
 * The files the semantic search needs (worker script, model, ONNX Runtime wasm) are built by
 * packages/web/semantic-assets/build.sh and copied next to app.js as semantic/, with a manifest.json that names the
 * model. A build without them has no semantic search: the option is hidden.
 *
 * On Android the page is file:///android_asset/Web.bundle/src/index.html and app.js is in web-src/, so the files are
 * read from file:///android_asset/Web.bundle/src/web-src/semantic/ with XHR (the only way to read them there).
 */

export interface SemanticAssetsManifest {
  /** Model folder name under models/, e.g. "all-MiniLM-L6-v2" */
  model: string
  /** Worker script, relative to the semantic/ folder */
  worker: string
  /** ONNX Runtime's wasm, relative to the semantic/ folder */
  wasm: string
}

export interface SemanticAssets {
  baseUrl: string
  workerUrl: string
  wasmUrl: string
  localModelPath: string
  profile: ModelProfile
}

/** The folder that holds app.js, as an absolute URL ending in a slash */
export function appScriptFolderUrl(): string {
  const scripts = Array.from(document.getElementsByTagName('script'))
  const app = scripts.find((s) => /(^|\/)app\.js(\?.*)?$/.test(s.getAttribute('src') || ''))
  const src = app ? app.src : window.location.href
  return new URL('.', src).href
}

export async function loadSemanticAssets(
  baseUrl = new URL('semantic/', appScriptFolderUrl()).href,
): Promise<SemanticAssets | undefined> {
  let manifest: SemanticAssetsManifest
  try {
    const bytes = await xhrReadFile(baseUrl + 'manifest.json')
    manifest = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
  const profile = Object.values(MODEL_PROFILES).find((p) => p.name === manifest.model) as ModelProfile | undefined
  if (!profile) {
    console.error(`Semantic search: unknown model ${manifest.model} in manifest.json`)
    return undefined
  }
  return {
    baseUrl,
    workerUrl: new URL(manifest.worker, baseUrl).href,
    wasmUrl: new URL(manifest.wasm, baseUrl).href,
    localModelPath: new URL('models/', baseUrl).href,
    profile,
  }
}
