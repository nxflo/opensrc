// leaflet.heat (and other Leaflet plugins) are UMD/IIFE modules that read a
// free `L` identifier expecting browser globals. Under Bun bundling, that
// identifier is undefined. Importing this module before any Leaflet plugin
// guarantees `globalThis.L` is set.
import L from 'leaflet'
;(globalThis as unknown as { L?: typeof L }).L = L
export {}
