import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const child=spawn(process.execPath,['--env-file-if-exists=.env','services/planner-api/src/server.ts'],{cwd:root,env:{...process.env,NODE_ENV:'production'},stdio:'inherit'});
process.on('SIGINT',()=>child.kill());process.on('SIGTERM',()=>child.kill());
child.on('error',()=>{console.error('Cannot start Morrow. Run pnpm install and pnpm web:build first.');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code??0;});
