const test = require('node:test');
const assert = require('node:assert/strict');
const { recapSources } = require('../js/watchpos');
const { curateGroups, localGroups } = require('../js/homefilter');
const { neighbours } = require('../electron/segments');

test('Previously on excludes the resume episode, unticked gaps, later watches, paths and stale recap text',()=>{
  const item={type:'show',subtitle:'Future season spoilers',recap:{text:'Future'},seasons:[
    {episodes:[{watched:true,subtitle:'Storm',localPath:'/hidden'}, {subtitle:'Skipped'}]},
    {episodes:[{watched:true,subtitle:'Snow'},{watched:true,subtitle:'In progress'},{watched:true,subtitle:'Future'}]}]};
  assert.deepEqual(recapSources(item,{s:1,e:1}),[{s:0,e:0,synopsis:'Storm'},{s:1,e:0,synopsis:'Snow'}]);
  assert.deepEqual(recapSources(item,{s:0,e:0}),[]);
  assert.deepEqual(recapSources(item,{s:1,e:9}),[]);
  item.seasons[0].episodes[0].watched=false;
  assert.deepEqual(recapSources(item,{s:1,e:0}),[]);
});

test('theme comparisons stay in season, next episode skips missing files and never uses renderer paths',()=>{
  const episodes=['a','b','missing','c'].map(localPath=>({localPath}));
  const library=[{type:'show',seasons:[{episodes},{episodes:[{localPath:'d'}]}]}];
  const series={s:0,e:1,seasons:[{episodes:['/path','episode',null,'fake path']},{episodes:['next season']}]};
  assert.deepEqual(neighbours(library,'b',series),{peer:'a',next:'c'});
  assert.deepEqual(neighbours(library,'a',series),{});
  assert.deepEqual(neighbours(library,'c',{...series,e:3}),{peer:'b',next:'d'});
  assert.deepEqual(neighbours(library,'a',{...series,e:0}),{peer:'b',next:'b'});
});

test('group suggestions keep short labels, real titles and distinct membership',()=>{
  const items=Array.from({length:15},(_,i)=>({id:'m'+i}));
  const groups=curateGroups([
    {title:'Late Trains',picks:[0,1,1,2,-1,null,982,'3']},
    {title:'Night Rides',picks:[2,0,1]},
    {title:'Late Trains',picks:[4,5,6]},
    {title:'This label is just far too long',picks:[3,4,5]},
    {title:'Other worlds',picks:[2,4,6,9,13]},
    {title:'Empty',picks:[35,40,44]}
  ],items);
  assert.deepEqual(groups,[{title:'Late Trains',ids:['m0','m1','m2']},{title:'Other worlds',ids:['m4','m6','m9','m13']}]);
  assert.deepEqual(curateGroups({},items),[]);
});

test('local groups separate shorts, shows and eras without renaming items',()=>{
  const items=[70,80,89,145,156,194].map((runtime,i)=>({id:'m'+i,type:'movie',runtime,title:'M'+i}));
  for(let i=0;i<3;i++) items.push({id:'s'+i,type:'show',seasons:[{episodes:[{runtime:23}]}]});
  const groups=localGroups(items);
  assert.ok(groups.some(row=>row.ids.join()==='m0,m1,m2'));
  assert.ok(groups.some(row=>row.ids.join()==='s0,s1,s2'));
  assert.equal(items[0].title,'M0');
});

test('recaps send only episode notes to the selected model and handle missing evidence',async t=>{
  const { previouslyOn }=require('../electron/film');
  const chosen={provider:'ollama',model:'test-model'};
  const seen=[{s:0,e:1,synopsis:'It snows.',path:'/private/file'}];
  const calls=[];
  t.mock.method(global,'fetch',async (_url,opts)=>{
    calls.push(JSON.parse(opts.body));
    return {ok:true,json:async()=>({message:{content:'Snow falls.'}})};
  });
  assert.equal(await previouslyOn([],chosen),null);
  assert.equal(await previouslyOn(seen,null),null);
  assert.deepEqual(await previouslyOn(seen,chosen,AbortSignal.timeout(1000)),{text:'Snow falls.',provider:'ollama'});
  assert.equal(calls.length,1);
  assert.equal(calls[0].model,'test-model');
  assert.deepEqual(JSON.parse(calls[0].messages[1].content),[[1,2,'It snows.']]);
});
