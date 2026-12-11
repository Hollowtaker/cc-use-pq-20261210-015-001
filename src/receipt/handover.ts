import { packVolume, scanVolume } from '../booklet.js';
import { MAX_BYTES, MAX_SHIPMENTS, type Parcel } from '../catalog/stock.js';
import { fingerprint, labelOf, readEdition, type Edition } from '../edition/manifest.js';
import {
  mediaReuse, readCorrections, relocateEntries, type CorrectionSheet,
} from '../edition/relocation.js';
import { buildGuide, byMarker, extractMedia, type Guide } from '../reader/navigation.js';
import { visibleText } from '../reader/reader-desk.js';
import { verifyProof } from './guide-proof.js';

const MARK = Buffer.from('HVR1');
const SHA = 32;
const MAX_DOC = 700_000;
export const MAX_HANDOVER = MAX_BYTES + MAX_DOC + MAX_SHIPMENTS*128 + 128;

class Slice {
  private at = 0;
  constructor(private readonly value: Buffer) {}

  cut(size: number) {
    if (!Number.isInteger(size) || size<0 || size>this.value.length-this.at) {
      throw new RangeError('交接包在字节位置 '+this.at+' 截断');
    }
    const bytes = this.value.subarray(this.at,this.at+size);
    this.at += size;
    return bytes;
  }

  word() {
    return this.cut(4).readUInt32BE();
  }

  octet() {
    return this.cut(1)[0]!;
  }

  name() {
    const size = this.octet();
    if (size<1 || size>32) {
      throw new RangeError('交接包中的卷名尺寸无效');
    }
    return labelOf(new TextDecoder('utf-8',{fatal:true}).decode(this.cut(size)));
  }

  done() {
    if (this.at!==this.value.length) {
      throw new RangeError('交接包包含未登记的额外字节');
    }
  }
}

function word(n: number) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(n);
  return size;
}

function name(value: string) {
  const bytes = Buffer.from(labelOf(value),'ascii');
  return Buffer.concat([Buffer.from([bytes.length]),bytes]);
}

const compare = (a: Parcel,b: Parcel) => a.label.localeCompare(b.label,'en') || a.owner.localeCompare(b.owner,'en')
  || Buffer.compare(a.bytes,b.bytes);

export interface HandoverDoc {
  format: number;
  markers: string[];
  corrections: unknown;
  old: {proof: string; id: string; outcome: Guide['outcome']};
  fresh: {proof: string; id: string; outcome: Guide['outcome']};
}

export function assembleHandover(doc: HandoverDoc, parcels: Parcel[]) {
  const body = Buffer.from(JSON.stringify(doc));
  if (body.length>MAX_DOC) {
    throw new RangeError('交接包登记资料超出限制');
  }
  const input = [...parcels].sort(compare);
  if (!input.length || input.length>MAX_SHIPMENTS) {
    throw new RangeError('交接包卷册数量无效');
  }
  const chunks = [MARK,word(body.length),body,Buffer.from([input.length])];
  for (const item of input) {
    chunks.push(name(item.label),name(item.owner),word(item.bytes.length),
      Buffer.from(fingerprint(item.bytes),'hex'),item.bytes);
  }
  const packed = Buffer.concat(chunks);
  if (packed.length+SHA>MAX_HANDOVER) {
    throw new RangeError('交接包超出传递限制');
  }
  return Buffer.concat([packed,Buffer.from(fingerprint(packed),'hex')]);
}

export function handoverParts(oldProof: Buffer, newProof: Buffer, corrections: unknown) {
  const before = verifyProof(oldProof);
  const after = verifyProof(newProof);
  const oldGuide = before.guide;
  const newGuide = after.guide;
  const sheet = readCorrections(corrections,
    oldGuide.outcome.edition.revision,newGuide.outcome.edition.revision);
  const markers = before.claims.map(row=>row.marker);
  const covered = new Set(markers);
  const edition = oldGuide.outcome.edition;
  const reduced: Edition = {revision:edition.revision,volumes:edition.volumes,
    starts:edition.starts.filter(row=>covered.has(row.marker))};
  const needed = new Map<string,Map<number,{key:number; kind:'chapter'|'caption'|'media'; bytes:Buffer}>>();
  for (const stop of oldGuide.outcome.route) {
    if (!covered.has(stop.marker)) {
      continue;
    }
    for (const resource of [stop.main,...stop.support]) {
      if (resource.state!=='ready') {
        continue;
      }
      const row = oldGuide.stock.kept.get(resource.volume)?.entries.get(resource.key);
      if (row?.state!=='ready' || fingerprint(row.bytes)!==resource.fingerprint) {
        throw new RangeError('交接包未能取得已核验的条目原件');
      }
      const bucket = needed.get(resource.volume) ?? new Map();
      bucket.set(resource.key,{key:resource.key,kind:resource.kind,bytes:row.bytes});
      needed.set(resource.volume,bucket);
    }
  }
  const owners = new Map(edition.volumes.map(row=>[row.label,row.owner]));
  const parcels: Parcel[] = [...needed.entries()].map(([label,entries])=>({
    label,owner:owners.get(label)!,bytes:packVolume(edition.revision,[...entries.values()]),
  }));
  const reducedGuide = buildGuide(reduced,parcels);
  for (const marker of markers) {
    if (byMarker(reducedGuide,marker)?.main.state!=='ready') {
      throw new RangeError('交接包无法覆盖入口：'+marker);
    }
  }
  const doc: HandoverDoc = {format:1,markers,corrections:sheet,
    old:{proof:before.id,id:oldGuide.id,outcome:oldGuide.outcome},
    fresh:{proof:after.id,id:newGuide.id,outcome:newGuide.outcome}};
  return {doc,parcels};
}

export function packHandover(oldProof: Buffer, newProof: Buffer, corrections: unknown) {
  const {doc,parcels} = handoverParts(oldProof,newProof,corrections);
  return assembleHandover(doc,parcels);
}

function parseDoc(raw: unknown): HandoverDoc {
  const doc = raw as HandoverDoc;
  if (!doc || typeof doc!=='object' || doc.format!==1
      || !Array.isArray(doc.markers) || !doc.markers.length || doc.markers.length>100
      || new Set(doc.markers).size!==doc.markers.length) {
    throw new RangeError('交接包覆盖范围无效');
  }
  const markers = doc.markers.map(row=>labelOf(row));
  if (markers.some((row,index)=>index && row<=markers[index-1]!)) {
    throw new RangeError('交接包覆盖范围顺序无效');
  }
  for (const side of ['old','fresh'] as const) {
    const part = doc[side];
    if (!part || typeof part!=='object' || typeof part.id!=='string' || !/^[a-f0-9]{64}$/.test(part.id)
        || typeof part.proof!=='string' || !/^[a-f0-9]{64}$/.test(part.proof)
        || !part.outcome || typeof part.outcome!=='object' || !Array.isArray(part.outcome.route)
        || fingerprint(JSON.stringify(part.outcome))!==part.id) {
      throw new RangeError('交接包内版面承诺与摘要不符');
    }
  }
  return doc;
}

export function openHandover(raw: Buffer) {
  if (raw.length<MARK.length+4+1+SHA || raw.length>MAX_HANDOVER) {
    throw new RangeError('交接包长度无效');
  }
  const body = raw.subarray(0,-SHA);
  if (fingerprint(body)!==raw.subarray(-SHA).toString('hex')) {
    throw new RangeError('交接包整体摘要不符');
  }
  const reader = new Slice(body);
  if (!reader.cut(MARK.length).equals(MARK)) {
    throw new RangeError('交接包版本未知');
  }
  const docLength = reader.word();
  if (docLength>MAX_DOC) {
    throw new RangeError('交接包登记资料超出限制');
  }
  const doc = parseDoc(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(reader.cut(docLength))));
  const count = reader.octet();
  if (count<1 || count>MAX_SHIPMENTS) {
    throw new RangeError('交接包卷册数量无效');
  }
  const parcels: Parcel[] = [];
  let remaining = MAX_BYTES;
  for (let i=0;i<count;i++) {
    const label = reader.name();
    const owner = reader.name();
    const size = reader.word();
    if (size>remaining) {
      throw new RangeError('交接包内原件字节数超限');
    }
    remaining -= size;
    const digest = reader.cut(SHA);
    const bytes = Buffer.from(reader.cut(size));
    if (fingerprint(bytes)!==digest.toString('hex')) {
      throw new RangeError('交接包卷册的原字节摘要不符');
    }
    const row = {label,owner,bytes};
    if (parcels.length && compare(parcels.at(-1)!,row)>0) {
      throw new RangeError('交接包卷册清单顺序无效');
    }
    parcels.push(row);
  }
  reader.done();
  const markers = doc.markers.map(row=>labelOf(row));
  const covered = new Set(markers);
  const oldOutcome = doc.old.outcome;
  const newOutcome = doc.fresh.outcome;
  const oldEdition = readEdition(oldOutcome.edition);
  const newEdition = readEdition(newOutcome.edition);
  const sheet = readCorrections(doc.corrections,oldEdition.revision,newEdition.revision);
  const starts = oldEdition.starts.filter(row=>covered.has(row.marker));
  if (starts.length!==markers.length) {
    throw new RangeError('交接包登记了版面未列的入口');
  }
  const declared = new Map(oldEdition.volumes.map(row=>[row.label,row.owner]));
  const referenced = new Map<string,{kind:string; digest:string}>();
  for (const start of starts) {
    for (const link of [start.main,...start.supporting]) {
      referenced.set(link.volume+'/'+link.key,{kind:link.kind,digest:link.digest});
    }
  }
  let entries = 0;
  for (const parcel of parcels) {
    const owner = declared.get(parcel.label);
    if (!owner) {
      throw new RangeError('交接包含有版面未登记的卷册');
    }
    if (owner!==parcel.owner) {
      throw new RangeError('交接包卷册送件人与登记不符');
    }
    for (const entry of scanVolume(parcel.bytes).entries) {
      entries++;
      if (entry.state!=='ready') {
        throw new RangeError('交接包含有无法核验的条目');
      }
      const link = referenced.get(parcel.label+'/'+entry.key);
      if (!link || link.kind!==entry.kind || link.digest!==fingerprint(entry.bytes)) {
        throw new RangeError('交接包含有登记范围外的条目');
      }
    }
  }
  const reduced: Edition = {revision:oldEdition.revision,volumes:oldEdition.volumes,starts};
  const guide = buildGuide(reduced,parcels);
  for (const marker of markers) {
    const original = oldOutcome.route.find(row=>row.marker===marker);
    const carried = byMarker(guide,marker);
    if (!original || original.main.state!=='ready' || !carried || carried.main.state!=='ready'
        || carried.main.fingerprint!==original.main.fingerprint) {
      throw new RangeError('交接包未能复算旧版入口：'+marker);
    }
    for (const sup of original.support) {
      if (sup.state!=='ready') {
        continue;
      }
      const found = carried.support.find(x=>x.volume===sup.volume && x.key===sup.key);
      if (!found || found.state!=='ready' || found.fingerprint!==sup.fingerprint) {
        throw new RangeError('交接包缺少覆盖入口的辅助资料：'+marker);
      }
    }
  }
  const coveredStops = markers.map(marker=>oldOutcome.route.find(row=>row.marker===marker)!);
  const resolved = relocateEntries(coveredStops,newOutcome.route,sheet);
  const media = mediaReuse(coveredStops,newOutcome.route);
  const pending = resolved.flatMap(row=>row.relocation.status==='pending'
    ?[{marker:row.marker,reason:row.relocation.reason,candidates:row.relocation.candidates}]:[]);
  const reusableMedia = media.filter(row=>row.verdict==='reusable')
    .map(row=>({volume:row.volume,key:row.key,fingerprint:row.fingerprint}));
  return {id:fingerprint(raw),markers,corrections:sheet,
    fromRevision:oldEdition.revision,toRevision:newEdition.revision,
    oldProof:doc.old.proof,newProof:doc.fresh.proof,
    guide,entries:resolved,pending,media,reusableMedia,
    scope:{parcels:parcels.length,entries,coveredOnly:true}};
}

export type Handover = ReturnType<typeof openHandover>;

function coveredMarker(pack: Handover, marker: string) {
  if (!pack.markers.includes(labelOf(marker))) {
    throw new RangeError('入口不在交接包覆盖范围');
  }
  return marker;
}

export function handoverText(pack: Handover, marker: string) {
  return visibleText(pack.guide,coveredMarker(pack,marker));
}

export function handoverMedia(pack: Handover, marker: string, volume: string, key: number) {
  return extractMedia(pack.guide,coveredMarker(pack,marker),volume,key);
}
