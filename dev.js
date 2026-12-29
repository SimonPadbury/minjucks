const browserSync = require('browser-sync').create();
const path = require('path');
const {
  loadGlobalData,
  buildOnePage,
  buildAllPages,
  buildCss,
  copyOneStatic,
  fullBuild,
  SRC
} = require('./build');

// ──────────────────────────────────────────────
// Initial full build
// ──────────────────────────────────────────────

console.log('→ Performing initial full build...');
try {
  // We use the exported fullBuild so everything stays in sync
  require('child_process').execSync('node build.js', { stdio: 'inherit' });
  console.log('Initial build complete.\n');
} catch (err) {
  console.error('Initial build failed:', err.message);
  process.exit(1);
}

// ──────────────────────────────────────────────
// BrowserSync
// ──────────────────────────────────────────────

browserSync.init({
  server: {
    baseDir: 'docs',
    index: 'index.html'
  },
  open: true,
  notify: false,
  ui: false,
  ghostMode: false
});

// ──────────────────────────────────────────────
// Watchers – Incremental
// ──────────────────────────────────────────────

// 1. CSS → rebuild CSS only + live inject
browserSync.watch('src/**/*.css').on('change', (filepath) => {
  console.log(`\nCSS change detected: ${filepath}`);
  console.log('→ Rebuilding CSS only...');

  buildCss()
    .then(() => {
      console.log('CSS rebuilt successfully');
      browserSync.reload('*.css');
    })
    .catch(err => {
      console.error('CSS rebuild failed');
      browserSync.notify('CSS build failed — check terminal', 6000);
    });
});

// 2. Single page change → rebuild only that page
browserSync.watch('src/pages/**/*.{njk,md}').on('change', async (filepath) => {
  console.log(`\nPage change detected: ${filepath}`);
  console.log('→ Rebuilding single page...');

  try {
    await loadGlobalData();
    const outRel = await buildOnePage(filepath);

    if (outRel) {
      console.log('Single page rebuild complete.');
      browserSync.reload(outRel);
    }
  } catch (err) {
    console.error('Page rebuild failed:', err.message);
    browserSync.notify('Page build failed — check terminal', 6000);
  }
});

// 3. Changes to layouts & partials → rebuild ALL pages
browserSync.watch('src/_includes/**/*.njk').on('change', async (filepath) => {
  console.log(`\nLayout/partial change detected: ${filepath}`);
  console.log('→ Rebuilding all pages...');

  try {
    await loadGlobalData();
    await buildAllPages();
    console.log('All pages rebuilt.');
    browserSync.reload();
  } catch (err) {
    console.error('Pages rebuild failed:', err.message);
    browserSync.notify('Build failed — check terminal', 6000);
  }
});

// 4. Global data → rebuild ALL pages
browserSync.watch('src/data/**/*.{json,js}').on('change', async (filepath) => {
  console.log(`\nData change detected: ${filepath}`);
  console.log('→ Rebuilding all pages...');

  try {
    await loadGlobalData();
    await buildAllPages();
    console.log('All pages rebuilt with new data.');
    browserSync.reload();
  } catch (err) {
    console.error('Pages rebuild failed:', err.message);
    browserSync.notify('Build failed — check terminal', 6000);
  }
});

// 5. Static assets (JS, images, fonts, root files) → copy only the changed file
const staticWatchGlobs = [
  'src/js/**/*',
  'src/img/**/*',
  'src/fonts/**/*',
  'src/css/other/**/*',
  'src/*.{ico,png,xml,txt,json,webmanifest,robots.txt}'
];

browserSync.watch(staticWatchGlobs).on('change', async (filepath) => {
  console.log(`\nStatic asset change detected: ${filepath}`);
  console.log('→ Copying single file...');

  try {
    const rel = await copyOneStatic(filepath);
    console.log('Static file copied.');
    browserSync.reload();          // full reload is safest for JS/images
  } catch (err) {
    console.error('Copy failed:', err.message);
    browserSync.notify('Copy failed — check terminal', 6000);
  }
});

// Optional: also handle new files being added
browserSync.watch('src/pages/**/*.{njk,md}').on('add', async (filepath) => {
  console.log(`\nNew page added: ${filepath}`);
  await loadGlobalData();
  await buildOnePage(filepath);
  browserSync.reload();
});

console.log('Watching for changes (incremental mode)...');
console.log('  • Page change     → rebuild only that page');
console.log('  • Layout/partial  → rebuild all pages');
console.log('  • Data change     → rebuild all pages');
console.log('  • CSS change      → rebuild CSS + inject');
console.log('  • Static asset    → copy only that file\n');