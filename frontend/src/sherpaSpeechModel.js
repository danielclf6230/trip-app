import { initASRModule } from "@sherpaw/asr";

async function modelFile(url, cache) {
  const saved = await cache?.match(url).catch(() => {});
  if (saved) return new Uint8Array(await saved.arrayBuffer());
  const response = await fetch(url);
  if (!response.ok) throw new Error("Couldn’t download the speech model.");
  if (cache) void cache.put(url, response.clone()).catch(() => {});
  return new Uint8Array(await response.arrayBuffer());
}

export async function loadSherpaModel({ base, files, cacheName }, createRecognizer) {
  const [module, cache] = await Promise.all([
    initASRModule(),
    globalThis.caches?.open(cacheName).catch(() => {}),
  ]);
  const loadedFiles = [];
  try {
    // Keep only one downloaded file in flight while loading the WASM file system.
    for (const name of files) {
      const data = await modelFile(base + name, cache);
      module.FS_createDataFile("/", name, data, true, false, true);
      loadedFiles.push(name);
    }
    const recognizer = createRecognizer(module);
    if (!recognizer.handle) throw new Error("Couldn’t start speech recognition.");
    return recognizer;
  } finally {
    for (const name of loadedFiles) module.FS_unlink("/" + name);
  }
}
