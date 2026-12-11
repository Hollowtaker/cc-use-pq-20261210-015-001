import { labelOf } from './manifest.js';
import type { Guide } from '../reader/navigation.js';

type Route = Guide['outcome']['route'][number];

export interface Correction {
  marker: string;
  target: string;
  chapter: string;
}

export interface CorrectionSheet {
  fromRevision: number;
  toRevision: number;
  corrections: Correction[];
}

const MAX_CORRECTIONS = 256;

function revision(value: unknown, field: string) {
  if (!Number.isInteger(value) || (value as number)<1 || (value as number)>65535) {
    throw new RangeError('更正登记中的'+field+'无效');
  }
  return value as number;
}

export function readCorrections(input: unknown, fromRevision: number, toRevision: number): CorrectionSheet {
  const sheet = input as CorrectionSheet;
  if (!sheet || typeof sheet!=='object' || !Array.isArray(sheet.corrections)
      || sheet.corrections.length>MAX_CORRECTIONS) {
    throw new RangeError('更正登记清单无效');
  }
  if (revision(sheet.fromRevision,'旧版号')!==fromRevision || revision(sheet.toRevision,'新版号')!==toRevision) {
    throw new RangeError('更正登记与对照的印刷版次不符');
  }
  const seen = new Set<string>();
  const corrections = sheet.corrections.map(raw=>{
    const row = raw as Correction;
    if (!row || typeof row!=='object') {
      throw new RangeError('更正登记清单无效');
    }
    labelOf(row.marker);
    labelOf(row.target);
    if (typeof row.chapter!=='string' || !/^[a-f0-9]{64}$/.test(row.chapter)) {
      throw new RangeError('更正登记缺少目标章节摘要');
    }
    if (seen.has(row.marker)) {
      throw new RangeError('更正登记入口重复');
    }
    seen.add(row.marker);
    return {marker:row.marker,target:row.target,chapter:row.chapter};
  });
  return {fromRevision,toRevision,corrections};
}

export interface Candidate {
  marker: string;
  from: number;
  through: number;
  basis: 'registered' | 'content-match';
}

export type Relocation =
  | {status:'confirmed'; marker:string; from:number; through:number; registered:boolean; contentMatch:boolean}
  | {status:'pending'; reason:'registry-conflict'|'ambiguous'; candidates:Candidate[]}
  | {status:'no-location'};

function candidate(stop: Route, basis: Candidate['basis']): Candidate {
  return {marker:stop.marker,from:stop.from,through:stop.through,basis};
}

export function relocateStop(oldStop: Route, newRoute: Route[], sheet: CorrectionSheet): Relocation {
  const declared = sheet.corrections.find(row=>row.marker===oldStop.marker);
  const digest = oldStop.main.state==='ready'?oldStop.main.fingerprint:null;
  const matches = digest?newRoute.filter(row=>row.main.fingerprint===digest):[];
  if (declared) {
    const target = newRoute.find(row=>row.marker===declared.target);
    if (!target || target.main.fingerprint!==declared.chapter) {
      return {status:'pending',reason:'registry-conflict',
        candidates:matches.map(row=>candidate(row,'content-match'))};
    }
    const rivals = matches.filter(row=>row.marker!==target.marker);
    if (rivals.length) {
      return {status:'pending',reason:'ambiguous',
        candidates:[candidate(target,'registered'),...rivals.map(row=>candidate(row,'content-match'))]};
    }
    return {status:'confirmed',marker:target.marker,from:target.from,through:target.through,
      registered:true,contentMatch:matches.length===1};
  }
  if (matches.length===1) {
    const only = matches[0]!;
    return {status:'confirmed',marker:only.marker,from:only.from,through:only.through,
      registered:false,contentMatch:true};
  }
  if (matches.length>1) {
    return {status:'pending',reason:'ambiguous',candidates:matches.map(row=>candidate(row,'content-match'))};
  }
  return {status:'no-location'};
}

export interface RelocationEntry {
  marker: string;
  from: number;
  through: number;
  status: Route['status'];
  relocation: Relocation;
}

export function relocateEntries(oldStops: Route[], newRoute: Route[], sheet: CorrectionSheet): RelocationEntry[] {
  return oldStops.map(stop=>({
    marker:stop.marker,from:stop.from,through:stop.through,status:stop.status,
    relocation:relocateStop(stop,newRoute,sheet),
  }));
}

export function nowAtPages(oldStop: {from:number; through:number}, newRoute: Route[]) {
  return newRoute
    .filter(row=>row.from<=oldStop.through && row.through>=oldStop.from)
    .map(row=>({marker:row.marker,from:row.from,through:row.through,status:row.status}));
}

export interface MediaReuse {
  volume: string;
  key: number;
  fingerprint: string | null;
  readers: string[];
  verdict: 'reusable' | 'changed' | 'retired' | 'unavailable';
  usedBy: string[];
}

export function mediaReuse(oldStops: Route[], newRoute: Route[]): MediaReuse[] {
  const rows = new Map<string,{
    volume:string; key:number; fingerprint:string|null; readers:Set<string>;
    verdict:MediaReuse['verdict']; usedBy:string[];
  }>();
  for (const stop of oldStops) {
    for (const sup of stop.support) {
      if (sup.kind!=='media') {
        continue;
      }
      const id = sup.volume+'/'+sup.key;
      const row = rows.get(id) ?? {volume:sup.volume,key:sup.key,fingerprint:null,
        readers:new Set<string>(),verdict:'unavailable' as const,usedBy:[]};
      row.readers.add(stop.marker);
      if (sup.state==='ready' && sup.fingerprint) {
        row.fingerprint = sup.fingerprint;
        row.usedBy = newRoute.filter(next=>
          next.support.some(x=>x.kind==='media' && x.state==='ready' && x.fingerprint===sup.fingerprint)
        ).map(x=>x.marker);
        if (row.usedBy.length) {
          row.verdict = 'reusable';
        } else {
          const sameName = newRoute.some(next=>
            next.support.some(x=>x.kind==='media' && x.volume===sup.volume && x.key===sup.key));
          row.verdict = sameName?'changed':'retired';
        }
      }
      rows.set(id,row);
    }
  }
  return [...rows.values()]
    .map(row=>({...row,readers:[...row.readers].sort()}))
    .sort((a,b)=>a.volume.localeCompare(b.volume,'en') || a.key-b.key);
}
