#!/usr/bin/env node
// Bundles the renderer into src/renderer/dist/app.js (and its CSS, if any is
// ever imported). The bundle is a classic script so index.html keeps
// <script src="dist/app.js"> and the CSP stays script-src 'self'.
//
//   node scripts/build-renderer.mjs           one-shot build
//   node scripts/build-renderer.mjs --watch   rebuild on change
//   node scripts/build-renderer.mjs --dev     inline sourcemaps, no minify

import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const dev = process.argv.includes('--dev');

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ['src/renderer/app.js'],
  outfile: 'src/renderer/dist/app.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome130'],
  charset: 'utf8',
  sourcemap: dev ? 'inline' : false,
  minify: !dev,
  legalComments: 'none',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[renderer] watching src/renderer/app.js');
} else {
  await esbuild.build(options);
}
