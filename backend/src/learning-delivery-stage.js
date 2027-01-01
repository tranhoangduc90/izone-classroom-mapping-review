// Small, read-only operator setting. One atomic rename per stage, no changes to login or attendance.
import {readFileSync} from 'node:fs';
export function deliveryStage(env=process.env,read=readFileSync){
  if(!env.LEARNING_DELIVERY_STAGE_FILE)return {watch:env.LEARNING_DELIVERY_WATCH,
    live:env.LEARNING_DELIVERY_LIVE_ROSTER,makeup:env.LEARNING_DELIVERY_MAKEUP==='1'};
  let stage;
  try{stage=read(env.LEARNING_DELIVERY_STAGE_FILE,'utf8').trim();}catch{return {};}
  const match=/^(observe|pilot):([1-9]\d{0,17})$/.exec(stage);
  if(match)return {watch:match[2],live:match[1]==='pilot'?match[2]:undefined,makeup:false};
  if(stage==='all'||stage==='makeup')return {watch:'all',live:'all',makeup:stage==='makeup'};
  return {};
}
