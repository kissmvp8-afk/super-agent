'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dir=path.join(__dirname,'../src/renderer'), html=fs.readFileSync(path.join(dir,'index.html'),'utf8');
for(const [file,name] of Object.entries({'helpers-drawer':'HelpersDrawer','outline-work-view':'OutlineWorkView','project-hub-view':'ProjectHubView'})){
  test(file+' loads without DOM side effects in a browser and Node',()=>{
    const sandbox={};
    vm.runInNewContext(fs.readFileSync(path.join(dir,file+'.js'),'utf8'),sandbox);
    assert.equal(typeof sandbox[name].mount,'function');
    assert.equal(typeof require(path.join(dir,file)).mount,'function');
    const at=html.indexOf('src="'+file+'.js"');
    assert.ok(at>=0 && at<html.indexOf('src="app.js"'));
  });
}
