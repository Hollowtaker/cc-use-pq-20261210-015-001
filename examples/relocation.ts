import assert from 'node:assert/strict';
import { byPage } from '../src/reader/navigation.js';
import { visibleText } from '../src/reader/reader-desk.js';
import { issueProof, verifyProof } from '../src/receipt/guide-proof.js';
import { readCorrections, relocateStop, nowAtPages } from '../src/edition/relocation.js';
import { packHandover, openHandover, handoverText, handoverMedia } from '../src/receipt/handover.js';
import { relocationCollection } from '../tests/collection.js';

const fx=relocationCollection();
const oldProof=issueProof(fx.oldEdition,fx.oldParcels,['old-lane','old-market']);
const before=verifyProof(oldProof);

// 改排的册子：旧第十八页的篇目移走，同页变成另一个入口
const movedProof=issueProof(fx.moved.edition,fx.moved.parcels,['front-gate','lane-east','market-north']);
const moved=verifyProof(movedProof);
const sheet=readCorrections(fx.moved.corrections,8,9);
const stop=byPage(before.guide,18)!;
assert.equal(stop.marker,'old-lane');
assert.equal(byPage(moved.guide,18)?.marker,'front-gate');
const relocated=relocateStop(stop,moved.guide.outcome.route,sheet);
assert.equal(relocated.status,'confirmed');
assert.equal(relocated.status==='confirmed'&&relocated.marker,'lane-east');
assert.equal(nowAtPages(stop,moved.guide.outcome.route)[0]?.marker,'front-gate');
assert.deepEqual(visibleText(before.guide,'old-lane').decoded[0]?.lines,['上册：古巷']);

// 只改图注的册子：同一查阅过程，章节摘要不变即原位确认
const captionedProof=issueProof(fx.captioned.edition,fx.captioned.parcels,['old-lane','old-market']);
const captioned=verifyProof(captionedProof);
const noMoves=readCorrections(fx.captioned.corrections,8,9);
const stayed=relocateStop(stop,captioned.guide.outcome.route,noMoves);
assert.deepEqual(stayed,{status:'confirmed',marker:'old-lane',from:1,through:19,
  registered:false,contentMatch:true});

// 接待点交接包：只含本批旧馆签覆盖部分，本地独立复算
const pack=packHandover(oldProof,movedProof,fx.moved.corrections);
const received=openHandover(pack);
assert.equal(received.scope.coveredOnly,true);
assert.deepEqual(received.pending,[]);
assert.deepEqual(received.reusableMedia.map(x=>[x.volume,x.key]),[['volume-a',20]]);
assert.equal(received.media.find(x=>x.key===12)?.verdict,'changed');
assert.deepEqual(handoverText(received,'old-market').decoded[0]?.lines,['下册：旧市']);
assert.deepEqual(handoverMedia(received,'old-lane','volume-a',20),Buffer.from([1,7,4,2,0,67,30]));

// 旧凭据在已部署接收端的复核结果不变
assert.equal(verifyProof(oldProof).id,before.id);
assert.deepEqual(verifyProof(oldProof).claims,before.claims);

console.log(JSON.stringify({covered:received.markers.length,
  confirmed:received.entries.filter(x=>x.relocation.status==='confirmed').length,
  reusableMedia:received.reusableMedia.length,
  changedMedia:received.media.filter(x=>x.verdict==='changed').length,
  handover:received.id}));
