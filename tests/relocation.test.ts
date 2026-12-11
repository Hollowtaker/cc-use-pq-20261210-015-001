import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packVolume} from '../src/booklet.js';
import {fingerprint} from '../src/edition/manifest.js';
import {readCorrections,relocateStop,nowAtPages,mediaReuse} from '../src/edition/relocation.js';
import {buildGuide,byPage} from '../src/reader/navigation.js';
import {visibleText} from '../src/reader/reader-desk.js';
import {issueProof,verifyProof} from '../src/receipt/guide-proof.js';
import {
  assembleHandover,handoverMedia,handoverParts,handoverText,openHandover,packHandover,
} from '../src/receipt/handover.js';
import {run} from '../src/main.js';
import {relocationCollection} from './collection.js';

function desk(revision=8) {
  const fx=relocationCollection();
  const oldProof=issueProof(fx.oldEdition,fx.oldParcels,['old-lane','old-market']);
  const before=verifyProof(oldProof);
  assert.equal(before.guide.outcome.edition.revision,revision);
  return {fx,oldProof,before};
}

test('改排册和只改图注的册子共用同一查阅过程',()=>{
  const {fx,before}=desk();
  const stop=byPage(before.guide,18)!;
  assert.equal(stop.marker,'old-lane');
  const moved=verifyProof(issueProof(fx.moved.edition,fx.moved.parcels,['front-gate','lane-east','market-north']));
  const sheet=readCorrections(fx.moved.corrections,8,9);
  const relocated=relocateStop(stop,moved.guide.outcome.route,sheet);
  assert.deepEqual(relocated,{status:'confirmed',marker:'lane-east',from:30,through:44,
    registered:true,contentMatch:true});
  assert.deepEqual(nowAtPages(stop,moved.guide.outcome.route).map(x=>x.marker),['front-gate']);
  assert.equal(byPage(moved.guide,18)?.marker,'front-gate');
  const market=before.guide.outcome.route.find(x=>x.marker==='old-market')!;
  assert.deepEqual(relocateStop(market,moved.guide.outcome.route,sheet),
    {status:'confirmed',marker:'market-north',from:46,through:60,registered:true,contentMatch:true});
  const reuse=mediaReuse(before.guide.outcome.route,moved.guide.outcome.route);
  assert.deepEqual(reuse.map(x=>[x.volume,x.key,x.verdict]),
    [['volume-a',20,'reusable'],['volume-b',12,'changed']]);
  assert.deepEqual(reuse[0]?.usedBy,['lane-east']);
  const captioned=verifyProof(issueProof(fx.captioned.edition,fx.captioned.parcels,['old-lane','old-market']));
  const noMoves=readCorrections(fx.captioned.corrections,8,9);
  assert.deepEqual(relocateStop(stop,captioned.guide.outcome.route,noMoves),
    {status:'confirmed',marker:'old-lane',from:1,through:19,registered:false,contentMatch:true});
  assert.deepEqual(relocateStop(market,captioned.guide.outcome.route,noMoves),
    {status:'confirmed',marker:'old-market',from:22,through:39,registered:false,contentMatch:true});
  assert.deepEqual(visibleText(before.guide,'old-lane').decoded.map(x=>x.lines),
    [['上册：古巷'],['西巷入口','图中可见木门']]);
  assert.deepEqual(visibleText(captioned.guide,'old-lane').decoded.map(x=>x.lines),
    [['上册：古巷'],['西巷入口','图中可见木门（修缮后）']]);
});

test('登记范围与实际收到的资料冲突时保留待核对',()=>{
  const {fx,before}=desk();
  const moved=verifyProof(issueProof(fx.moved.edition,fx.moved.parcels,['lane-east','market-north']));
  const stop=before.guide.outcome.route.find(x=>x.marker==='old-market')!;
  const conflict=readCorrections({fromRevision:8,toRevision:9,corrections:[
    {marker:'old-market',target:'market-north',chapter:fingerprint(Buffer.from('下册：旧市（改）'))},
  ]},8,9);
  const verdict=relocateStop(stop,moved.guide.outcome.route,conflict);
  assert.equal(verdict.status,'pending');
  assert.deepEqual(verdict.status==='pending'&&verdict.reason,'registry-conflict');
  assert.deepEqual(verdict.status==='pending'&&verdict.candidates.map(x=>[x.marker,x.basis]),
    [['market-north','content-match']]);
  const missing=readCorrections({fromRevision:8,toRevision:9,corrections:[
    {marker:'old-market',target:'nowhere',chapter:fingerprint(fx.contents.marketChapter.bytes)},
  ]},8,9);
  assert.equal(relocateStop(stop,moved.guide.outcome.route,missing).status,'pending');
});

test('两个都有依据的候选保留待核对，不猜一处',()=>{
  const {fx,before}=desk();
  const annex={key:3,kind:'chapter' as const,bytes:Buffer.from('下册：旧市')};
  const edition={...fx.moved.edition,
    volumes:[...fx.moved.edition.volumes,{label:'volume-d',owner:'side-desk'}],
    starts:[...fx.moved.edition.starts,
      {marker:'market-annex',from:62,through:70,main:{volume:'volume-d',key:3,kind:'chapter' as const,
        digest:fingerprint(annex.bytes)},supporting:[]}]};
  const parcels=[...fx.moved.parcels,
    {label:'volume-d',owner:'side-desk',bytes:packVolume(9,[annex])}];
  const moved=verifyProof(issueProof(edition,parcels,['lane-east','market-north','market-annex']));
  const stop=before.guide.outcome.route.find(x=>x.marker==='old-market')!;
  const registered=relocateStop(stop,moved.guide.outcome.route,
    readCorrections(fx.moved.corrections,8,9));
  assert.equal(registered.status,'pending');
  assert.deepEqual(registered.status==='pending'&&registered.candidates.map(x=>[x.marker,x.basis]),
    [['market-north','registered'],['market-annex','content-match']]);
  const silent=relocateStop(stop,moved.guide.outcome.route,
    readCorrections({fromRevision:8,toRevision:9,corrections:[]},8,9));
  assert.equal(silent.status,'pending');
  assert.deepEqual(silent.status==='pending'&&silent.candidates.map(x=>x.marker),
    ['market-north','market-annex']);
  const lane=before.guide.outcome.route.find(x=>x.marker==='old-lane')!;
  assert.equal(relocateStop(lane,moved.guide.outcome.route,
    readCorrections(fx.moved.corrections,8,9)).status,'confirmed');
});

test('更正登记清单自身的校验',()=>{
  assert.throws(()=>readCorrections(null,8,9),/清单无效/);
  assert.throws(()=>readCorrections({fromRevision:7,toRevision:9,corrections:[]},8,9),/版次不符/);
  assert.throws(()=>readCorrections({fromRevision:8,toRevision:9,corrections:[
    {marker:'old-lane',target:'lane-east',chapter:'zz'},
  ]},8,9),/摘要/);
  const row={marker:'old-lane',target:'lane-east',chapter:fingerprint(Buffer.from('上册：古巷'))};
  assert.throws(()=>readCorrections({fromRevision:8,toRevision:9,corrections:[row,row]},8,9),/重复/);
  assert.equal(readCorrections({fromRevision:8,toRevision:9,corrections:[row]},8,9).corrections.length,1);
});

test('交接包只含本批旧馆签覆盖部分，接待点本地独立复算',()=>{
  const {fx,oldProof,before}=desk();
  const movedProof=issueProof(fx.moved.edition,fx.moved.parcels,['front-gate','lane-east','market-north']);
  const pack=packHandover(oldProof,movedProof,fx.moved.corrections);
  const received=openHandover(pack);
  assert.deepEqual(received.markers,['old-lane','old-market']);
  assert.deepEqual(received.scope,{parcels:2,entries:6,coveredOnly:true});
  assert.deepEqual(received.pending,[]);
  assert.deepEqual(received.entries.map(x=>[x.marker,x.relocation.status]),
    [['old-lane','confirmed'],['old-market','confirmed']]);
  assert.deepEqual(received.reusableMedia,
    [{volume:'volume-a',key:20,fingerprint:fingerprint(fx.contents.laneFilm.bytes)}]);
  assert.deepEqual(received.media.map(x=>[x.volume,x.key,x.verdict]),
    [['volume-a',20,'reusable'],['volume-b',12,'changed']]);
  assert.equal(received.oldProof,before.id);
  assert.deepEqual(handoverText(received,'old-market').decoded.map(x=>x.lines),
    [['下册：旧市'],['集市北门']]);
  assert.deepEqual(handoverMedia(received,'old-lane','volume-a',20),Buffer.from([1,7,4,2,0,67,30]));
  assert.throws(()=>handoverText(received,'front-gate'),/不在交接包覆盖范围/);
  assert.throws(()=>handoverMedia(received,'old-market','volume-a',20),/没有可导出/);
  assert.equal(verifyProof(oldProof).id,before.id);
  assert.deepEqual(verifyProof(oldProof).claims,before.claims);
  assert.throws(()=>openHandover(oldProof),/版本未知/);
  assert.throws(()=>verifyProof(pack),/版本未知/);
});

test('交接包拒绝范围外正文、缺件和篡改',()=>{
  const {fx,oldProof}=desk();
  const movedProof=issueProof(fx.moved.edition,fx.moved.parcels,['front-gate','lane-east','market-north']);
  const {doc,parcels}=handoverParts(oldProof,movedProof,fx.moved.corrections);
  const extra=[{label:'volume-a',owner:'front-desk',bytes:packVolume(8,
    [fx.contents.gateChapter,fx.contents.laneChapter,fx.contents.laneCaption,fx.contents.laneFilm])},
    ...parcels.slice(1)];
  assert.throws(()=>openHandover(assembleHandover(doc,extra)),/范围外的条目/);
  const missing=[{label:'volume-a',owner:'front-desk',bytes:packVolume(8,
    [fx.contents.laneChapter,fx.contents.laneFilm])},...parcels.slice(1)];
  assert.throws(()=>openHandover(assembleHandover(doc,missing)),/辅助资料：old-lane/);
  const smuggled=[...parcels,
    {label:'volume-z',owner:'front-desk',bytes:packVolume(8,[fx.contents.gateChapter])}];
  assert.throws(()=>openHandover(assembleHandover(doc,smuggled)),/未登记的卷册/);
  const wrongOwner=[{label:'volume-a',owner:'side-desk',bytes:parcels[0]!.bytes},...parcels.slice(1)];
  assert.throws(()=>openHandover(assembleHandover(doc,wrongOwner)),/送件人/);
  const valid=assembleHandover(doc,parcels);
  assert.throws(()=>openHandover(valid.subarray(0,-3)),/整体摘要/);
  assert.throws(()=>openHandover(Buffer.concat([valid,Buffer.from([0])])),/整体摘要|额外字节/);
  const damaged=Buffer.from(valid);
  damaged[damaged.length-40]^=1;
  assert.throws(()=>openHandover(damaged),/整体摘要/);
});

test('公开命令完成旧签读者答复和接待点交接',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'guide-relocate-'));
  try {
    const {fx,oldProof,before}=desk();
    const movedProof=issueProof(fx.moved.edition,fx.moved.parcels,['front-gate','lane-east','market-north']);
    const oldPath=join(dir,'old.gpr'),newPath=join(dir,'new.gpr');
    const sheetPath=join(dir,'corrections.json'),packPath=join(dir,'desk.hvr'),mediaPath=join(dir,'film.bin');
    await writeFile(oldPath,oldProof);
    await writeFile(newPath,movedProof);
    await writeFile(sheetPath,JSON.stringify(fx.moved.corrections));
    const answer=await run('relocate',[oldPath,newPath,sheetPath,'page','18']) as any;
    assert.equal(answer.verdict,'ready');
    assert.equal(answer.found.marker,'old-lane');
    assert.deepEqual(answer.text.decoded[0].lines,['上册：古巷']);
    assert.deepEqual(answer.relocation,{status:'confirmed',marker:'lane-east',from:30,through:44,
      registered:true,contentMatch:true});
    assert.deepEqual(answer.nowAtPages.map((x:any)=>x.marker),['front-gate']);
    const unlisted=await run('relocate',[oldPath,newPath,sheetPath,'page','20']) as any;
    assert.equal(unlisted.verdict,'unlisted');
    assert.equal(unlisted.relocation,null);
    await run('handover',[oldPath,newPath,sheetPath,packPath]);
    const received=await run('receive',[packPath]) as any;
    assert.equal(received.scope.coveredOnly,true);
    assert.deepEqual(received.pending,[]);
    assert.deepEqual(received.reusableMedia.map((x:any)=>[x.volume,x.key]),[['volume-a',20]]);
    const read=await run('handover-read',[packPath,'old-market']) as any;
    assert.deepEqual(read.decoded.map((x:any)=>x.lines),[['下册：旧市'],['集市北门']]);
    await run('handover-media',[packPath,'old-lane','volume-a','20',mediaPath]);
    assert.deepEqual(await readFile(mediaPath),Buffer.from([1,7,4,2,0,67,30]));
    const again=await run('verify',[oldPath]) as any;
    assert.equal(again.id,before.id);
    assert.deepEqual(again.claims,before.claims);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});

test('只改图注的册子同样产出交接包，旧图注按当时资料可查',()=>{
  const {fx,oldProof,before}=desk();
  const captionedProof=issueProof(fx.captioned.edition,fx.captioned.parcels,['old-lane','old-market']);
  const pack=packHandover(oldProof,captionedProof,fx.captioned.corrections);
  const received=openHandover(pack);
  assert.deepEqual(received.entries.map(x=>[x.marker,x.relocation.status]),
    [['old-lane','confirmed'],['old-market','confirmed']]);
  assert.deepEqual(received.reusableMedia.map(x=>[x.volume,x.key]),[['volume-a',20],['volume-b',12]]);
  assert.deepEqual(handoverText(received,'old-lane').decoded.map(x=>x.lines),
    [['上册：古巷'],['西巷入口','图中可见木门']]);
  const fresh=verifyProof(captionedProof);
  assert.equal(fresh.guide.outcome.route[0]?.support[0]?.fingerprint,
    fingerprint(fx.contents.laneCaptionRevised.bytes));
  assert.equal(before.guide.outcome.route[0]?.support[0]?.fingerprint,
    fingerprint(fx.contents.laneCaption.bytes));
});
