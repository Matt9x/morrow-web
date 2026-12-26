import { expect, test } from '@playwright/test';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cityIds } from '../../../apps/web/src/island3d/cities';

test('each built island entry owns exactly one model and no shared or initial JS owns any', async () => {
  const root = resolve('apps/web/dist-demo');
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  const assets = resolve(root, 'assets');
  const files = await readdir(assets);
  const chunks: string[] = [];
  for (const file of files.filter(file => file.endsWith('.js'))) {
    const code = await readFile(resolve(assets, file), 'utf8');
    const city = /^island-([a-z]+)-[\w-]+\.js$/.exec(file)?.[1];
    const models = files.filter(asset => asset.endsWith('.glb') && code.includes(asset));
    if (!city) {
      expect(models, file).toEqual([]);
      continue;
    }
    chunks.push(city);
    expect(html).not.toContain(file);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatch(new RegExp('^' + city + '-'));
  }
  expect(chunks.sort()).toEqual([...cityIds].sort());
});
