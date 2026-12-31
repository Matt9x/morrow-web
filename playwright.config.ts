import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'./test/web-e2e',testIgnore:['**/world/*.spec.ts','**/editions/editions.spec.ts','**/alpha-static.spec.ts','**/workbench-static.spec.ts','**/trip-import.spec.ts','**/trip-setup.spec.ts'],fullyParallel:false,workers:1,timeout:30000,
  reporter:[['list'],['json',{outputFile:'outputs/web/browser-results.json'}]],
  use:{baseURL:'http://127.0.0.1:4174',screenshot:'only-on-failure',trace:'retain-on-failure'},
  projects:[
    {name:'Chrome desktop',use:{channel:'chrome',viewport:{width:1440,height:1000}}},
    {name:'Edge desktop',testMatch:'**/workbench.spec.ts',use:{channel:'msedge',viewport:{width:1280,height:900}}},
    {name:'Mobile viewport',testMatch:['**/workbench.spec.ts','**/m5-release-gate.spec.ts'],use:{channel:'chrome',viewport:{width:390,height:844},isMobile:true,hasTouch:true}},
    {name:'Mobile 375 viewport',testMatch:'**/protection.spec.ts',use:{channel:'chrome',viewport:{width:375,height:812},isMobile:true,hasTouch:true}},
  ],
  webServer:{command:'node scripts/start-web.mjs',url:'http://127.0.0.1:4174/',reuseExistingServer:false,timeout:20000,env:{LIVE_ENABLED:'false',EXISTING_QUOTA_CONFIRMED:'false',PORT:'4174',ALLOW_LAN:'false'}},
});
