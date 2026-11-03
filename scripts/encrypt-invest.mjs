#!/usr/bin/env node
/**
 * Builds and StatiCrypt-encrypts the Investment Learning page.
 *
 * Requires:
 *   INVEST_PAGE_PASSWORD  — page password (never logged)
 *   INVEST_PDF_DIR        — directory with manifest.json and PDF files
 *
 * Optional:
 *   STATICRYPT binary via npm dependency "staticrypt"
 *
 * The plaintext listing and PDFs live only under INVEST_PDF_DIR (outside git).
 * Output: invest.html (encrypted gate + ciphertext payload).
 */
import { readFile, writeFile, mkdtemp, rm, access } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function findStaticryptBin() {
    return require.resolve('staticrypt/cli/index.js');
}

function escapeHtml(value) {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

const password = process.env.INVEST_PAGE_PASSWORD;
if (!password || !password.trim()) {
    console.error('INVEST_PAGE_PASSWORD is not set.');
    process.exit(1);
}

const pdfDir = process.env.INVEST_PDF_DIR;
if (!pdfDir) {
    console.error('INVEST_PDF_DIR is not set (directory containing manifest.json and PDFs).');
    process.exit(1);
}
const materialsDir = resolve(pdfDir);

const site = JSON.parse(await readFile(resolve(root, 'data/site.json'), 'utf8'));
const salt = (await readFile(resolve(root, 'data/invest.salt'), 'utf8')).trim();
if (!/^[a-f0-9]{32}$/i.test(salt)) {
    console.error('data/invest.salt must be a 32-character hex string.');
    process.exit(1);
}

const manifest = JSON.parse(await readFile(join(materialsDir, 'manifest.json'), 'utf8'));
const speakers = manifest.speakers || [];
if (!speakers.length) {
    console.error('manifest.json has no speakers.');
    process.exit(1);
}

const navHtml = site.navigation.map(slug => {
    const active = slug === 'invest' ? ' class="active" aria-current="page"' : '';
    return `                <a href="${slug}.html"${active}>${slug}</a>`;
}).join('\n');

const updatedLabel = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(site.updated));

const pdfPayloads = {};
let talkCount = 0;
const speakerSections = [];

for (const speaker of speakers) {
    const cards = [];
    for (const talk of speaker.talks || []) {
        const path = join(materialsDir, talk.file);
        await access(path);
        const b64 = (await readFile(path)).toString('base64');
        pdfPayloads[talk.id] = { name: talk.downloadName || talk.file, b64 };
        talkCount += 1;
        console.log(`Loaded material ${talk.id} (${Math.round(b64.length / 1024)} KiB base64).`);
        cards.push(`
<article class="talk-card" id="${escapeHtml(talk.id)}">
    <h3 class="talk-title">${escapeHtml(talk.title)}</h3>
    <p class="talk-meta"><time datetime="${escapeHtml(talk.date)}">${escapeHtml(talk.dateLabel || talk.date)}</time> · ${escapeHtml(talk.venue)}</p>
    <p class="talk-desc">${escapeHtml(talk.description)}</p>
    <p class="talk-actions">
        <button type="button" class="talk-open" data-pdf-id="${escapeHtml(talk.id)}">Open PDF</button>
        <button type="button" class="talk-download" data-pdf-id="${escapeHtml(talk.id)}">Download</button>
    </p>
</article>`);
    }
    speakerSections.push(`
<section class="speaker-section" id="${escapeHtml(speaker.id)}" aria-labelledby="${escapeHtml(speaker.id)}-heading">
    <h2 class="speaker-heading" id="${escapeHtml(speaker.id)}-heading">${escapeHtml(speaker.name)}</h2>
    <p class="speaker-blurb">${escapeHtml(speaker.blurb || '')}</p>
    <div class="talks-list">
${cards.join('\n')}
    </div>
</section>`);
}

const pdfJson = JSON.stringify(pdfPayloads);

const plaintext = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow, noarchive">
    <meta name="color-scheme" content="light only">
    <meta name="description" content="Password-protected investment learning materials.">
    <title>${escapeHtml(manifest.pageTitle || 'Investment Learning')}</title>
    <link rel="icon" type="image/svg+xml" href="favicon.svg">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&amp;family=DM+Sans:ital,wght@0,400;0,500;0,700;1,400&amp;display=swap" rel="stylesheet">
    <link rel="stylesheet" href="styles.css">
</head>
<body class="page-invest">
    <a class="skip-link" href="#main">Skip to content</a>
    <div class="container">
        <aside class="sidebar">
            <a href="index.html" class="site-title">${escapeHtml(site.name)}</a>
            <nav aria-label="Main navigation">
${navHtml}
            </nav>
        </aside>
        <main class="main" id="main" tabindex="-1">
            <div class="content">
                <h1 class="page-title">${escapeHtml(manifest.heading || 'Investment Learning')}</h1>
                <p class="invest-intro">${escapeHtml(manifest.intro || '')}</p>
${speakerSections.join('\n')}
            </div>
            <footer>Site updated <time datetime="${site.updated}">${updatedLabel}</time>. Built with care.</footer>
        </main>
    </div>
    <script id="invest-pdf-data" type="application/json">${pdfJson.replace(/</g, '\\u003c')}</script>
    <script>
    (function () {
        const data = JSON.parse(document.getElementById('invest-pdf-data').textContent);
        function blobFor(id) {
            const entry = data[id];
            if (!entry) return null;
            const bin = atob(entry.b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return { blob: new Blob([bytes], { type: 'application/pdf' }), name: entry.name };
        }
        document.querySelectorAll('.talk-open').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = blobFor(btn.getAttribute('data-pdf-id'));
                if (!item) return;
                const url = URL.createObjectURL(item.blob);
                window.open(url, '_blank', 'noopener');
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
            });
        });
        document.querySelectorAll('.talk-download').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = blobFor(btn.getAttribute('data-pdf-id'));
                if (!item) return;
                const url = URL.createObjectURL(item.blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = item.name;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
            });
        });
    })();
    </script>
</body>
</html>
`;

const workDir = await mkdtemp(join(tmpdir(), 'invest-encrypt-'));
const plaintextPath = join(workDir, 'invest.plaintext.html');
const outDir = join(workDir, 'out');
try {
    await writeFile(plaintextPath, plaintext);
    const staticryptBin = findStaticryptBin();
    await access(staticryptBin);
    const env = { ...process.env, STATICRYPT_PASSWORD: password };
    const args = [
        staticryptBin,
        plaintextPath,
        '--remember', 'false',
        '-d', outDir,
        '-c', 'false',
        '-s', salt,
        '-t', resolve(root, 'scripts/staticrypt-template.html'),
        '--template-title', 'Investment Learning',
        '--template-instructions', 'Enter the password to view private investment materials.',
        '--template-button', 'Unlock',
        '--template-placeholder', 'Password',
        '--template-error', 'Incorrect password.',
        '--template-color-primary', '#c2410c',
        '--template-color-secondary', '#f5f2ed',
        '--short'
    ];
    const result = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
    if (result.status !== 0) {
        console.error('staticrypt failed.');
        const scrub = s => (s || '').split(password).join('[redacted]');
        if (result.stderr) console.error(scrub(result.stderr));
        if (result.stdout) console.error(scrub(result.stdout));
        process.exit(result.status || 1);
    }
    const encrypted = await readFile(join(outDir, 'invest.plaintext.html'), 'utf8');
    // Fail closed if any speaker/talk plaintext leaked into the gate page.
    for (const speaker of speakers) {
        if (encrypted.includes(speaker.name)) {
            console.error('Encrypted output unexpectedly contains a speaker name.');
            process.exit(1);
        }
        for (const talk of speaker.talks || []) {
            for (const needle of [talk.title, talk.venue, talk.description, talk.file, talk.downloadName].filter(Boolean)) {
                if (needle.length >= 12 && encrypted.includes(needle)) {
                    console.error('Encrypted output unexpectedly contains listing plaintext.');
                    process.exit(1);
                }
            }
        }
    }
    if (!/noindex/i.test(encrypted)) {
        console.error('Encrypted gate page is missing noindex.');
        process.exit(1);
    }
    await writeFile(resolve(root, 'invest.html'), encrypted);
    console.log(`Wrote invest.html (${Math.round(encrypted.length / 1024)} KiB) covering ${speakers.length} speaker(s), ${talkCount} talk(s).`);
} finally {
    await rm(workDir, { recursive: true, force: true });
}
