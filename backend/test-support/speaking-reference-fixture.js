import assert from 'node:assert/strict';

export function bindFixtureReferences(payload, prompt) {
  if (/^\{"id":\d+,"text":/m.test(prompt)) {
    const choices = new Map();
    let message, segment;
    for (const line of prompt.split('\n')) {
      const heading = /^\[(\d+)\] (assistant|user) /.exec(line);
      if (heading) {
        message = heading[1];
        segment = 0;
      }
      const choice = /^\{"id":(\d+),"text":/.exec(line);
      if (choice && message) choices.set(`@m${message}.s${++segment}`, Number(choice[1]));
    }
    return JSON.parse(JSON.stringify(payload, (_key, value) => choices.get(value) ?? value));
  }
  const scope=prompt.match(/"id":"@m\d+\.s\d+(\.k[a-f0-9]{16})"/)?.[1];
  assert.ok(scope,'Speaking reference catalog missing from provider prompt');
  return JSON.parse(JSON.stringify(payload,(_key,value)=>
    typeof value==='string'&&/^@m\d+\.s\d+$/.test(value)?value+scope:value));
}
