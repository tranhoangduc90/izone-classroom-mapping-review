import { analyzePracticeConversation } from './src/speaking-practice-worker.js';

const cases = [
  ['to-v','Dạng động từ: to-V','I plan to + verb','What do you plan to do this weekend?','I plan to go cycling.','Add why you chose that activity, keeping plan to.','I plan to go cycling early because the road is quieter in the morning.'],
  ['relative','Mệnh đề quan hệ','who describes a person','Who was your favourite teacher?','My favourite was my history teacher, who used stories.','Give a concrete example after the relative clause.','My favourite was my history teacher, who told us stories about daily life to explain difficult events.'],
  ['linking','Dạng từ sau linking verbs','felt nervous and seemed friendly','How did you feel when you moved?','I felt nervous moving away.','Describe what changed by using seemed plus an adjective.','I felt nervous at first, but my new neighbours seemed friendly when they invited me for tea.'],
  ['pros-cons','Lợi ích – Tác hại','present a benefit and a drawback','How does online learning affect students?','It saves time, but students can become isolated.','Make the benefit specific and give a way to manage the drawback.','It saves travel time, but students may feel isolated. Weekly group discussions can help them stay connected.'],
  ['past','Thì quá khứ khi kể chuyện','use past simple for a sequence of events','Tell me about a difficult journey.','I missed a train and caught another one.','Add what you did in between and when it happened. Keep past tense.','I missed a train last year, so I called a friend, waited an hour and caught the next one.'],
  ['compare','Từ nối khi so sánh','use whereas for contrast','How are the city and the village different?','The city is busier, whereas the village is quiet.','Support the contrast with one detail about each place.','The city has heavy traffic throughout the day, whereas the village has empty roads and only a few shops.'],
];

function chat([, title, skill, question, answer, feedback, repeat]) {
  return [
    {role:'user',text:`Please coach me on ${title}. My target is to ${skill}.`},
    {role:'assistant',text:'First, give a short example using the target structure.'},
    {role:'user',text:answer},
    {role:'assistant',text:`Good. Now apply it to a full IELTS Speaking answer.\n${question}`},
    {role:'user',text:answer},
    {role:'assistant',text:feedback},
    {role:'user',text:repeat},
  ];
}

const probes = cases.map(spec=>({id:spec[0],title:spec[1],expected:true,messages:chat(spec)}));
probes.push({id:'missing-repeat', title:cases[0][1], expected:false, messages:chat(cases[0]).slice(0,-1)});
probes.push({id:'learner-pastes-question', title:cases[0][1], expected:false, messages:[{role:'user',text:cases[0][3]},{role:'assistant',text:'Here is a model answer: I plan to visit a museum.'},{role:'user',text:'What do you hope to do this summer?'},{role:'assistant',text:'Here is another model answer: I hope to visit my uncle.'}]});

async function run(probe) {
  let calls = 0;
  const transport = async (url, options) => {
    calls++;
    return fetch(url, options);
  };
  try {
    const result = await analyzePracticeConversation(probe.messages, probe.title, transport);
    const pass = result.completed === probe.expected && (!probe.expected || String(result.completedTurns[0]) === '4,5,6,7');
    return {id:probe.id, expected:probe.expected, completed:result.completed, missingStep:result.missingStep, turns:result.completedTurns, calls, pass};
  } catch(error) {
    return {id:probe.id, expected:probe.expected, calls, code:error.code || 'UNEXPECTED_ERROR', cause:error.cause?.code || error.cause?.cause?.code, pass:false};
  }
}
for (let offset=0; offset<probes.length; offset+=2) {
  for (const result of await Promise.all(probes.slice(offset, offset+2).map(run))) {
    console.log(JSON.stringify(result));
    if (!result.pass) process.exitCode=1;
  }
}
