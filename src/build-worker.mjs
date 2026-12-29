// Turns one shape into triangles on its own CPU core. The result goes to the
// cache file, which the main thread then reads.
import { workerData } from 'node:worker_threads';
import { buildGeometry } from './geometry.mjs';

buildGeometry(workerData.shape, workerData.cacheDir);
