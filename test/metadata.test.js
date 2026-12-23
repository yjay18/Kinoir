'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

Object.defineProperty(global,'localStorage',{value:{getItem(){return null;},setItem(){}}});
global.location = {hostname:'localhost'};
global.addEventListener = () => {};
const {lookupShow,lookupMovie,stripTags} = require('../js/metadata.js');

test('episode texts lose their markup and encoded characters',() => {
  assert.equal(stripTags('<p>Morty &amp; Rick&#39;s <b>plan</b></p>'),"Morty & Rick's plan");
});

test('auto-fill honours the year and refuses undated ties or unrelated shows',async t => {
  t.mock.method(global,'fetch',async () => Response.json([
    {show:{id:333,name:'Office Space'}},
    {show:{id:111,name:'The Office',premiered:'2001-07-09'}},
    {show:{id:222,name:'The Office',premiered:'2005-03-24'}}
  ]));
  assert.equal((await lookupShow('The Office (2005)')).id,222);
  assert.equal(await lookupShow('The Office'),null);
  assert.equal(await lookupShow('Something else'),null);
});

test('film lookup rejects a franchise page or unrelated first result when the film service is offline',async t => {
  t.mock.method(global,'fetch',async url => {
    if(url.startsWith('/api/')) return new Response(null,{status:503});
    if(url.includes('opensearch')) return Response.json(['Dune',['Dune','Dune (1984 film)','Dune (2021 film)','Dune Messiah']]);
    if(url.endsWith('/Dune')) return Response.json({title:'Dune',description:'Media franchise',extract:'Dune is a franchise including several films.'});
    const year = url.includes('1984') ? '1984' : '2021';
    return Response.json({title:`Dune (${year} film)`,description:year+' epic science fiction film',extract:'Movie.'});
  });
  assert.equal((await lookupMovie('Dune','1984')).wikiTitle,'Dune (1984 film)');
  assert.equal(await lookupMovie('Dune'),null);
  assert.equal(await lookupMovie('Dune','2001'),null);
});

test('an offline rating lookup leaves detail artwork and saved ratings alone',async t=>{
  const {refreshScores,isScoring} = require('../js/ai.js');
  const item = {id:'offline',type:'movie',title:'Example',rt:{audience:91}};
  t.mock.method(global,'fetch',async()=>{throw new Error('offline');});
  assert.equal(await refreshScores(item),false);
  assert.equal(isScoring(item.id),false);
  assert.equal(item.rt.audience,91);
});

test('a review can distinguish remakes using the saved runtime without passing a file path', async t=>{
  let request;
  t.mock.method(global,'fetch',async (_url,options)=>{
    request = JSON.parse(options.body);
    return Response.json(null);
  });
  assert.equal(await lookupMovie('Example','',119),null);
  assert.deepEqual(request,{title:'Example',year:'',runtime:119});
});
