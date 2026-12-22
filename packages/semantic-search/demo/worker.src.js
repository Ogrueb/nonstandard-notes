// The embedding worker, the same as the app's: Transformers.js plus the library's worker side. Bundled by build.mjs.
import * as transformers from '@huggingface/transformers'
import { startEmbeddingWorker } from '../src/Worker/WorkerHost'

startEmbeddingWorker(transformers, self)
