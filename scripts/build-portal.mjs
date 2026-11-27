import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const entryFile = resolve(rootDir, 'src/mobile/studentPortal.ts');
const outHtmlPath = resolve(rootDir, 'src-tauri/src/student_portal.html');
const tmpDir = resolve(rootDir, '.portal-build-tmp');

async function buildSingleFilePortal() {
  const result = await build({
    configFile: false,
    root: rootDir,
    logLevel: 'silent',
    build: {
      outDir: tmpDir,
      emptyOutDir: true,
      write: false,
      target: 'es2020',
      minify: true,
      lib: {
        entry: entryFile,
        formats: ['iife'],
        name: 'SiGuruBkStudentPortal',
        fileName: () => 'portal.js',
      },
    },
  });

  const outputs = Array.isArray(result) ? result : [result];
  const jsChunk = outputs
    .flatMap((o) => ('output' in o ? o.output : []))
    .find((item) => item.type === 'chunk');

  if (!jsChunk || jsChunk.type !== 'chunk') {
    throw new Error('Gagal menghasilkan bundle JS portal asesmen siswa.');
  }

  const safeJs = jsChunk.code.replace(/<\/script/gi, '<\\/script');
  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Asesmen BK Siswa — SI Guru BK</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #F8FAFC;
      color: #0F172A;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    .topbar {
      background: #0F766E;
      color: #FFFFFF;
      padding: 16px;
      border-bottom: 1px solid #0D655E;
    }
    .badge {
      display: inline-block;
      background: rgba(255,255,255,0.18);
      border: 1px solid rgba(255,255,255,0.28);
      border-radius: 999px;
      padding: 3px 10px;
      font-size: 11px;
      font-weight: 700;
      margin-bottom: 6px;
    }
    .hero-title { margin: 0; font-size: 17px; font-weight: 700; }
    .hero-sub { margin: 4px 0 0; font-size: 12px; color: #CCFBF1; }
    .container { max-width: 720px; margin: 0 auto; padding: 14px 14px 88px; }
    .stack { display: flex; flex-direction: column; gap: 12px; }
    .card {
      background: #FFFFFF;
      border: 1px solid #E2E8F0;
      border-radius: 14px;
      padding: 14px;
      box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
    }
    .card-title { margin: 0 0 10px; font-size: 15px; font-weight: 700; }
    .domain-title { margin: 0 0 10px; font-size: 14px; font-weight: 700; color: #0F766E; }
    .muted { margin: 0; font-size: 13px; color: #475569; }
    .grid2 { display: grid; grid-template-columns: 1fr; gap: 10px; }
    @media (min-width: 560px) {
      .grid2 { grid-template-columns: 1fr 1fr; }
      .span2 { grid-column: span 2; }
    }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .label { font-size: 12px; font-weight: 600; color: #334155; }
    .input {
      width: 100%;
      min-height: 44px;
      padding: 10px 12px;
      font-size: 15px;
      color: #0F172A;
      background: #FFFFFF;
      border: 1px solid #CBD5E1;
      border-radius: 10px;
    }
    .input:focus { outline: 2px solid #0F766E; outline-offset: 1px; border-color: #0F766E; }
    .info-pill {
      background: #F0FDFA;
      border: 1px solid #99F6E4;
      color: #0F766E;
      border-radius: 12px;
      padding: 10px 12px;
      font-size: 13px;
      font-weight: 600;
    }
    .q-list { display: flex; flex-direction: column; gap: 8px; }
    .check-item {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-height: 48px;
      padding: 11px 12px;
      border: 1px solid #E2E8F0;
      border-radius: 10px;
      cursor: pointer;
      user-select: none;
    }
    .check-item.active { border-color: #0F766E; background: #F0FDFA; }
    .check-item input[type="checkbox"] {
      width: 20px;
      height: 20px;
      margin-top: 1px;
      accent-color: #0F766E;
      flex-shrink: 0;
    }
    .q-text { font-size: 14px; color: #0F172A; }
    .scale-item {
      padding: 11px;
      border: 1px solid #E2E8F0;
      border-radius: 10px;
    }
    .scale-row {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      margin-top: 8px;
    }
    .scale-row-2 { grid-template-columns: repeat(2, 1fr); }
    .scale-row-5 { grid-template-columns: repeat(5, 1fr); }
    .ljd-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(56px, 1fr));
      gap: 8px;
      margin-top: 8px;
    }
    .ljd-num-btn {
      min-height: 44px;
      border: 1px solid #CBD5E1;
      border-radius: 10px;
      background: #FFFFFF;
      color: #0F172A;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }
    .ljd-num-btn.active { background: #0F766E; color: #FFFFFF; border-color: #0F766E; }
    .chip-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .chip-btn {
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      border: 1px solid #CBD5E1;
      border-radius: 999px;
      background: #FFFFFF;
      color: #334155;
      cursor: pointer;
    }
    .chip-btn.active { background: #0F766E; color: #FFFFFF; border-color: #0F766E; }
    .warn-pill {
      background: #FFFBEB;
      border: 1px solid #FDE68A;
      color: #92400E;
      border-radius: 10px;
      padding: 9px 12px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 10px;
    }
    .sub-hint { font-size: 12px; color: #475569; margin: 2px 0 8px; }
    .textarea {
      width: 100%;
      min-height: 70px;
      padding: 10px 12px;
      font-size: 14px;
      font-family: inherit;
      color: #0F172A;
      background: #FFFFFF;
      border: 1px solid #CBD5E1;
      border-radius: 10px;
      resize: vertical;
    }
    .scale-btn {
      min-height: 40px;
      padding: 6px 4px;
      font-size: 12px;
      font-weight: 600;
      color: #334155;
      background: #FFFFFF;
      border: 1px solid #CBD5E1;
      border-radius: 8px;
      cursor: pointer;
    }
    .scale-btn.active { background: #0F766E; color: #FFFFFF; border-color: #0F766E; }
    .submit-bar {
      position: sticky;
      bottom: 10px;
      padding: 8px;
      background: rgba(248, 250, 252, 0.94);
      backdrop-filter: blur(6px);
      border-radius: 14px;
      border: 1px solid #E2E8F0;
    }
    .submit-btn {
      width: 100%;
      min-height: 48px;
      border: none;
      border-radius: 10px;
      background: #0F766E;
      color: #FFFFFF;
      font-size: 15px;
      font-weight: 700;
      cursor: pointer;
    }
    .submit-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .notice {
      margin-bottom: 12px;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid #A7F3D0;
      background: #ECFDF5;
      color: #065F46;
      font-size: 13px;
      font-weight: 600;
    }
    .err-banner {
      margin-bottom: 12px;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid #FECACA;
      background: #FEF2F2;
      color: #B91C1C;
      font-size: 13px;
      font-weight: 600;
    }
    .err-box { border-color: #FECACA; background: #FEF2F2; color: #991B1B; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>${safeJs}</script>
</body>
</html>`;

  mkdirSync(dirname(outHtmlPath), { recursive: true });
  writeFileSync(outHtmlPath, html, 'utf8');
  rmSync(tmpDir, { recursive: true, force: true });
}

buildSingleFilePortal().catch((err) => {
  console.error(err);
  process.exit(1);
});
