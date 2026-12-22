// Entry of the semantic search worker (dist/embedding.worker.js). build.sh bundles it with Transformers.js into one
// classic script, with ONNX Runtime's WebGPU build swapped for its plain wasm build.
import * as transformers from '@huggingface/transformers'
import { startEmbeddingWorker } from '../../semantic-search/src/Worker/WorkerHost'

startEmbeddingWorker(transformers, self)
