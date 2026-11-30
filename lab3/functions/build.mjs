import { build } from 'esbuild';

for (const name of ['processor', 'history', 'upload-url']) {
  await build({
    entryPoints: [`src/${name}.ts`],
    outfile: `dist/${name}/index.js`,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    minify: true,
    external: ['pg-native'],
  });
}
console.log('built dist/{processor,history,upload-url}');
