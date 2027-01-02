const fs = require('fs').promises;
const path = require('path');
const { execSync } = require('child_process');
const nunjucks = require('nunjucks');
const fastGlob = require('fast-glob');
const grayMatter = require('gray-matter');
const MarkdownIt = require('markdown-it');
const markdownItAnchor = require('markdown-it-anchor');
const markdownItAttrs = require('markdown-it-attrs');
const markdownItFootnote = require("markdown-it-footnote");

const md = new MarkdownIt({
  html: true,          // allow HTML in Markdown
  linkify: true,
  typographer: true
})
.use(markdownItAnchor, { permalink: false })  // or enable permalinks if desired
  .use(markdownItAttrs)
  .use(markdownItFootnote);

const SRC = 'src';
const DEST = 'docs';

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────

function getUrl(relPath) {
  let clean = relPath
    .replace(/^pages\//, '')
    .replace(/\.(njk|md)$/, '')   // ← support both
    .replace(/\/index$/, '');

  if (clean === 'index' || clean === '') return '/';
  return '/' + clean + '/';
}

function getOutputPath(relPath) {
  let cleanPath = relPath
    .replace(/^pages\//, '')
    .replace(/\.(njk|md)$/, '');

  if (cleanPath === 'index' || cleanPath === '') {
    return 'index.html';
  }
  return path.join(cleanPath, 'index.html');
}

// ──────────────────────────────────────────────
// Global data
// ──────────────────────────────────────────────

let globalData = {
  site: { title: 'Untitled Site', description: '', baseUrl: '/' },
  version: '0.0.0'
};

async function loadGlobalData() {
  try {
    const metadataPath = path.join(SRC, 'data/metadata.json');
    const raw = await fs.readFile(metadataPath, 'utf-8');
    const data = JSON.parse(raw);

    globalData = {
      ...globalData,
      ...data,
      site: { ...globalData.site, ...data?.site }
    };

    const envBaseUrl = process.env.BASE_URL;
    if (envBaseUrl) {
      globalData.site.baseUrl = envBaseUrl.endsWith('/') ? envBaseUrl : envBaseUrl + '/';
      console.log(`✅ Using BASE_URL override: ${globalData.site.baseUrl}`);
    } else {
      console.log(`Using default baseUrl: ${globalData.site.baseUrl}`);
    }

    console.log(`Global data loaded: ${globalData.site.title} v${globalData.version}`);
  } catch (err) {
    console.warn('Warning: Could not load metadata.json — using defaults');
    console.warn(err.message);
  }

  return globalData;
}

// ──────────────────────────────────────────────
// Nunjucks environment
// ──────────────────────────────────────────────

const njEnv = nunjucks.configure(SRC, {
  autoescape: true,
  noCache: true,          // important for development
  trimBlocks: true,
  lstripBlocks: true
});

// ──────────────────────────────────────────────
// Render a single page (.njk or .md)
// ──────────────────────────────────────────────

async function renderPage(srcFile, data = globalData) {
  const relPath = path.relative(SRC, srcFile);
  const ext = path.extname(srcFile).toLowerCase();
  const fileContent = await fs.readFile(srcFile, 'utf-8');
  const { data: frontMatter, content: rawContent } = grayMatter(fileContent);

  // Build the shared context
  const context = {
    ...data,
    baseUrl: data.site.baseUrl,
    page: {
      title: frontMatter.title || data.site?.title || 'Untitled Page',
      description: frontMatter.description || data.site?.description || '',
      url: getUrl(relPath),
      isHome: relPath === 'pages/index.njk' || 
              relPath === 'pages/index.md' ||
              relPath.endsWith('/index.njk') ||
              relPath.endsWith('/index.md'),
      ...frontMatter
    },
    year: new Date().getFullYear(),
    content: ''
  };

  let renderedContent;

  if (ext === '.md') {
    // Markdown → HTML
    renderedContent = md.render(rawContent);
  } else {
    // Nunjucks (existing behaviour)
    renderedContent = njEnv.renderString(rawContent, context);
  }

  // Wrap in layout (works for both)
  const layoutPath = frontMatter.layout || '_includes/layout.njk';
  context.content = renderedContent;

  const html = njEnv.render(layoutPath, context);
  const outRel = getOutputPath(relPath);   // already handles both extensions

  return { html, outRel, relPath };
}
// ──────────────────────────────────────────────
// Build all pages
// ──────────────────────────────────────────────

async function buildAllPages(data = globalData) {
  const pageFiles = await fastGlob(
    path.join(SRC, 'pages/**/*.{njk,md}'),
    { onlyFiles: true }
  );

  if (pageFiles.length === 0) {
    console.warn('No .njk pages found in src/pages/');
    return [];
  }

  const results = [];

  for (const file of pageFiles) {
    try {
      const { html, outRel, relPath } = await renderPage(file, data);
      const outFile = path.join(DEST, outRel);

      await fs.mkdir(path.dirname(outFile), { recursive: true });
      await fs.writeFile(outFile, html);

      console.log(`  rendered: ${relPath} → ${outRel}`);
      results.push({ src: file, out: outRel });
    } catch (err) {
      console.error(`Render error in ${path.relative(SRC, file)}:`);
      console.error(err.message);
    }
  }

  return results;
}

// ──────────────────────────────────────────────
// Build a single page (incremental)
// ──────────────────────────────────────────────

async function buildOnePage(srcFile, data = globalData) {
  try {
    const { html, outRel, relPath } = await renderPage(srcFile, data);
    const outFile = path.join(DEST, outRel);

    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, html);

    console.log(`  rendered: ${relPath} → ${outRel}`);
    return outRel;
  } catch (err) {
    console.error(`Render error in ${path.relative(SRC, srcFile)}:`);
    console.error(err.message);
    return null;
  }
}

// ──────────────────────────────────────────────
// CSS
// ──────────────────────────────────────────────

async function buildCss() {
  try {
    execSync(
      'npx postcss src/css/styles.css -o docs/css/styles.min.css --verbose',
      { stdio: 'inherit' }
    );
    console.log('CSS built → docs/css/styles.min.css');
  } catch (err) {
    console.error('CSS build failed:');
    console.error(err.message);
    throw err;
  }
}

// ──────────────────────────────────────────────
// Static assets
// ──────────────────────────────────────────────

const STATIC_PATTERNS = [
  'css/other/**/*.{css}',
  'js/**/*.{js,mjs}',
  'img/**/*.{png,jpg,jpeg,gif,svg,webp,avif,ico}',
  'fonts/**/*.{woff,woff2,ttf,otf,eot}',
  '*.{ico,png,xml,txt,json,webmanifest,robots.txt}'
];

async function copyStaticAssets() {
  console.log('Copying static assets...');

  for (const pattern of STATIC_PATTERNS) {
    const files = await fastGlob(path.join(SRC, pattern), { onlyFiles: true });
    for (const srcFile of files) {
      await copyOneStatic(srcFile);
    }
  }
}

async function copyOneStatic(srcFile) {
  const relPath = path.relative(SRC, srcFile);
  const destFile = path.join(DEST, relPath);

  await fs.mkdir(path.dirname(destFile), { recursive: true });
  await fs.copyFile(srcFile, destFile);
  console.log(`  copied: ${relPath}`);
  return relPath;
}

// ──────────────────────────────────────────────
// Full clean build
// ──────────────────────────────────────────────

async function fullBuild() {
  console.time('Build completed');

  await loadGlobalData();

  // 1. Clean destination
  await fs.rm(DEST, { recursive: true, force: true });
  await fs.mkdir(DEST, { recursive: true });

  // 2. Static assets
  await copyStaticAssets();

  // 3. CSS
  await buildCss();

  // 4. All pages
  console.log('Rendering pages...');
  await buildAllPages(globalData);

  console.timeEnd('Build completed');
  console.log('Build finished successfully.');
}

// ──────────────────────────────────────────────
// Exports (used by dev.js)
// ──────────────────────────────────────────────

module.exports = {
  SRC,
  DEST,
  loadGlobalData,
  renderPage,
  buildOnePage,
  buildAllPages,
  buildCss,
  copyOneStatic,
  copyStaticAssets,
  fullBuild,
  get globalData() { return globalData; }
};

// ──────────────────────────────────────────────
// CLI entry point
// ──────────────────────────────────────────────

if (require.main === module) {
  fullBuild().catch(err => {
    console.error('Build script error:');
    console.error(err);
    process.exit(1);
  });
}