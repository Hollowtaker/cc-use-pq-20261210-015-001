import { packVolume,scanVolume } from '../src/booklet.js';
import type { Parcel } from '../src/catalog/stock.js';
import { fingerprint,type Edition,type Link } from '../src/edition/manifest.js';

const book1={key:2,kind:'chapter' as const,bytes:Buffer.from('上册：古巷')};
const label={key:15,kind:'caption' as const,bytes:Buffer.from('西巷入口\n图中可见木门')};
const book2={key:3,kind:'chapter' as const,bytes:Buffer.from('下册：旧市')};
const film={key:12,kind:'media' as const,bytes:Buffer.from([1,7,4,2,0,67,30])};

function makeLink(volume:string, entry:typeof book1|typeof label|typeof film):Link {
  return {volume,key:entry.key,kind:entry.kind,digest:fingerprint(entry.bytes)};
}

export function collection(revision=8) {
  const parcels:Parcel[] = [
    {label:'volume-a',owner:'front-desk',bytes:packVolume(revision,[book1,label])},
    {label:'volume-b',owner:'side-desk',bytes:packVolume(revision,[book2,film])},
  ];
  const edition:Edition={revision,volumes:parcels.map(({label,owner})=>({label,owner})),starts:[
    {marker:'old-lane',from:1,through:19,main:makeLink('volume-a',book1),
      supporting:[makeLink('volume-a',label),makeLink('volume-b',film)]},
    {marker:'old-market',from:22,through:39,main:makeLink('volume-b',book2),supporting:[makeLink('volume-b',film)]},
  ]};
  return {edition,parcels};
}

export function brokenFilm(input:Parcel) {
  const bytes=Buffer.from(input.bytes);
  const media=scanVolume(bytes).entries.find(x=>x.kind==='media')!;
  bytes[media.offset]^=1;
  return {...input,bytes};
}

export function differentMedia(input:Parcel,revision:number) {
  return {...input,bytes:packVolume(revision,[book2,{...film,bytes:Buffer.from([8,5,9,3])}])};
}

export function wrongMediaKind(input:Parcel,revision:number) {
  return {...input,bytes:packVolume(revision,[book2,{...film,kind:'caption',bytes:Buffer.from('所谓影像')}])};
}

const laneChapter={key:2,kind:'chapter' as const,bytes:Buffer.from('上册：古巷')};
const laneCaption={key:15,kind:'caption' as const,bytes:Buffer.from('西巷入口\n图中可见木门')};
const laneFilm={key:20,kind:'media' as const,bytes:Buffer.from([1,7,4,2,0,67,30])};
const marketChapter={key:3,kind:'chapter' as const,bytes:Buffer.from('下册：旧市')};
const marketCaption={key:14,kind:'caption' as const,bytes:Buffer.from('集市北门')};
const marketFilm={key:12,kind:'media' as const,bytes:Buffer.from([9,9,1,2])};
const gateChapter={key:1,kind:'chapter' as const,bytes:Buffer.from('新篇：门楼')};
const marketFilmRenamed={key:12,kind:'media' as const,bytes:Buffer.from([5,5,5])};
const laneCaptionRevised={key:15,kind:'caption' as const,bytes:Buffer.from('西巷入口\n图中可见木门（修缮后）')};
const marketCaptionRevised={key:14,kind:'caption' as const,bytes:Buffer.from('集市北门（已迁）')};

export function relocationCollection() {
  const oldEdition:Edition={revision:8,volumes:[
    {label:'volume-a',owner:'front-desk'},
    {label:'volume-b',owner:'side-desk'},
  ],starts:[
    {marker:'old-lane',from:1,through:19,main:makeLink('volume-a',laneChapter),
      supporting:[makeLink('volume-a',laneCaption),makeLink('volume-a',laneFilm)]},
    {marker:'old-market',from:22,through:39,main:makeLink('volume-b',marketChapter),
      supporting:[makeLink('volume-b',marketCaption),makeLink('volume-b',marketFilm)]},
  ]};
  const oldParcels:Parcel[]=[
    {label:'volume-a',owner:'front-desk',bytes:packVolume(8,[laneChapter,laneCaption,laneFilm])},
    {label:'volume-b',owner:'side-desk',bytes:packVolume(8,[marketChapter,marketCaption,marketFilm])},
  ];
  const movedEdition:Edition={revision:9,volumes:[
    {label:'volume-a',owner:'front-desk'},
    {label:'volume-b',owner:'side-desk'},
    {label:'volume-c',owner:'front-desk'},
  ],starts:[
    {marker:'front-gate',from:10,through:24,main:makeLink('volume-c',gateChapter),supporting:[]},
    {marker:'lane-east',from:30,through:44,main:makeLink('volume-a',laneChapter),
      supporting:[makeLink('volume-a',laneCaption),makeLink('volume-a',laneFilm)]},
    {marker:'market-north',from:46,through:60,main:makeLink('volume-b',marketChapter),
      supporting:[makeLink('volume-b',marketCaption),makeLink('volume-b',marketFilmRenamed)]},
  ]};
  const movedParcels:Parcel[]=[
    {label:'volume-a',owner:'front-desk',bytes:packVolume(9,[laneChapter,laneCaption,laneFilm])},
    {label:'volume-b',owner:'side-desk',bytes:packVolume(9,[marketChapter,marketCaption,marketFilmRenamed])},
    {label:'volume-c',owner:'front-desk',bytes:packVolume(9,[gateChapter])},
  ];
  const movedCorrections={fromRevision:8,toRevision:9,corrections:[
    {marker:'old-lane',target:'lane-east',chapter:fingerprint(laneChapter.bytes)},
    {marker:'old-market',target:'market-north',chapter:fingerprint(marketChapter.bytes)},
  ]};
  const captionedEdition:Edition={revision:9,volumes:oldEdition.volumes,starts:[
    {marker:'old-lane',from:1,through:19,main:makeLink('volume-a',laneChapter),
      supporting:[makeLink('volume-a',laneCaptionRevised),makeLink('volume-a',laneFilm)]},
    {marker:'old-market',from:22,through:39,main:makeLink('volume-b',marketChapter),
      supporting:[makeLink('volume-b',marketCaptionRevised),makeLink('volume-b',marketFilm)]},
  ]};
  const captionedParcels:Parcel[]=[
    {label:'volume-a',owner:'front-desk',bytes:packVolume(9,[laneChapter,laneCaptionRevised,laneFilm])},
    {label:'volume-b',owner:'side-desk',bytes:packVolume(9,[marketChapter,marketCaptionRevised,marketFilm])},
  ];
  const noCorrections={fromRevision:8,toRevision:9,corrections:[]};
  const contents={laneChapter,laneCaption,laneFilm,marketChapter,marketCaption,marketFilm,
    gateChapter,marketFilmRenamed,laneCaptionRevised,marketCaptionRevised};
  return {oldEdition,oldParcels,contents,
    moved:{edition:movedEdition,parcels:movedParcels,corrections:movedCorrections},
    captioned:{edition:captionedEdition,parcels:captionedParcels,corrections:noCorrections}};
}
