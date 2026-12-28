"""Build an isolated copy of the pinned Mock Test server, worker and storage."""
from pathlib import Path
from hashlib import sha256
import sys
trial=sys.argv[3:]==['--review-short']
base,dest=map(Path,sys.argv[1:3] if trial else sys.argv[1:])
def load(name,expected):
    data=(base/name).read_bytes()
    if sha256(data).hexdigest()!=expected:raise ValueError(name)
    return data.decode().replace('\r\n','\n')
def sub(s,a,b):
    if s.count(a)!=1:raise ValueError(a)
    return s.replace(a,b)
server=load('server.mjs','7979cdcdc8cbed3ddecd40f73cf4f38d2ad9314f71b6b542ec16565cbac56f7b')
store=load('store.mjs','bfdd545767e89939a83308131148e729a35964ddf2280b52b9a842768a76397a')
worker=load('worker.mjs','58cea0b008ba5273c5dfe65e5e4079182551183793c2154445782aaccc52c406')
store="import {bindSitting} from './sitting.mjs';\n"+store
store=sub(store,'  let engine;', '  let engine,allocation;')
store=sub(store,'    await engine.transaction(async tx => {', '''    ({engine,allocation}=await bindSitting(engine,examId));
    await engine.transaction(async tx => {''')
store=sub(store,'    async read(studentId) {','    allocation,\n    async read(studentId) {')
store=sub(store,'        if (change.remove) {',"""        if (allocation && !change.remove && (change.state?.examId!==examId ||
            change.state.writingVersion!==allocation.writingVersion)) throw new Error('MOCK_SITTING_ATTEMPT');
        if (change.remove) {""")
# Teacher identity belongs to the product, not the sitting. Preserve prior bindings.
store=sub(store,'INSERT INTO mock_teacher_identity (email','INSERT INTO public.mock_teacher_identity (email')
store=sub(store,'CREATE TABLE IF NOT EXISTS mock_teacher_identity','CREATE TABLE IF NOT EXISTS public.mock_teacher_identity')
server="import {bindBundle} from './sitting.mjs';\n"+server
server=sub(server,'  const bundle = await loadBundle','  let bundle = await loadBundle')
server=sub(server,'  const store = await openStore({ databaseUrl: dbUrl, dataDir, examId });',"""  const sittingId=process.env.MOCK_SITTING_ID ?? examId;
  const store = await openStore({ databaseUrl: dbUrl, dataDir, examId:sittingId });
  try { bundle=bindBundle(bundle,store.allocation); }
  catch(error){await store.close();throw error}""")
server=sub(server,"writingInput(bundle, state, rubricVersion ?? 'fixture')","writingInput(bundle, state, rubricVersion ?? 'fixture', store.allocation)")
server=sub(server,'id: randomUUID(), version: bundle.version, writingVersion: bundle.writingVersion,',"""id: randomUUID(), version: bundle.version, writingVersion: bundle.writingVersion,
            ...(store.allocation ? {examId:sittingId} : {}),""")
worker=sub(worker,"examId: 'mock-test-k56'","examId: process.env.MOCK_SITTING_ID ?? 'mock-test-k56'")
server=sub(server,"import {bindBundle}", "import {bindBundle,teacherFigure}")
server=sub(server,"""      validateVersion(state, bundle);
      return send(res, 200, publicState(state, clock(), bundle, roster));
    }
    if (req.method !== 'POST'""","""      validateVersion(state, bundle);
      const report = publicState(state, clock(), bundle, roster);
      const original = teacherFigure(state, bundle, store.allocation);
      if (original) report.teacherFigure = original;
      return send(res, 200, report);
    }
    if (req.method !== 'POST'""")
if trial:
    length=(Path(__file__).resolve().parents[4]/'products/term-mini-k67/src/writing-length.js').read_bytes()
    if sha256(length).hexdigest()!='2ce72b8130b3264257154b80558096890421dcf40325f8005eee2ded5050bb25':
        raise ValueError('Wrong length review version')
    with (dest/'short-length.mjs').open('xb') as out:out.write(length)
    store="import {publication,publicWriting} from './short-review.mjs';\n"+store
    store=sub(store,"async finishWriting(job, { status, result, availableAt = 0 }) {","""async finishWriting(job, { status, result, availableAt = 0 }) {
      ({status,result}=publication(allocation,job.input,status,result));""")
    store=sub(store,"JSON.stringify({ status, grading: result })","JSON.stringify(publicWriting(status,result))")
    with (dest/'short-review.mjs').open('x') as out:
        out.write(Path(__file__).with_name('short-review.mjs').read_text())
for name,data in [('server.mjs',server),('worker.mjs',worker),('store.mjs',store),('sitting.mjs',Path(__file__).with_name('sitting.mjs').read_text())]:
    with (dest/name).open('x') as out:out.write(data)
