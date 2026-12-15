// Build step run by Vercel on every deploy (also after "Save & publish" in the admin panel).
//
// 1. Copies the site into dist/.
// 2. Writes every page twice: English at /page.html and Arabic at /ar/page.html,
//    each with its own lang/dir, title, description, canonical and hreflang links.
// 3. Writes one page per brand: /brands/<key>.html and /ar/brands/<key>.html.
// 4. Runs app.js on each page (in jsdom) so the products, brands and texts that the
//    browser normally fills in with JavaScript are already in the HTML that search
//    engines download. app.js still runs in the browser and re-renders the same content.
// 5. Writes sitemap.xml with both languages.
//
// If a page fails to pre-render, it is still written (without pre-rendered content),
// so a mistake in data.js never takes the site down.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'dist');
const SITE = 'https://www.egygulf-foods.com';
const PAGES = ['index', 'about', 'products', 'certifications', 'export', 'contact', 'offers'];
const PAGE_LINK = /^(index|about|products|certifications|export|contact|offers|brand|brands|products-candy|products-snacks)\.html([?#].*)?$/;
const EXCLUDE = new Set(['.git', '.github', '.vercel', 'node_modules', 'dist', 'scripts', 'package.json',
  'package-lock.json', '.gitignore', 'README.md', 'ADMIN.md', 'OFFERS-SHEET.md', 'sitemap.xml', 'brand.html', 'vercel.json']);

const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const write = (f, s) => { const p = path.join(OUT, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

// ---------- copy static files ----------
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const name of fs.readdirSync(ROOT)) {
  if (EXCLUDE.has(name) || name.startsWith('.')) continue;
  fs.cpSync(path.join(ROOT, name), path.join(OUT, name), { recursive: true });
}

// ---------- site data ----------
const DATA_JS = read('data.js'), I18N_JS = read('i18n.js'), APP_JS = read('app.js');
const D = vm.runInNewContext(DATA_JS + '\n;SITE_DATA');
const pick = (f, l) => !f ? '' : (typeof f === 'string' ? f : (f[l] || f.ar || f.en || ''));
const visibleProducts = (D.products || []).filter(p => !p.hidden);
const brands = (D.brands || []).filter(b => !b.hidden && b.key &&
  visibleProducts.some(p => p.brand && b.name && p.brand.en === b.name.en));

const urlFor = (lang, rel) => (lang === 'ar' ? '/ar/' : '/') + (rel === 'index.html' ? '' : rel);
const absImg = src => !src ? '' : /^https?:/i.test(src) ? src : SITE + '/' + String(src).replace(/^\//, '');

// ---------- helpers ----------
function rewriteRef(v, lang) {
  if (!v || /^(https?:|\/\/|\/|#|mailto:|tel:|data:|javascript:|sms:)/i.test(v)) return v;
  const m = PAGE_LINK.exec(v);
  if (m) {
    const rest = m[2] || '';
    const base = lang === 'ar' ? '/ar/' : '/';
    if (m[1] === 'index') return base + rest.replace(/^\?$/, '');
    if (m[1] === 'brand') {
      const b = /[?&]b=([^&#]+)/.exec(rest);
      return b ? `${base}brands/${b[1]}.html` : `${base}products.html`;
    }
    if (m[1] === 'brands') return `${base}products.html`;
    if (m[1] === 'products-candy') return `${base}products.html?cat=candy`;
    if (m[1] === 'products-snacks') return `${base}products.html?cat=snacks`;
    return base + m[1] + '.html' + rest;
  }
  return '/' + v; // asset (css, js, images, fonts)
}

function stubBrowser(window) {
  const mq = () => ({ matches: false, media: '', addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  window.matchMedia = mq;
  window.scrollTo = () => {};
  window.fetch = () => Promise.reject(new Error('no network during build'));
  window.Element.prototype.scrollIntoView = () => {};
  const M = window.HTMLMediaElement.prototype;
  M.play = () => Promise.resolve(); M.pause = () => {}; M.load = () => {};
}

function setHeadTag(doc, selector, create) {
  doc.querySelectorAll(selector).forEach(n => n.remove());
  const el = create(doc);
  const title = doc.querySelector('title');
  title.after(el);
  return el;
}

function jsonLd(doc, obj) {
  const s = doc.createElement('script');
  s.type = 'application/ld+json';
  s.textContent = JSON.stringify(obj);
  doc.head.appendChild(s);
}

function breadcrumb(lang, items) {
  return {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, item: SITE + url })),
  };
}

const T = {
  home: { en: 'Home', ar: 'الرئيسية' },
  about: { en: 'About', ar: 'من نحن' },
  products: { en: 'Products', ar: 'منتجاتنا' },
  certifications: { en: 'Quality & Certifications', ar: 'الجودة والاعتماد' },
  export: { en: 'Export', ar: 'التصدير' },
  contact: { en: 'Contact', ar: 'تواصل معنا' },
  offers: { en: 'Offers', ar: 'العروض' },
};

const failures = [];

// ---------- render one page ----------
function renderPage({ template, lang, rel, page, brand }) {
  const url = urlFor(lang, rel);
  const enUrl = urlFor('en', rel), arUrl = urlFor('ar', rel);
  const virtualConsole = new VirtualConsole();
  const errors = [];
  virtualConsole.on('jsdomError', e => { if (!/Not implemented/.test(e.message)) errors.push(e.message); });
  const dom = new JSDOM(read(template), { url: SITE + url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  const { window } = dom; const doc = window.document;

  // language + direction
  doc.documentElement.setAttribute('lang', lang);
  doc.documentElement.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');

  // root-relative links and assets (so /ar/ and /brands/ pages load the same files)
  for (const attr of ['href', 'src', 'poster']) {
    doc.querySelectorAll(`[${attr}]`).forEach(el => {
      if (el.tagName === 'LINK' && /canonical|alternate/.test(el.getAttribute('rel') || '')) return;
      el.setAttribute(attr, rewriteRef(el.getAttribute(attr), lang));
    });
  }
  doc.querySelectorAll('[style*="url("]').forEach(el => {
    el.setAttribute('style', el.getAttribute('style').replace(/url\((['"]?)(?!https?:|\/|data:)/g, 'url($1/'));
  });

  // pre-render with the real app.js
  const initialBody = new Set([...doc.body.children]);
  stubBrowser(window);
  try {
    window.eval(DATA_JS + '\n;\n' + I18N_JS + '\n;\n' + APP_JS);
  } catch (e) { errors.push(e && e.message || String(e)); }

  // undo things app.js adds that it would add again in the browser
  [...doc.body.children].forEach(el => { if (!initialBody.has(el) && el.tagName !== 'SCRIPT') el.remove(); });
  doc.querySelectorAll('.nav-mega-wrap').forEach(wrap => {
    const link = wrap.querySelector('a.has-mega');
    if (link) { link.classList.remove('has-mega'); wrap.replaceWith(link); } else wrap.remove();
  });
  doc.querySelectorAll('.video-play').forEach(n => n.remove());
  doc.querySelectorAll('[data-done]').forEach(n => n.removeAttribute('data-done'));
  doc.documentElement.style.removeProperty('--nav-h');
  if (!doc.documentElement.getAttribute('style')) doc.documentElement.removeAttribute('style');

  // ---------- SEO head ----------
  const canonical = SITE + url;
  setHeadTag(doc, 'link[rel="canonical"]', d => Object.assign(d.createElement('link'), { rel: 'canonical', href: canonical }));
  doc.querySelectorAll('link[rel="alternate"][hreflang]').forEach(n => n.remove());
  const canonEl = doc.querySelector('link[rel="canonical"]');
  [['x-default', enUrl], ['ar', arUrl], ['en', enUrl]].forEach(([hl, u]) => {
    const l = doc.createElement('link'); l.rel = 'alternate'; l.setAttribute('hreflang', hl); l.href = SITE + u; canonEl.after(l);
  });
  const meta = (attr, key, val) => {
    let el = doc.head.querySelector(`meta[${attr}="${key}"]`);
    if (!el) { el = doc.createElement('meta'); el.setAttribute(attr, key); doc.head.appendChild(el); }
    el.setAttribute('content', val);
  };
  meta('property', 'og:url', canonical);
  meta('property', 'og:locale', lang === 'ar' ? 'ar_EG' : 'en_US');
  meta('property', 'og:locale:alternate', lang === 'ar' ? 'en_US' : 'ar_EG');
  // keep og/twitter text in sync with what app.js set as the title/description
  const title = doc.title, desc = (doc.querySelector('meta[name="description"]') || {}).content || '';
  meta('property', 'og:title', title); meta('name', 'twitter:title', title);
  if (desc) { meta('property', 'og:description', desc); meta('name', 'twitter:description', desc); }

  // ---------- structured data ----------
  const home = [T.home[lang], urlFor(lang, 'index.html')];
  if (page === 'products') {
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(n => n.remove());
    jsonLd(doc, {
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: lang === 'ar' ? 'براندات إيجي جالف فودز' : 'EgyGulf Foods brands',
      itemListElement: brands.map((b, i) => ({ '@type': 'ListItem', position: i + 1, name: pick(b.name, lang), url: SITE + urlFor(lang, `brands/${b.key}.html`) })),
    });
  }
  if (page !== 'index' && !brand) jsonLd(doc, breadcrumb(lang, [home, [T[page][lang], url]]));
  if (page === 'contact') {
    jsonLd(doc, {
      '@context': 'https://schema.org', '@type': 'Organization', '@id': SITE + '/#org',
      name: 'EgyGulf Foods', url: SITE + '/',
      contactPoint: [{ '@type': 'ContactPoint', contactType: 'sales', email: 'export@egygulf-foods.com',
        telephone: '+201099281170', availableLanguage: ['English', 'Arabic'], areaServed: 'Worldwide' },
      { '@type': 'ContactPoint', contactType: 'customer support', telephone: '+201222574360', availableLanguage: ['Arabic', 'English'] }],
      address: { '@type': 'PostalAddress', streetAddress: 'Kilo 90, Tanta–Cairo/Alexandria Agricultural Road', addressLocality: 'Tanta', addressCountry: 'EG' },
    });
  }
  if (brand) {
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(n => n.remove());
    const items = visibleProducts.filter(p => !p.soon && p.brand && p.brand.en === brand.name.en);
    jsonLd(doc, breadcrumb(lang, [home, [T.products[lang], urlFor(lang, 'products.html')], [pick(brand.name, lang), url]]));
    jsonLd(doc, {
      '@context': 'https://schema.org', '@type': 'ItemList',
      name: pick(brand.name, lang),
      itemListElement: items.map((p, i) => {
        const img = p.image || ((p.flavors || []).find(f => f && f.img) || {}).img;
        return { '@type': 'ListItem', position: i + 1, name: pick(p.name, lang), url: canonical + '#bp-' + i, ...(img ? { image: absImg(img) } : {}) };
      }),
    });
  }

  if (errors.length) failures.push(`${url}: ${errors.join(' | ')}`);
  const html = dom.serialize();
  try { window.close(); } catch (e) {} // stop app.js timers
  write(url.endsWith('/') ? url.slice(1) + 'index.html' : url.slice(1), html);
}

// ---------- pages ----------
const sitemap = [];
for (const lang of ['en', 'ar']) {
  for (const page of PAGES) {
    renderPage({ template: `${page}.html`, lang, rel: `${page}.html`, page });
  }
  for (const b of brands) {
    renderPage({ template: 'brand.html', lang, rel: `brands/${b.key}.html`, page: 'brand', brand: b });
  }
}

// ---------- sitemap ----------
const today = new Date().toISOString().slice(0, 10);
const rels = [...PAGES.map(p => [`${p}.html`, p === 'index' ? '1.0' : p === 'products' ? '0.9' : '0.7']),
  ...brands.map(b => [`brands/${b.key}.html`, '0.8'])];
for (const [rel, prio] of rels) {
  for (const lang of ['en', 'ar']) {
    sitemap.push(`  <url><loc>${SITE}${urlFor(lang, rel)}</loc><lastmod>${today}</lastmod><priority>${prio}</priority>
    <xhtml:link rel="alternate" hreflang="en" href="${SITE}${urlFor('en', rel)}"/>
    <xhtml:link rel="alternate" hreflang="ar" href="${SITE}${urlFor('ar', rel)}"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}${urlFor('en', rel)}"/></url>`);
  }
}
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${sitemap.join('\n')}
</urlset>
`);

console.log(`Built ${PAGES.length * 2} pages + ${brands.length * 2} brand pages, sitemap with ${sitemap.length} URLs.`);
if (failures.length) console.warn('Pre-render warnings:\n' + failures.join('\n'));
