#!/usr/bin/env node
/**
 * Composes high-resolution labeled studio contact sheets from PNG render tiles using sharp + SVG overlays.
 * Usage: node scripts/compose_studio_sheet.mjs <manifest.json>
 */
import fs from 'node:fs';
import sharp from 'sharp';

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('Usage: node scripts/compose_studio_sheet.mjs <manifest.json>');
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const { title, subtitle, cols, rows, tileW, tileH, tiles, outPath } = cfg;
const headerH = 84;
const totalW = cols * tileW;
const totalH = headerH + rows * tileH;

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const composites = [];

// Header bar SVG
const headerSvg = Buffer.from(`
<svg width="${totalW}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${totalW}" height="${headerH}" fill="#0b1018"/>
  <rect y="${headerH - 2}" width="${totalW}" height="2" fill="#2c445e"/>
  <text x="26" y="36" font-family="Helvetica, Arial, sans-serif" font-size="24" font-weight="700" fill="#6ee8ff" letter-spacing="1.2">${esc(title)}</text>
  <text x="26" y="64" font-family="Helvetica, Arial, sans-serif" font-size="15" fill="#b4c4d8">${esc(subtitle)}</text>
</svg>`);
composites.push({ input: headerSvg, left: 0, top: 0 });

for (let i = 0; i < tiles.length; i++) {
  const t = tiles[i];
  if (!fs.existsSync(t.path)) continue;
  const cx = (i % cols) * tileW;
  const cy = headerH + Math.floor(i / cols) * tileH;
  const resized = await sharp(t.path)
    .resize(tileW, tileH, { fit: t.fit || 'cover', background: { r: 18, g: 22, b: 28, alpha: 1 } })
    .png()
    .toBuffer();
  composites.push({ input: resized, left: cx, top: cy });

  const labelSvg = Buffer.from(`
<svg width="${tileW}" height="${tileH}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="${tileH - 38}" width="${tileW}" height="38" fill="#090d14" fill-opacity="0.86"/>
  <rect x="0.5" y="0.5" width="${tileW - 1}" height="${tileH - 1}" fill="none" stroke="#31465e" stroke-width="1"/>
  <text x="14" y="${tileH - 14}" font-family="Helvetica, Arial, sans-serif" font-size="15" font-weight="700" fill="#eef4fb" letter-spacing="0.5">${esc(t.label)}</text>
</svg>`);
  composites.push({ input: labelSvg, left: cx, top: cy });
}

await sharp({
  create: {
    width: totalW,
    height: totalH,
    channels: 3,
    background: { r: 12, g: 16, b: 22 },
  },
})
  .composite(composites)
  .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
  .toFile(outPath);

const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`[compose_studio_sheet] Saved ${outPath} (${totalW}x${totalH}, ${kb} KB)`);
