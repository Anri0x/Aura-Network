import {build} from 'esbuild';
await build({entryPoints:['home-assistant-preview/nova-entry.tsx'],bundle:true,outfile:'home-assistant-preview/nova.js',jsx:'automatic',nodePaths:[new URL('./node_modules',import.meta.url).pathname],define:{'process.env.NODE_ENV':'"production"'}});
