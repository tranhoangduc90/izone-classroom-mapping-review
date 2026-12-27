// Only verified, immutable asset bytes may select these facts.
// Line charts are readings from the image, not precise raw observations.
const charts = new Map([
  ['66f945553c514fd40faf5b5009cfcddfecf8effb758338970c7b701f2ce8f598',{
    scope:'mock-k56-task1-mobile-v1',unit:'%',kind:'estimate',years:[2013,2014],
    values:{A:[35,40],B:[30,50]},note:'Năm 2014, B khoảng 50% và A khoảng 40%. Hai đường gặp nhau sau mốc 2013 và trước mốc 2014, dưới 40%. Xu hướng tăng của B vẫn đúng.',
    claims:[['crossing',/\b(?:passed|overtook|overtaking|crossed|surpassed)\s+(?:country\s+)?A\b[^.!?\n]{0,40}\b2014\b[^.!?\n]{0,16}\b50\s*%/i]]
  }],
  ['c77f854bcb39a1481d525d768ccbab8532c09dc5dbfe549c100c3149a8e8688d',{
    scope:'term-test-2-k56',unit:'tonnes',kind:'estimate',years:[2000,2005,2010,2015],
    values:{A:[12,11,9,8],B:[8,10,7,3],C:[4,6,7,10]},
    note:'Biểu đồ từ 2000 đến 2015. B đạt đỉnh khoảng 10 tấn năm 2005. B và C cùng khoảng 7 tấn năm 2010. B năm 2000 khoảng 8 tấn. Không suy độ chính xác đến nửa tấn từ nét vẽ.',
    claims:[['period',/\b(?:15[\s-]*year(?:s)?(?:\s+period)?\s+)?from 2000 to 2005\b/i],
      ['estimate',/\b(?:around|about|approximately|roughly|nearly)\s+8[.,]5\s+tonnes?\b/i]]
  }],
  ['c9b12474c5a00eb5ebacbecce0509cc5edf349bce8eef81aabd2a4b2da696c50',{
    scope:'term-test-2',unit:'million people',kind:'table',years:[2001,2005,2009],
    values:{Running:[1.4,1.7,2.2],Aerobics:[1.5,1.6,1.7],Tennis:[1,1.1,1.2],Cycling:[4.5,3.1,3.6],Swimming:[3.7,3.8,3.3]},
    note:'Bảng có năm hoạt động. Năm 2005, số người bơi là 3,8 triệu và đạp xe là 3,1 triệu. Chênh lệch là 0,7 triệu người.',
    claims:[['count',/\b(?:6|six)\s+(?:differents?\s+)?(?:physical\s+activities|sports)\b/i],
      ['difference',/\b0[.,]7\s+million\b/i]]
  }]
]);

export function figureReview({scope,issued,received,essay,components,readable}) {
  const unavailable=reason=>({status:'unverified',reason,
    message:'Chưa xác minh được hình hoặc dữ kiện đi kèm. Cần đối chiếu đề gốc trước khi nhận xét số liệu.'});
  if(readable!==true || !issued || issued!==received)return unavailable('image');
  const chart=charts.get(issued);
  if(!chart || chart.scope!==scope)return unavailable('revision');
  if(typeof essay!=='string' || !essay.trim())return unavailable('text');
  if(!Array.isArray(components))return unavailable('components');
  const names=new Map([['ta_overview','overview'],['ta_key_features_overview','overview'],['ta_data','data'],['ta_data_support','data'],
    ['Đặc điểm chính và tổng quan','overview'],['Dẫn chứng số liệu','data']]);
  const seen=new Set();
  for(const c of components){
    const key=names.get(c?.code??c?.label);
    if(!key||seen.has(key)||typeof c.feedback!=='string'||!c.feedback.trim())return unavailable('component');
    seen.add(key);
  }
  if(seen.size!==2)return unavailable('missing');
  const matches=[];
  for(const [kind,re] of chart.claims){
    const hit=re.exec(essay);
    if(hit && !(kind==='period' && hit.index>essay.search(/[.!?\n]/u) && essay.search(/[.!?\n]/u)>=0)){
      matches.push({kind,range:[hit.index,hit.index+hit[0].length]});
    }
  }
  return {status:'reference',revision:'figure-1',imageSha256:issued,
    unit:chart.unit,precision:chart.kind,years:[...chart.years],values:structuredClone(chart.values),message:chart.note,matches};
}
