import fs from 'node:fs';
import path from 'node:path';

const appVersion = process.env.GITHUB_SHA ? process.env.GITHUB_SHA.slice(0, 7) : new Date().toISOString();

function emitVersionJson() {
  let outDir = 'dist';
  return {
    name: 'emit-version-json',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(
        path.join(outDir, 'version.json'),
        JSON.stringify({ version: appVersion }) + '\n',
        'utf8'
      );
    }
  };
}

export default {
  root: './',
  base: process.env.BASE_PATH || './',
  publicDir: 'public',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion)
  },
  plugins: [emitVersionJson()],
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
  server: {
    port: 3000,
    open: true,
  },
};
