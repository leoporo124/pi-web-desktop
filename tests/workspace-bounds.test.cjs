'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const source = fs.readFileSync(require.resolve('../src/main.cjs'), 'utf8');
  const body = source.match(/function fitView\(\) \{([\s\S]*?)\n\}/)[1];
  const context = { page:'chat', runtime:{status:'running'}, minimized:false, size:[1268,814], bounds:null, visible:false, writes:0 };
  context.window = { getContentSize:()=>context.size, isMinimized:()=>context.minimized };
  context.view = { setBounds:bounds=>{context.bounds={...bounds};context.writes++;}, setVisible:visible=>{context.visible=visible;} };
  context.fit = vm.runInNewContext(`() => {${body}}`,context);
  return context;
}

test('metrics while minimized preserve real workspace bounds and restoration immediately fits the window',()=>{
  const f=fixture();
  f.fit();
  assert.deepEqual(f.bounds,{x:240,y:0,width:1028,height:814});
  f.minimized=true; f.size=[0,0];
  for(let i=0;i<3;i++) f.fit();
  assert.equal(f.writes,1);
  assert.deepEqual(f.bounds,{x:240,y:0,width:1028,height:814});
  f.minimized=false; f.size=[1400,900]; f.fit();
  assert.deepEqual(f.bounds,{x:240,y:0,width:1160,height:900});
  const source=fs.readFileSync(require.resolve('../src/main.cjs'),'utf8');
  assert.ok(source.includes("['resize', 'restore', 'show']) window.on(event, fitView)"));
});

test('invalid or minimized dimensions do not bypass visibility updates when stopping or leaving the workspace',()=>{
  const f=fixture(); f.fit();
  f.minimized=true; f.size=[0,0]; f.runtime.status='stopped'; f.fit();
  assert.equal(f.visible,false);
  f.runtime.status='running'; f.page='manage'; f.fit();
  assert.equal(f.visible,false);
  f.page='chat'; f.fit();
  assert.equal(f.visible,true);
  f.minimized=false;
  for(const size of [[0,0],[240,814],[1268,0]]) { f.size=size; f.fit(); }
  assert.equal(f.writes,1);
  assert.deepEqual(f.bounds,{x:240,y:0,width:1028,height:814});
});
