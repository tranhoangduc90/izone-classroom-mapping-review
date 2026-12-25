import {readFile} from 'node:fs/promises';
import {createLiveSource} from '/opt/izone-mapping-sync/activation/src/live-source.js';
import {courseScopeSnapshot,checkedErpPart,membershipsSnapshot} from '/opt/izone-mapping-sync/activation/src/erp67.js';
import {missingRooms,practicePeople} from './select.mjs';
const live=JSON.parse(await readFile(process.env.CREDENTIALS_DIRECTORY+'/mapping-sync.json','utf8'));
const source=createLiveSource(live.sources);
const observed=new Date().toISOString();
const scope=courseScopeSnapshot(await source.card(301),observed);
const pending=missingRooms(scope,JSON.parse(process.argv[2]));
const rooms=[];
const shards=new Map();
for(const item of pending){
 const part=Number(item.classId)%4;
 if(!shards.has(part))shards.set(part,checkedErpPart(await source.card(263+part),part));
 const snapshot=membershipsSnapshot([shards.get(part)],[item],observed,{scope:'class'});
 rooms.push({id:item.classId,code:item.classCode,people:practicePeople(snapshot)});
}
console.log(JSON.stringify({course:'67',complete:true,observed,rooms}));
