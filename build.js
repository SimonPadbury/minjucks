const fs = require('fs').promises;
const path = require('path');
const { execSync } = require('child_process');
const nunjucks = require('nunjucks');
const fastGlob = require('fast-glob');
const grayMatter = require('gray-matter');
const MarkdownIt = require('markdown-it');
const markdownItAnchor = require('markdown-it-anchor');
const markdownItAttrs = require('markdown-it-attrs');
const markdownItFootnote = require('markdown-it-footnote');

const md = new MarkdownIt({
  html: true,          // allow HTML in Markdown
  linkify: true,
  typographer: true
})
  .use(markdownItAnchor, { permalink: false })
  .use(markdownItAttrs)
  .use(markdownItFootnote);

const SRC = 'src';
const DEST = 'docs';

// Blog configuration (can also be overridden from metadata.json)
const BLOG = {
  postsGlob: 'pages/blog/**/*.{md,njk}',
  indexIgnore: [
    'pages/blog/index.{md,njk}',
    'pages/blog/archive/index.{md,njk}'   // archive index is generated
  ],
  perPage: 5,                           // posts per blog index page
  postsPerRecent: 5                     // default for recent-posts partial
};

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────

function getUrl(relPath) {
  let clean = relPath
    .replace(/^pages\//, '')
    .replace(/\.(njk|md)$/, '')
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

function slugify(str) {
  return String(str)
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function formatDate(date) {
  if (!(date instanceof Date) || isNaN(date)) return '';
  return date.toLocaleDateString('en-GB', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

function getPostDate(frontMatter, filePath) {
  // 1. Prefer explicit date in YAML frontmatter
  if (frontMatter.date) {
    const d = new Date(frontMatter.date);
    if (!isNaN(d.getTime())) return d;
  }

  // 2. Optional: try to parse YYYY-MM-DD from the filename
  const base = path.basename(filePath, path.extname(filePath));
  const match = base.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    const d = new Date(match[1]);
    if (!isNaN(d.getTime())) return d;
  }

  // 3. Fallback – current time (or you could use fs.stat mtime)
  return new Date();
}

// Simple excerpt helper (first ~200 chars of plain text)
function makeExcerpt(content, frontMatter) {
  if (frontMatter.excerpt) return frontMatter.excerpt;
  const plain = content
    .replace(/```[\s\S]*?```/g, '')          // strip code blocks
    .replace(/[#>*_`\[\]()!-]/g, ' ')        // rough markdown strip
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 200 ? plain.slice(0, 200).trim() + '…' : plain;
}

// ──────────────────────────────────────────────
// Global data
// ──────────────────────────────────────────────

let globalData = {
  site: { title: 'Untitled Site', description: '' },
  version: '0.0.0',
  posts: [],
  tags: {},
  tagList: [],
  archives: {},
  archiveList: []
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

    // Allow blog settings to be overridden from metadata.json
    if (data.blog) {
      Object.assign(BLOG, data.blog);
    }

    console.log(`Global data loaded: ${globalData.site.title} v${globalData.version}`);
  } catch (err) {
    console.warn('Warning: Could not load metadata.json — using defaults');
    console.warn(err.message);
  }

  return globalData;
}

// ──────────────────────────────────────────────
// Collect blog posts + tags
// ──────────────────────────────────────────────

async function collectPosts(data = globalData) {
  const files = await fastGlob(path.join(SRC, BLOG.postsGlob), {
    onlyFiles: true,
    ignore: BLOG.indexIgnore.map(p => path.join(SRC, p))
  });

  const posts = [];

  for (const file of files) {
    const relPath = path.relative(SRC, file);
    const raw = await fs.readFile(file, 'utf-8');
    const { data: fm, content } = grayMatter(raw);

    // Skip drafts in production builds
    if (fm.draft && process.env.NODE_ENV !== 'development') continue;

    const date = getPostDate(fm, file);
    const url = getUrl(relPath);

    posts.push({
      ...fm,
      title: fm.title || 'Untitled',
      description: fm.description || '',
      date,
      dateISO: date.toISOString().slice(0, 10),
      dateFormatted: formatDate(date),
      url,
      relPath,
      excerpt: makeExcerpt(content, fm),
      tags: Array.isArray(fm.tags) ? fm.tags : (fm.tags ? [fm.tags] : [])
    });
  }

  // Newest first
  posts.sort((a, b) => b.date - a.date);

  // Build tags map
  const tags = {};
  for (const post of posts) {
    for (const tag of post.tags) {
      const slug = slugify(tag);
      if (!tags[slug]) {
        tags[slug] = { name: tag, slug, posts: [] };
      }
      tags[slug].posts.push(post);
    }
  }

  // Build archives by year folder (prefer pages/blog/YYYY/…; fall back to post date year)
  const archives = {};
  for (const post of posts) {
    let archiveKey = null;

    // 1. Prefer explicit year subfolder under blog/
    const folderMatch = post.relPath.match(/^pages\/blog\/(\d{4})\//);
    if (folderMatch) {
      archiveKey = folderMatch[1];
    } else if (post.date instanceof Date && !isNaN(post.date)) {
      // 2. Fall back to the year from the post date
      archiveKey = String(post.date.getFullYear());
    }

    if (archiveKey) {
      if (!archives[archiveKey]) {
        archives[archiveKey] = {
          name: archiveKey,
          slug: archiveKey,
          posts: []
        };
      }
      archives[archiveKey].posts.push(post);
      // Also attach the archive key to the post for convenience in templates
      post.archive = archiveKey;
    }
  }

  data.posts = posts;
  data.tags = tags;
  data.tagList = Object.values(tags).sort((a, b) => a.name.localeCompare(b.name));
  data.archives = archives;
  // Alphanumeric (numeric-aware) order of folder / year names
  data.archiveList = Object.values(archives).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true })
  );

  console.log(
    `Collected ${posts.length} blog post(s), ${data.tagList.length} tag(s), ` +
    `${data.archiveList.length} archive(s)`
  );
  return data;
}

// ──────────────────────────────────────────────
// Nunjucks environment + filters
// ──────────────────────────────────────────────

const njEnv = nunjucks.configure(SRC, {
  autoescape: true,
  noCache: true,
  trimBlocks: true,
  lstripBlocks: true
});

// Useful filters for templates
njEnv.addFilter('slice', (arr, start, end) => {
  if (!Array.isArray(arr)) return [];
  return arr.slice(start, end);
});

njEnv.addFilter('slugify', slugify);

njEnv.addFilter('date', (value, fmt) => {
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d)) return '';
  if (fmt === 'iso') return d.toISOString().slice(0, 10);
  return formatDate(d);
});

// ──────────────────────────────────────────────
// Render a single page (.njk or .md)
// ──────────────────────────────────────────────

async function renderPage(srcFile, data = globalData) {
  const relPath = path.relative(SRC, srcFile);
  const ext = path.extname(srcFile).toLowerCase();
  const fileContent = await fs.readFile(srcFile, 'utf-8');
  const { data: frontMatter, content: rawContent } = grayMatter(fileContent);

  const isPost = relPath.startsWith('pages/blog/') &&
                 !relPath.endsWith('/index.njk') &&
                 !relPath.endsWith('/index.md');

  // Build the shared context
  const context = {
    ...data,
    page: {
      title: frontMatter.title || data.site?.title || 'Untitled Page',
      description: frontMatter.description || data.site?.description || '',
      url: getUrl(relPath),
      isHome: relPath === 'pages/index.njk' ||
              relPath === 'pages/index.md' ||
              relPath.endsWith('/index.njk') ||
              relPath.endsWith('/index.md'),
      isPost,
      ...frontMatter
    },
    year: new Date().getFullYear(),
    content: ''
  };

  // Attach prev / next for blog posts
  if (isPost && Array.isArray(data.posts) && data.posts.length) {
    const idx = data.posts.findIndex(p => p.relPath === relPath);
    if (idx !== -1) {
      // posts are newest-first, so next = newer, prev = older
      context.page.next = data.posts[idx - 1] || null;
      context.page.prev = data.posts[idx + 1] || null;
      // also expose the full post object for convenience
      context.page = data.posts[idx];
    }
  }

  let renderedContent;

  if (ext === '.md') {
    renderedContent = md.render(rawContent);
  } else {
    renderedContent = njEnv.renderString(rawContent, context);
  }

  // Wrap in layout
  const layoutPath = frontMatter.layout || '_includes/layout.njk';
  context.content = renderedContent;

  const html = njEnv.render(layoutPath, context);
  const outRel = getOutputPath(relPath);

  return { html, outRel, relPath };
}

// ──────────────────────────────────────────────
// Build paginated blog index
// ──────────────────────────────────────────────

async function buildBlogIndex(data = globalData) {
  const posts = data.posts || [];
  const perPage = BLOG.perPage || 5;
  const totalPages = Math.max(1, Math.ceil(posts.length / perPage));

  // Prefer a dedicated template if it exists, otherwise fall back to pages/blog/index.njk
  let template = 'pages/blog/index.njk';
  try {
    await fs.access(path.join(SRC, template));
  } catch {
    // fallback – you can create _includes/blog-index.njk later
    template = '_includes/blog-index.njk';
  }

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const start = (pageNum - 1) * perPage;
    const pagePosts = posts.slice(start, start + perPage);

    const pagination = {
      page: pageNum,
      totalPages,
      perPage,
      totalPosts: posts.length,
      prev: pageNum > 1
        ? (pageNum === 2 ? '/blog/' : `/blog/page/${pageNum - 1}/`)
        : null,
      next: pageNum < totalPages ? `/blog/page/${pageNum + 1}/` : null,
      pages: Array.from({ length: totalPages }, (_, i) => ({
        number: i + 1,
        url: i === 0 ? '/blog/' : `/blog/page/${i + 1}/`,
        current: i + 1 === pageNum
      }))
    };

    const context = {
      ...data,
      page: {
        title: pageNum === 1 ? 'Blog' : `Blog – page ${pageNum}`,
        description: data.site?.description || '',
        url: pageNum === 1 ? '/blog/' : `/blog/page/${pageNum}/`,
        isBlogIndex: true
      },
      posts: pagePosts,          // the slice for this page
      allPosts: posts,           // full list if needed
      pagination,
      year: new Date().getFullYear(),
      content: ''                // layout may still expect it
    };

    let html;
    try {
      html = njEnv.render(template, context);
    } catch (err) {
      // Very minimal fallback so the build never crashes
      console.warn(`Blog index template missing or broken (${template}). Using minimal fallback.`);
      html = `<!DOCTYPE html><html><head><title>${context.page.title}</title></head>
<body><h1>${context.page.title}</h1>
<ul>${pagePosts.map(p => `<li><a href="${p.url.replace(/^\//, '')}">${p.title}</a> – ${p.dateFormatted}</li>`).join('')}</ul>
</body></html>`;
    }

    const outRel = pageNum === 1
      ? 'blog/index.html'
      : path.join('blog', 'page', String(pageNum), 'index.html');

    const outFile = path.join(DEST, outRel);
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, html);

    console.log(`  blog index page ${pageNum}/${totalPages} → ${outRel}`);
  }
}

// ──────────────────────────────────────────────
// Build tag pages
// ──────────────────────────────────────────────

async function buildTagPages(data = globalData) {
  const tags = data.tags || {};
  const tagList = data.tagList || [];

  // /tags/ overview
  const tagsIndexContext = {
    ...data,
    page: {
      title: 'Tags',
      description: 'All tags',
      url: '/tags/',
      isTagsIndex: true
    },
    year: new Date().getFullYear()
  };

  let tagsHtml;
  try {
    tagsHtml = njEnv.render('_includes/tags-index.njk', tagsIndexContext);
  } catch {
    // Minimal fallback
    tagsHtml = `<!DOCTYPE html><html><head><title>Tags</title></head><body>
<h1>Tags</h1>
<ul>${tagList.map(t => `<li><a href="tags/${t.slug}/">${t.name}</a> (${t.posts.length})</li>`).join('')}</ul>
</body></html>`;
  }

  const tagsIndexPath = path.join(DEST, 'tags/index.html');
  await fs.mkdir(path.dirname(tagsIndexPath), { recursive: true });
  await fs.writeFile(tagsIndexPath, tagsHtml);
  console.log('  tags index → tags/index.html');

  // Individual tag pages
  for (const tag of tagList) {
    const context = {
      ...data,
      page: {
        title: `Tag: “${tag.name}”`,
        description: `Posts tagged “${tag.name}”`,
        url: `/tags/${tag.slug}/`,
        isTagPage: true
      },
      tag,
      posts: tag.posts,          // already newest-first
      year: new Date().getFullYear()
    };

    let html;
    try {
      html = njEnv.render('_includes/tag.njk', context);
    } catch {
      html = `<!DOCTYPE html><html><head><title>${context.page.title}</title></head><body>
<h1>${context.page.title}</h1>
<ul>${tag.posts.map(p => `<li><a href="${p.url.replace(/^\//, '')}">${p.title}</a> – ${p.dateFormatted}</li>`).join('')}</ul>
</body></html>`;
    }

    const outRel = path.join('tags', tag.slug, 'index.html');
    const outFile = path.join(DEST, outRel);
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, html);
    console.log(`  tag “${tag.name}” → ${outRel}`);
  }
}

// ──────────────────────────────────────────────
// Build archive index (and optional per-year pages)
// ──────────────────────────────────────────────

async function buildArchivePages(data = globalData) {
  const archiveList = data.archiveList || [];

  // Main archive index: /blog/archive/
  const archiveIndexContext = {
    ...data,
    page: {
      title: 'Archive',
      description: 'Posts grouped by year',
      url: '/blog/archive/',
      isArchiveIndex: true
    },
    archiveList,
    year: new Date().getFullYear()
  };

  let archiveHtml;
  try {
    archiveHtml = njEnv.render('_includes/archive.njk', archiveIndexContext);
  } catch (err) {
    console.warn('Archive template missing or broken (_includes/archive.njk). Using minimal fallback.');
    console.warn(err.message);
    archiveHtml = `<!DOCTYPE html><html><head><title>Archive</title></head><body>
<h1>Archive</h1>
${archiveList.map(a => `
  <h2>${a.name}</h2>
  <ul>${a.posts.map(p =>
    `<li><a href="${p.url.replace(/^\//, '')}">${p.title}</a> – ${p.dateFormatted}</li>`
  ).join('')}</ul>
`).join('')}
</body></html>`;
  }

  const archiveIndexPath = path.join(DEST, 'blog/archive/index.html');
  await fs.mkdir(path.dirname(archiveIndexPath), { recursive: true });
  await fs.writeFile(archiveIndexPath, archiveHtml);
  console.log('  archive index → blog/archive/index.html');

  // Optional: dedicated year pages at /blog/YYYY/ (only when we have posts for that year)
  // These act as “sub-feeds”. Skip if the year folder already has its own index.njk/md
  // (in that case the normal page renderer will have produced it).
  for (const archive of archiveList) {
    const yearIndexCandidates = [
      path.join(SRC, 'pages/blog', archive.slug, 'index.njk'),
      path.join(SRC, 'pages/blog', archive.slug, 'index.md')
    ];
    let hasUserIndex = false;
    for (const candidate of yearIndexCandidates) {
      try {
        await fs.access(candidate);
        hasUserIndex = true;
        break;
      } catch { /* does not exist */ }
    }
    if (hasUserIndex) continue;

    const context = {
      ...data,
      page: {
        title: `Archive: ${archive.name}`,
        description: `Posts from ${archive.name}`,
        url: `/blog/${archive.slug}/`,
        isArchiveYear: true
      },
      archive,
      posts: archive.posts,   // already newest-first
      year: new Date().getFullYear()
    };

    let html;
    try {
      // Re-use the same archive template; it can detect isArchiveYear if desired
      html = njEnv.render('_includes/archive.njk', context);
    } catch {
      html = `<!DOCTYPE html><html><head><title>${context.page.title}</title></head><body>
<h1>${context.page.title}</h1>
<ul>${archive.posts.map(p =>
  `<li><a href="${p.url.replace(/^\//, '')}">${p.title}</a> – ${p.dateFormatted}</li>`
).join('')}</ul>
</body></html>`;
    }

    const outRel = path.join('blog', archive.slug, 'index.html');
    const outFile = path.join(DEST, outRel);
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, html);
    console.log(`  archive “${archive.name}” → ${outRel}`);
  }
}

// ──────────────────────────────────────────────
// Build all pages (regular pages + posts)
// ──────────────────────────────────────────────

async function buildAllPages(data = globalData) {
  const pageFiles = await fastGlob(
    path.join(SRC, 'pages/**/*.{njk,md}'),
    { onlyFiles: true }
  );

  if (pageFiles.length === 0) {
    console.warn('No pages found in src/pages/');
    return [];
  }

  const results = [];

  // Skip generated indexes – they are produced by buildBlogIndex / buildArchivePages
  const filesToRender = pageFiles.filter(f => {
    const rel = path.relative(SRC, f);
    return !(
      rel === 'pages/blog/index.njk' ||
      rel === 'pages/blog/index.md' ||
      rel === 'pages/blog/archive/index.njk' ||
      rel === 'pages/blog/archive/index.md'
    );
  });

  for (const file of filesToRender) {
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
// Build a single page (incremental – used by dev.js)
// ──────────────────────────────────────────────

async function buildOnePage(srcFile, data = globalData) {
  try {
    // Re-collect posts so prev/next and recent lists stay correct
    await collectPosts(data);

    const { html, outRel, relPath } = await renderPage(srcFile, data);
    const outFile = path.join(DEST, outRel);

    await fs.mkdir(path.dirname(outFile), { recursive: true });
    await fs.writeFile(outFile, html);

    console.log(`  rendered: ${relPath} → ${outRel}`);

    // If a blog post changed, also refresh the blog index, tags & archives
    if (relPath.startsWith('pages/blog/')) {
      await buildBlogIndex(data);
      await buildTagPages(data);
      await buildArchivePages(data);
    }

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
  await collectPosts(globalData);

  // 1. Clean destination
  await fs.rm(DEST, { recursive: true, force: true });
  await fs.mkdir(DEST, { recursive: true });

  // 2. Static assets
  await copyStaticAssets();

  // 3. CSS
  await buildCss();

  // 4. Regular pages + individual posts
  console.log('Rendering pages...');
  await buildAllPages(globalData);

  // 5. Paginated blog index
  console.log('Building blog index...');
  await buildBlogIndex(globalData);

  // 6. Tag pages
  console.log('Building tag pages...');
  await buildTagPages(globalData);

  // 7. Archive pages (year groups)
  console.log('Building archive pages...');
  await buildArchivePages(globalData);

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
  collectPosts,
  renderPage,
  buildOnePage,
  buildAllPages,
  buildBlogIndex,
  buildTagPages,
  buildArchivePages,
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
