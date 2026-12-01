import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

const screens=['overview','question'];
const outcomes=['rendered','initial','unchanged','superseded','recovery','manual'];
const milliseconds=value=>Number.isSafeInteger(value)&&value>=0;
const revision=value=>typeof value==='string'&&/^\d{1,18}$/.test(value);

export function parseEvent(line) {
  const start=line.indexOf('{');
  if(start<0)return null;
  try {
    const body=JSON.parse(line.slice(start));
    return typeof body?.message==='string' ? JSON.parse(body.message) : body;
  }catch{return null;}
}

function percentiles(values) {
  if(!values.length)return null;
  const sorted=values.sort((a,b)=>a-b);
  const percentile=ratio=>sorted[Math.ceil(sorted.length*ratio)-1];
  return {p50:percentile(.5),p95:percentile(.95),max:sorted.at(-1)};
}

export function measureDraftDisplay(events,{assignmentId,sinceMs,untilMs}) {
  const inWindow=ms=>milliseconds(ms)&&ms>sinceMs&&ms<=untilMs;
  const acknowledgements=new Map();
  const inconsistentAcks=new Set();
  const reads=new Map();
  const samples=new Map();
  for(const event of events){
    if(!event||event.schemaVersion!==1||event.assignmentId!==assignmentId)continue;
    if(event.type==='progress_log_draft_ack'&&event.status===200&&revision(event.analyticsRevision)){
      const at=Date.parse(event.serverOccurredAt);
      if(!inWindow(at))continue;
      if(acknowledgements.has(event.analyticsRevision)&&acknowledgements.get(event.analyticsRevision)!==at){
        inconsistentAcks.add(event.analyticsRevision);
      }
      acknowledgements.set(event.analyticsRevision,at);
    }
    if(event.type==='progress_log_draft_display_read'&&typeof event.readId==='string'&&revision(event.revision)&&screens.includes(event.screen)&&inWindow(event.responseAtMs)){
      reads.set(event.readId,event);
    }
    if(event.type==='progress_log_draft_display_sample'&&typeof event.readId==='string'&&outcomes.includes(event.outcome)&&
      milliseconds(event.visibleFromMs)&&milliseconds(event.visibleByMs)&&event.visibleFromMs<=event.visibleByMs&&inWindow(event.receivedAtMs)){
      if(!samples.has(event.readId))samples.set(event.readId,event);
    }
  }
  for(const key of inconsistentAcks)acknowledgements.delete(key);
  const surfaces={};
  for(const screen of screens){
    const counts=Object.fromEntries(outcomes.map(key=>[key,0]));
    const matchedRevisions=new Set();
    const lower=[];
    const upper=[];
    const width=[];
    let readsWithoutSample=0, renderedWithoutMatchingAck=0, alreadyVisible=0, withinTwoSeconds=0, overTwoSeconds=0, uncertain=0;
    for(const read of reads.values()){
      if(read.screen!==screen)continue;
      const sample=samples.get(read.readId);
      if(!sample){readsWithoutSample++;continue;}
      counts[sample.outcome]++;
      if(sample.outcome!=='rendered')continue;
      const ack=acknowledgements.get(read.revision);
      if(ack===undefined){renderedWithoutMatchingAck++;continue;}
      matchedRevisions.add(read.revision);
      const lo=sample.visibleFromMs-ack;
      const hi=sample.visibleByMs-ack;
      lower.push(lo);upper.push(hi);width.push(hi-lo);
      if(hi<0)alreadyVisible++;
      if(hi<=2000)withinTwoSeconds++;
      else if(lo>2000)overTwoSeconds++;
      else uncertain++;
    }
    surfaces[screen]={counts,readsWithoutSample,renderedWithoutMatchingAck,
      pairedSamples:lower.length, distinctPairedAcks:matchedRevisions.size,
      acksWithoutPairedSample:acknowledgements.size-matchedRevisions.size,
      alreadyVisible,withinTwoSeconds,overTwoSeconds,uncertain,
      lowerBoundMs:percentiles(lower),upperBoundMs:percentiles(upper),intervalWidthMs:percentiles(width)};
  }
  return {assignmentId,since:new Date(sinceMs).toISOString(),until:new Date(untilMs).toISOString(),
    distinctDraftAcks:acknowledgements.size,ambiguousAcks:inconsistentAcks.size,
    samplesWithoutRead:[...samples.keys()].filter(key=>!reads.has(key)).length,surfaces};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [assignmentId,since,until]=process.argv.slice(2);
  const zoned=value=>typeof value==='string'&&/(Z|[+-]\d{2}:\d{2})$/.test(value);
  const sinceMs=zoned(since)?Date.parse(since):NaN;
  const untilMs=zoned(until)?Date.parse(until):NaN;
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(assignmentId??'')||!(sinceMs<untilMs)){
    console.error('Usage: node ops/progress-log-draft-display-report.mjs <assignment UUID> <since ISO UTC> <until ISO UTC>');
    process.exitCode=2;
  }else{
    const selected=[];
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
      if(!line.includes(assignmentId))continue;
      const event=parseEvent(line);
      if(event?.type==='progress_log_draft_ack'||event?.type?.startsWith('progress_log_draft_display_'))selected.push(event);
    }
    console.log(JSON.stringify(measureDraftDisplay(selected,{assignmentId,sinceMs,untilMs}),null,2));
  }
}
