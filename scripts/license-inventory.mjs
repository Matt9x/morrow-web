import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const found=new Map();
for(const entry of readdirSync('node_modules/.pnpm',{withFileTypes:true}).filter(e=>e.isDirectory())){
  const parent=resolve('node_modules/.pnpm',entry.name,'node_modules');if(!existsSync(parent))continue;
  for(const first of readdirSync(parent)){
    const candidates=first.startsWith('@')?readdirSync(resolve(parent,first)).map(name=>resolve(parent,first,name)): [resolve(parent,first)];
    for(const directory of candidates){const file=resolve(directory,'package.json');if(!existsSync(file))continue;
      const p=JSON.parse(readFileSync(file,'utf8'));if(!p.name||!p.version||p.name.startsWith('@morrow/'))continue;
      found.set(`${p.name}@${p.version}`,{name:p.name,version:p.version,license:p.license??'UNKNOWN'});
    }
  }
}
const packages=[...found.values()].sort((a,b)=>a.name.localeCompare(b.name));
mkdirSync('outputs/web',{recursive:true});writeFileSync('outputs/web/dependency-licenses.json',JSON.stringify({scope:'installed workspace dependencies including dev tools',packages},null,2)+'\n');
console.log(JSON.stringify({packages:packages.length,unknown:packages.filter(p=>p.license==='UNKNOWN').length}));
