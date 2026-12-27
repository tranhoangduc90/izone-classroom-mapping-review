import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { createApp as createK67App } from '../src/app.js';
import { buildCombinedResult, buildListeningResult, gradeSection } from '../src/term-tests.js';

// Các ca nghiệp vụ này dùng ngữ cảnh còn hạn; ca nguồn lỗi và phân quyền thật ở context-database.test.js.
// Chỉ bổ sung dữ liệu guard vào mock; giữ nguyên truy vấn/assertion của nghiệp vụ cũ.
function createApp(dependencies) {
  const originalPool = dependencies.pool;
  const pool = Object.create(originalPool);
  pool.query = (sql, ...args) => sql.includes('FROM mapping.k67_context_state')
    ? Promise.resolve({ rows: [{ captured_at: new Date() }], rowCount: 1 })
    // Tra quota không được tiêu thụ chuỗi response nghiệp vụ của mock cũ.
    // Định danh/quota thật được kiểm HTTP + PostgreSQL trong audio-network-fairness.test.js.
    : /^SELECT id FROM assessment\.term_test_(?:exam_session|attempt)\b/.test(sql.trim())
      ? Promise.resolve({rows:[],rowCount:0})
    : originalPool.query(sql, ...args);
  return createK67App({ ...dependencies, pool });
}

function makeSection() {
  return {
    questions: Array.from({ length: 40 }, (_, index) => {
      const number = index + 1;
      if (number === 2 || number === 3) {
        return { number, type: 'Multiple choice (choose TWO)', accepted: [], pairGroup: 'PAIR_2_3' };
      }
      return {
        number,
        type: number <= 20 ? 'Completion' : 'Multiple choice',
        accepted: [number === 1 ? 'colour' : `answer-${number}`]
      };
    }),
    pairGroups: {
      PAIR_2_3: { numbers: [2, 3], expected: ['B', 'D'] }
    }
  };
}

function perfectAnswers() {
  const answers = Object.fromEntries(Array.from({ length: 40 }, (_, index) => {
    const number = index + 1;
    return [String(number), number === 1 ? 'color' : `answer-${number}`];
  }));
  answers['2'] = 'D';
  answers['3'] = 'B';
  return answers;
}

function makeMiniSection(numbers) {
  return {
    questions: numbers.map(number => ({
      number,
      type: number % 2 ? 'Matching' : 'Multiple choice',
      accepted: [`mini-${number}`]
    })),
    pairGroups: {}
  };
}

function miniAnswers(numbers) {
  return Object.fromEntries(numbers.map(number => [String(number), `mini-${number}`]));
}

function makeConfig(overrides = {}) {
  return {
    nodeEnv: 'test',
    port: 8788,
    databaseUrl: 'postgresql://unused-in-tests',
    dbPoolMax: 2,
    authMode: 'legacy',
    googleClientId: '',
    legacyReviewToken: 'a-valid-test-token',
    allowedOrigins: new Set(['https://tranhoangduc90.github.io']),
    trustProxyHops: 0,
    ...overrides
  };
}

function makePool(handler) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return handler(sql, params, calls.length);
    }
  };
}

function storedTestRow(overrides = {}) {
  return {
    test_slug: 'term-test-1',
    test_title: 'Term Test 1',
    definition_version: 1,
    listening_band_adjustment: 0,
    listening_definition: makeSection(),
    reading_definition: makeSection(),
    class_id: '2139',
    class_name: 'IC2139',
    student_id: '9001',
    student_name: 'Học viên thử nghiệm',
    ...overrides
  };
}

test('chấm đủ 40/40, chấp nhận spelling variant và cặp đáp án đảo thứ tự', () => {
  const grade = gradeSection(makeSection(), perfectAnswers(), 0);
  assert.equal(grade.correct, 40);
  assert.equal(grade.answered, 40);
  assert.equal(grade.band, 9);
  assert.equal(grade.details[0].result, 'correct');
  assert.equal(grade.details[1].correctAnswer, 'B + D (không xét thứ tự)');
});

test('phân biệt sai và bỏ trống, đồng thời tạo performance', () => {
  const answers = perfectAnswers();
  answers['1'] = 'clour';
  answers['40'] = '';
  const listening = gradeSection(makeSection(), answers, 0);
  const reading = gradeSection(makeSection(), perfectAnswers(), 0);
  const combined = buildCombinedResult(storedTestRow(), listening, reading);
  assert.equal(listening.correct, 38);
  assert.equal(listening.details[0].result, 'incorrect');
  assert.equal(listening.details[39].result, 'blank');
  assert.equal(combined.summary.totalCorrect, 78);
  assert.equal(combined.summary.averageBand, 8.75);
  assert.ok(combined.performance.best.length >= 1);
  assert.ok(combined.performance.needsImprovement.length >= 1);
});

test('kết quả Listening độc lập có đủ phân tích và chưa tính điểm trung bình hai kỹ năng', () => {
  const listening = gradeSection(makeSection(), perfectAnswers(), 0);
  const result = buildListeningResult(storedTestRow(), listening);
  assert.equal(result.listening.band, 9);
  assert.equal(result.reading, null);
  assert.equal(result.summary.totalCorrect, 40);
  assert.equal(result.summary.totalQuestions, 40);
  assert.equal(result.summary.averageBand, null);
  assert.ok(result.typeStats.length >= 2);
  assert.ok(result.performance.best.length >= 1);
});

test('roster công khai không cần Google token và không trả ID ERP/email', async () => {
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      test_slug: 'term-test-1',
      test_title: 'Term Test 1',
      definition_version: 1,
      class_count: 1,
      class_id: '2139',
      class_name: 'IC2139',
      students: [{ ref: '00000000-0000-4000-8000-000000000001', name: 'Học viên A' }]
    }]
  }));
  const app = createApp({ config: makeConfig(), pool });
  const response = await request(app)
    .get('/api/term-tests/roster?class=ic2139&test=term-test-1')
    .set('Origin', 'https://tranhoangduc90.github.io');
  assert.equal(response.status, 200);
  assert.equal(response.body.class.name, 'IC2139');
  assert.deepEqual(response.body.students[0], {
    ref: '00000000-0000-4000-8000-000000000001',
    name: 'Học viên A'
  });
  assert.equal(JSON.stringify(response.body).includes('erpStudentId'), false);
  const dottedClass = await request(app)
    .get('/api/term-tests/roster?class=cs.070626&test=term-test-1')
    .set('Origin', 'https://tranhoangduc90.github.io');
  assert.equal(dottedClass.status, 200);
  assert.equal(pool.calls.at(-1).params[0], 'CS.070626');
});

test('Mini Test tạo hoặc lấy lại đúng hồ sơ học viên tạm mà không trả mã tạm', async () => {
  const studentRef = '00000000-0000-4000-8000-000000000021';
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      test_slug: 'mini-test-lesson-5',
      class_count: 1,
      class_id: '2238',
      class_name: 'IC2238',
      student_ref: studentRef,
      student_name: 'Học viên thử nghiệm',
      active: true,
      name_matches: true
    }]
  }));
  const app = createApp({ config: makeConfig(), pool });
  const response = await request(app)
    .post('/api/term-tests/mini-test-lesson-5/temporary-students')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ classCode: 'ic2238', studentName: '  Học viên   thử nghiệm ', temporaryCode: ' t01 ' });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body.student, {
    ref: studentRef,
    name: 'Học viên thử nghiệm',
    temporary: true
  });
  assert.equal(JSON.stringify(response.body).includes('T01'), false);
  assert.deepEqual(pool.calls[0].params, [
    'IC2238',
    'mini-test-lesson-5',
    'T01',
    'Học viên thử nghiệm',
    'học viên thử nghiệm'
  ]);
});

test('Mini Test chặn mã tạm đã gắn với tên khác mà không lộ tên cũ', async () => {
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      test_slug: 'mini-test-lesson-5',
      class_count: 1,
      class_id: '2238',
      class_name: 'IC2238',
      student_ref: '00000000-0000-4000-8000-000000000021',
      student_name: 'Tên đã đăng ký',
      active: true,
      name_matches: false
    }]
  }));
  const app = createApp({ config: makeConfig(), pool });
  const response = await request(app)
    .post('/api/term-tests/mini-test-lesson-5/temporary-students')
    .send({ classCode: 'IC2238', studentName: 'Tên mới', temporaryCode: 'T01' });

  assert.equal(response.status, 409);
  assert.equal(response.body.error, 'TEMPORARY_CODE_CONFLICT');
  assert.equal(JSON.stringify(response.body).includes('Tên đã đăng ký'), false);
});

test('đăng ký học viên tạm chỉ nhận Mini Test và dữ liệu tên/mã hợp lệ', async () => {
  const pool = makePool(async () => {
    throw new Error('Không được gọi database');
  });
  const app = createApp({ config: makeConfig(), pool });
  const invalidRequests = [
    ['/api/term-tests/term-test-1/temporary-students', { classCode: 'IC2238', studentName: 'Học viên A', temporaryCode: 'T01' }],
    ['/api/term-tests/mini-test-lesson-5/temporary-students', { classCode: 'IC2238', studentName: '<script>', temporaryCode: 'T01' }],
    ['/api/term-tests/mini-test-lesson-5/temporary-students', { classCode: 'IC2238', studentName: 'Học viên A', temporaryCode: 'mã có dấu cách' }]
  ];

  for (const [path, body] of invalidRequests) {
    const response = await request(app).post(path).send(body);
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'INVALID_TEMPORARY_STUDENT');
  }
  assert.equal(pool.calls.length, 0);
});

test('reset lớp demo gọi đúng hàm database cho mọi bài CBT và trả số bản ghi đã xóa', async () => {
  const studentRef = '00000000-0000-4000-8000-000000000010';
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{ deleted_attempts: 2, deleted_sessions: 3 }]
  }));
  const app = createApp({ config: makeConfig(), pool });
  const slugs = ['term-test-1', 'term-test-2', 'mini-test-lesson-5'];
  for (const testSlug of slugs) {
    const response = await request(app)
      .post('/api/term-tests/demo/reset')
      .set('Origin', 'https://tranhoangduc90.github.io')
      .send({
        classCode: 'CODEXDEMO806',
        testSlug,
        studentRef,
        confirmation: 'RESET_DEMO_STUDENT'
      });

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.reset, { attempts: 2, sessions: 3 });
  }

  assert.deepEqual(
    pool.calls.map((call) => call.params),
    slugs.map((testSlug) => ['CODEXDEMO806', testSlug, studentRef])
  );
  assert.equal(pool.calls.every((call) => /reset_demo_term_test_student/.test(call.sql)), true);
});

test('reset từ chối lớp thật trước khi chạm database', async () => {
  const pool = makePool(async () => {
    throw new Error('Không được gọi database');
  });
  const app = createApp({ config: makeConfig(), pool });
  const response = await request(app)
    .post('/api/term-tests/demo/reset')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2172',
      testSlug: 'term-test-2',
      studentRef: '00000000-0000-4000-8000-000000000010',
      confirmation: 'RESET_DEMO_STUDENT'
    });

  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'INVALID_DEMO_RESET');
  assert.equal(pool.calls.length, 0);
});

test('chấm đúng phần Mini Test có số câu và số thứ tự không bắt đầu từ 1', () => {
  const listeningNumbers = Array.from({ length: 20 }, (_, index) => index + 11);
  const readingNumbers = Array.from({ length: 13 }, (_, index) => index + 14);
  const listening = gradeSection(makeMiniSection(listeningNumbers), miniAnswers(listeningNumbers), 0);
  const reading = gradeSection(makeMiniSection(readingNumbers), miniAnswers(readingNumbers), 0);
  const combined = buildCombinedResult(storedTestRow({
    test_slug: 'mini-test-lesson-5',
    test_title: 'Mini Test Buổi 5',
    listening_definition: makeMiniSection(listeningNumbers),
    reading_definition: makeMiniSection(readingNumbers)
  }), listening, reading);
  assert.equal(listening.total, 20);
  assert.equal(reading.total, 13);
  assert.equal(listening.converted, 40);
  assert.equal(reading.converted, 40);
  assert.equal(combined.summary.totalQuestions, 33);
  assert.equal(combined.summary.averageBand, 9);
});

test('dashboard giảng viên bắt buộc xác thực và truyền đúng phạm vi quyền lớp', async () => {
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      test_slug: 'term-test-2',
      test_title: 'Term Test 2',
      definition_version: 1,
      class_count: 1,
      authorized_class_count: 1,
      class_id: '2139',
      class_name: 'IC2139',
      access_mode: 'admin_override',
      is_assigned_teacher: false,
      students: [{
        ref: '00000000-0000-4000-8000-000000000001',
        name: 'Học viên A',
        status: 'completed',
        completedAt: '2026-08-07T00:00:00.000Z',
        result: { listening: { band: 6.5 }, reading: { band: 6.5 }, summary: { averageBand: 6.5 } }
      }]
    }]
  }));
  const app = createApp({ config: makeConfig(), pool });

  const unauthorized = await request(app)
    .get('/api/term-tests/teacher/results?class=IC2139&test=term-test-2');
  assert.equal(unauthorized.status, 401);
  assert.equal(pool.calls.length, 0);

  const invalidClass = await request(app)
    .get('/api/term-tests/teacher/results?class=IC2139%3Cscript%3E&test=term-test-2')
    .set('x-review-token', 'a-valid-test-token');
  assert.equal(invalidClass.status, 400);
  assert.equal(pool.calls.length, 0);

  const response = await request(app)
    .get('/api/term-tests/teacher/results?class=ic2139&test=term-test-2')
    .set('x-review-token', 'a-valid-test-token');
  assert.equal(response.status, 200);
  assert.equal(response.body.students[0].result.summary.averageBand, 6.5);
  assert.deepEqual(response.body.class, {
    id: '2139',
    name: 'IC2139',
    accessMode: 'admin_override',
    isAssignedTeacher: false
  });
  assert.deepEqual(pool.calls[0].params, ['IC2139', 'term-test-2', 'legacy@mapping.local', { source: 'legacy' }]);
  assert.equal(JSON.stringify(response.body).includes('attemptToken'), false);
});

test('giảng viên chỉ tải bài chấm Writing chi tiết sau khi qua phân quyền lớp', async () => {
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      class_count: 1,
      authorized_class_count: 1,
      student_name: 'Học viên A',
      writing_detail: {
        taskNumber: 1,
        taskScore: 6.5,
        wordCount: 178,
        essay: 'Bài viết Task 1 của học viên.',
        prompt: 'The chart below shows...',
        promptImage: 'data:image/png;base64,iVBORw0KGgo=',
        criteria: [{ code: 'TA', bandScore: 6.5, feedback: 'Nhận xét', components: [] }],
        report: ''
      }
    }]
  }));
  const app = createApp({ config: makeConfig(), pool });
  const path = '/api/term-tests/teacher/writing-detail?class=IC2172&test=term-test-2&student=00000000-0000-4000-8000-000000000001&task=1';

  const unauthorized = await request(app).get(path);
  assert.equal(unauthorized.status, 401);
  assert.equal(pool.calls.length, 0);

  const response = await request(app)
    .get(path)
    .set('x-review-token', 'a-valid-test-token');
  assert.equal(response.status, 200);
  assert.equal(response.body.studentName, 'Học viên A');
  assert.equal(response.body.writing.taskScore, 6.5);
  assert.equal(response.body.writing.essay, 'Bài viết Task 1 của học viên.');
  assert.equal(response.body.writing.criteria[0].code, 'TA');
  assert.deepEqual(pool.calls[0].params, [
    'IC2172',
    'term-test-2',
    'legacy@mapping.local',
    { source: 'legacy' },
    '00000000-0000-4000-8000-000000000001',
    1
  ]);
  assert.match(pool.calls[0].sql, /'essay', coalesce/);
  assert.match(pool.calls[0].sql, /attempt\.writing_task_1/);
  assert.match(pool.calls[0].sql, /attempt\.writing_task_2/);
  assert.equal(JSON.stringify(response.body).includes('attemptToken'), false);
});

test('học viên chỉ tải toàn bộ bài làm sau khi đã nộp đủ và API không trả đáp án chuẩn', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      attempt_token: attemptToken,
      test_slug: 'term-test-2',
      student_name: 'Học viên A',
      listening_answers: { 1: 'hotel' },
      reading_answers: { 1: 'oval' },
      writing_task_1: 'Bài Task 1',
      writing_task_2: 'Bài Task 2',
      completed_at: '2026-08-21T01:00:00.000Z',
      writing_submitted_at: '2026-08-21T02:00:00.000Z'
    }]
  }));
  const termTestAssetService = {
    getContent: async () => ({
      title: 'Term Test 2',
      listening: { sections: [{ label: 'Part 1', range: 'Questions 1–10', html: '<p data-answer-slot="1"></p>' }] },
      reading: { sections: [{ label: 'Passage 1', range: 'Questions 1–13', title: 'Nutmeg', passageHtml: '<p>Passage</p>', questionsHtml: '<p data-answer-slot="1"></p>' }] },
      writing: { tasks: [{ id: 'task1', label: 'Task 1', prompt: 'Prompt', followUp: '', image: null }] },
      answerKey: { listening: { 1: 'secret' } }
    })
  };
  const app = createApp({ config: makeConfig(), pool, termTestAssetService });
  const response = await request(app)
    .post('/api/term-tests/result/review')
    .send({ attemptToken });
  assert.equal(response.status, 200);
  assert.equal(response.body.review.studentName, 'Học viên A');
  assert.equal(response.body.review.answers.writing.task2, 'Bài Task 2');
  assert.equal(response.body.review.content.reading.sections[0].title, 'Nutmeg');
  assert.equal(JSON.stringify(response.body).includes('secret'), false);
  assert.equal(JSON.stringify(response.body).includes('correctAnswer'), false);
  assert.deepEqual(pool.calls[0].params, [attemptToken]);
});

test('giảng viên chỉ tải toàn bộ bài làm sau khi qua phân quyền lớp', async () => {
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      test_slug: 'term-test-2',
      class_count: 1,
      authorized_class_count: 1,
      student_name: 'Học viên A',
      listening_answers: { 1: 'hotel' },
      reading_answers: { 1: 'oval' },
      writing_task_1: 'Bài Task 1',
      writing_task_2: 'Bài Task 2',
      completed_at: '2026-08-21T01:00:00.000Z',
      writing_submitted_at: '2026-08-21T02:00:00.000Z'
    }]
  }));
  const termTestAssetService = {
    getContent: async () => ({
      title: 'Term Test 2',
      listening: { sections: [] },
      reading: { sections: [] },
      writing: { tasks: [] }
    })
  };
  const app = createApp({ config: makeConfig(), pool, termTestAssetService });
  const path = '/api/term-tests/teacher/attempt-review?class=IC2172&test=term-test-2&student=00000000-0000-4000-8000-000000000001';

  const unauthorized = await request(app).get(path);
  assert.equal(unauthorized.status, 401);
  assert.equal(pool.calls.length, 0);

  const response = await request(app)
    .get(path)
    .set('x-review-token', 'a-valid-test-token');
  assert.equal(response.status, 200);
  assert.equal(response.body.review.answers.listening['1'], 'hotel');
  assert.deepEqual(pool.calls[0].params, [
    'IC2172',
    'term-test-2',
    'legacy@mapping.local',
    { source: 'legacy' },
    '00000000-0000-4000-8000-000000000001'
  ]);
});

test('nộp Listening trả ngay điểm, phân tích và chỉ đồng bộ Band Listening', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const syncPayloads = [];
  const pool = makePool(async (_sql, params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow()] };
    return {
      rowCount: 1,
      rows: [{
        attempt_token: attemptToken,
        test_slug: 'term-test-1',
        class_id: '2139',
        student_id: '9001',
        student_name: 'Học viên thử nghiệm',
        listening_result: JSON.parse(params[8]),
        completed_at: null,
        combined_result: null
      }]
    };
  });
  const app = createApp({
    config: makeConfig(),
    pool,
    syncErpGrades: async payload => {
      syncPayloads.push(payload);
      return { status: 'synced' };
    }
  });
  const response = await request(app)
    .post('/api/term-tests/term-test-1/listening')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001',
      clientSubmissionId: '00000000-0000-4000-8000-000000000002',
      answers: perfectAnswers()
    });
  assert.equal(response.status, 201);
  assert.equal(response.body.attemptToken, attemptToken);
  assert.equal(response.body.next, 'reading');
  assert.equal(response.body.completed, false);
  assert.equal(response.body.resultAvailable, true);
  assert.equal(response.body.portalSyncStatus, 'synced');
  assert.equal(response.body.result.listening.band, 9);
  assert.equal(response.body.result.reading, null);
  assert.equal(response.body.result.typeStats.length >= 2, true);
  assert.deepEqual(syncPayloads[0].grades, { listening: 9 });
  assert.equal(pool.calls.length, 2);
});

test('worker nhận URL ảnh Task 1 có chữ ký và URL giả không đọc được ảnh', async () => {
  const jobId = '00000000-0000-4000-8000-000000000288';
  const imageDataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  let imageReads = 0;
  const gradingService = {
    claimJobs: async () => [{
      jobId,
      jobType: 'dispatch',
      taskNumber: 1,
      imageUrl: imageDataUrl
    }],
    getJobImage: async receivedJobId => {
      imageReads += 1;
      return receivedJobId === jobId ? imageDataUrl : null;
    }
  };
  const app = createApp({
    config: makeConfig({
      writingTestSyncSecret: 'w'.repeat(32),
      termTestPublicApiBaseUrl: 'https://example.test'
    }),
    pool: makePool(async () => ({ rowCount: 1, rows: [{ '?column?': 1 }] })),
    termTestWritingGradingService: gradingService
  });
  const claimed = await request(app)
    .post('/api/term-tests/writing-grading/jobs/claim')
    .set('x-writing-test-sync', 'w'.repeat(32))
    .send({ workerId: 'test-image-worker', limit: 1 });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.jobs[0].imageUrl.startsWith('https://example.test/api/term-tests/writing-grading/assets/'), true);

  const signedUrl = new URL(claimed.body.jobs[0].imageUrl);
  const fetched = await request(app).get(`${signedUrl.pathname}${signedUrl.search}`);
  assert.equal(fetched.status, 200);
  assert.match(fetched.headers['content-type'], /^image\/png/);
  assert.equal(imageReads, 1);

  signedUrl.searchParams.set('token', '0'.repeat(64));
  const rejected = await request(app).get(`${signedUrl.pathname}${signedUrl.search}`);
  assert.equal(rejected.status, 403);
  assert.equal(imageReads, 1);
});

test('gửi lại cùng mã chỉ dùng kết quả Listening đã lưu, không dùng gói đáp án mới', async () => {
  const storedListening = gradeSection(makeSection(), perfectAnswers(), 0);
  const syncPayloads = [];
  const pool = makePool(async (_sql, _params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow()] };
    return {
      rowCount: 1,
      rows: [{
        attempt_token: '00000000-0000-4000-8000-000000000099',
        test_slug: 'term-test-1',
        class_id: '2139',
        student_id: '9001',
        student_name: 'Học viên thử nghiệm',
        listening_result: storedListening,
        completed_at: null,
        combined_result: null
      }]
    };
  });
  const app = createApp({
    config: makeConfig(),
    pool,
    syncErpGrades: async payload => {
      syncPayloads.push(payload);
      return { status: 'synced' };
    }
  });
  const response = await request(app)
    .post('/api/term-tests/term-test-1/listening')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001',
      clientSubmissionId: '00000000-0000-4000-8000-000000000002',
      answers: {}
    });
  assert.equal(response.status, 201);
  assert.equal(response.body.result.listening.band, 9);
  assert.deepEqual(syncPayloads[0].grades, { listening: 9 });
});

test('lỗi Portal không làm mất kết quả Listening và lần mở kết quả sẽ thử đồng bộ lại', async () => {
  const listening = gradeSection(makeSection(), perfectAnswers(), 0);
  let syncCalls = 0;
  const pool = makePool(async (_sql, params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow()] };
    if (callNumber === 2) {
      return { rowCount: 1, rows: [{
        attempt_token: '00000000-0000-4000-8000-000000000099',
        test_slug: 'term-test-1',
        class_id: '2139',
        student_id: '9001',
        student_name: 'Học viên thử nghiệm',
        listening_result: JSON.parse(params[8]),
        completed_at: null,
        combined_result: null
      }] };
    }
    return { rowCount: 1, rows: [{
      attempt_token: '00000000-0000-4000-8000-000000000099',
      test_slug: 'term-test-1',
      test_title: 'Term Test 1',
      definition_version: 1,
      class_id: '2139',
      student_id: '9001',
      class_name: 'IC2139',
      student_name: 'Học viên thử nghiệm',
      listening_result: listening,
      completed_at: null,
      combined_result: null
    }] };
  });
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const app = createApp({
      config: makeConfig(),
      pool,
      syncErpGrades: async () => {
        syncCalls += 1;
        if (syncCalls === 1) throw new Error('temporary');
        return { status: 'synced' };
      }
    });
    const listeningResponse = await request(app)
      .post('/api/term-tests/term-test-1/listening')
      .set('Origin', 'https://tranhoangduc90.github.io')
      .send({
        classCode: 'IC2139',
        studentRef: '00000000-0000-4000-8000-000000000001',
        clientSubmissionId: '00000000-0000-4000-8000-000000000002',
        answers: perfectAnswers()
      });
    assert.equal(listeningResponse.status, 201);
    assert.equal(listeningResponse.body.portalSyncStatus, 'pending');
    assert.equal(listeningResponse.body.result.listening.band, 9);

    const resultResponse = await request(app)
      .post('/api/term-tests/result')
      .set('Origin', 'https://tranhoangduc90.github.io')
      .send({ attemptToken: '00000000-0000-4000-8000-000000000099' });
    assert.equal(resultResponse.status, 200);
    assert.equal(resultResponse.body.completed, false);
    assert.equal(resultResponse.body.portalSyncStatus, 'synced');
    assert.equal(resultResponse.body.result.reading, null);
    assert.equal(syncCalls, 2);
  } finally {
    console.error = originalConsoleError;
  }
});

test('nộp Reading chấm cả hai phần và result chỉ mở bằng attempt token', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const listening = gradeSection(makeSection(), perfectAnswers(), 0);
  let combinedResult;
  const syncPayloads = [];
  const pool = makePool(async (_sql, params, callNumber) => {
    if (callNumber === 1) {
      return {
        rowCount: 1,
        rows: [storedTestRow({
          attempt_token: attemptToken,
          slug: 'term-test-1',
          title: 'Term Test 1',
          version: 1,
          listening_result: listening,
          completed_at: null,
          combined_result: null
        })]
      };
    }
    if (callNumber === 2) {
      combinedResult = JSON.parse(params[3]);
      return { rowCount: 1, rows: [{ attempt_token: attemptToken, combined_result: combinedResult }] };
    }
    return {
      rowCount: 1,
      rows: [{
        attempt_token: attemptToken,
        test_slug: 'term-test-1',
        class_id: '2139',
        student_id: '9001',
        class_name: 'IC2139',
        student_name: 'Học viên thử nghiệm',
        completed_at: new Date().toISOString(),
        combined_result: combinedResult
      }]
    };
  });
  const app = createApp({
    config: makeConfig(),
    pool,
    syncErpGrades: async payload => {
      syncPayloads.push(payload);
      return { status: 'synced' };
    }
  });
  const readingResponse = await request(app)
    .post('/api/term-tests/term-test-1/reading')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ attemptToken, answers: perfectAnswers() });
  assert.equal(readingResponse.status, 200);
  assert.equal(readingResponse.body.next, 'result');

  const resultResponse = await request(app)
    .post('/api/term-tests/result')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ attemptToken });
  assert.equal(resultResponse.status, 200);
  assert.equal(resultResponse.body.result.summary.totalCorrect, 80);
  assert.equal(resultResponse.body.studentName, 'Học viên thử nghiệm');
  assert.equal(syncPayloads.length, 2);
  assert.deepEqual(syncPayloads[0].grades, { listening: 9, reading: 9 });
  assert.equal(syncPayloads[0].studentId, '9001');
});

test('Reading hết giờ chỉ nhận snapshot cuối còn trong cửa sổ dự phòng và không để payload cũ ghi đè', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const listening = gradeSection(makeSection(), perfectAnswers(), 0);
  const serverDraft = { ...perfectAnswers(), 1: 'server-draft' };

  async function submitWithRevision({ submittedRevision, serverRevision, graceActive }) {
    let storedAnswers = null;
    const pool = makePool(async (_sql, params, callNumber) => {
      if (callNumber === 1) {
        return {
          rowCount: 1,
          rows: [storedTestRow({
            attempt_token: attemptToken,
            slug: 'term-test-1',
            title: 'Term Test 1',
            version: 1,
            listening_result: listening,
            reading_timed_out: true,
            reading_submission_grace_active: graceActive,
            reading_draft: serverDraft,
            reading_draft_revision: serverRevision,
            completed_at: null,
            combined_result: null
          })]
        };
      }
      storedAnswers = JSON.parse(params[1]);
      return {
        rowCount: 1,
        rows: [{ attempt_token: attemptToken, combined_result: JSON.parse(params[3]) }]
      };
    });
    const app = createApp({ config: makeConfig(), pool, logger: { info() {} } });
    const response = await request(app)
      .post('/api/term-tests/term-test-1/reading')
      .set('Origin', 'https://tranhoangduc90.github.io')
      .send({
        attemptToken,
        ...(submittedRevision === undefined ? {} : { draftRevision: submittedRevision }),
        answers: perfectAnswers()
      });
    assert.equal(response.status, 200);
    return storedAnswers;
  }

  const acceptedFinal = await submitWithRevision({ submittedRevision: 6, serverRevision: 5, graceActive: true });
  assert.equal(acceptedFinal['1'], 'color');
  const rejectedStale = await submitWithRevision({ submittedRevision: 4, serverRevision: 5, graceActive: true });
  assert.equal(rejectedStale['1'], 'server-draft');
  const rejectedAfterGrace = await submitWithRevision({ submittedRevision: 6, serverRevision: 5, graceActive: false });
  assert.equal(rejectedAfterGrace['1'], 'server-draft');
  const rejectedLegacyStale = await submitWithRevision({ submittedRevision: undefined, serverRevision: 5, graceActive: true });
  assert.equal(rejectedLegacyStale['1'], 'server-draft');
});

test('log trình duyệt chỉ giữ metadata kỹ thuật, không giữ token, tên hay đáp án', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const logs = [];
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{ attempt_token: attemptToken, test_slug: 'term-test-1' }]
  }));
  const app = createApp({
    config: makeConfig(),
    pool,
    logger: { info(message) { logs.push(message); } }
  });
  const response = await request(app)
    .post('/api/term-tests/term-test-1/client-event')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      attemptToken,
      event: 'submit_failed',
      section: 'reading',
      build: 'test-build',
      revision: 7,
      answeredCount: 40,
      answers: { 1: 'đáp án riêng tư' },
      studentName: 'Tên học viên riêng tư'
    });
  assert.equal(response.status, 202);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].includes(attemptToken), false);
  assert.equal(logs[0].includes('đáp án riêng tư'), false);
  assert.equal(logs[0].includes('Tên học viên riêng tư'), false);
  assert.match(logs[0], /"answeredCount":40/);
});

test('Writing được lưu theo attempt token và trả lại nguyên văn khi mở kết quả', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const submittedAt = '2026-08-19T04:00:00.000Z';
  const task1 = 'Nguyên văn bài Task 1 của học viên.';
  const task2 = 'Nguyên văn bài Task 2 của học viên.';
  const combinedResult = buildCombinedResult(
    storedTestRow(),
    gradeSection(makeSection(), perfectAnswers(), 0),
    gradeSection(makeSection(), perfectAnswers(), 0)
  );
  const pool = makePool(async (_sql, params, callNumber) => {
    if (callNumber === 1) {
      return { rowCount: 1, rows: [{ test_slug: 'term-test-2' }] };
    }
    if (callNumber === 2) {
      return {
        rowCount: 1,
        rows: [{
          attempt_token: attemptToken,
          writing_task_1: params[1],
          writing_task_2: params[2],
          writing_draft_revision: 1,
          writing_accepted: true,
          writing_reason: 'saved',
          writing_started_at: submittedAt,
          writing_updated_at: submittedAt,
          writing_submitted_at: params[3] === 'submit' ? submittedAt : null
        }]
      };
    }
    return {
      rowCount: 1,
      rows: [{
        attempt_token: attemptToken,
        test_slug: 'term-test-2',
        class_id: '2139',
        student_id: '9001',
        class_name: 'IC2139',
        student_name: 'Học viên thử nghiệm',
        completed_at: submittedAt,
        writing_task_1: task1,
        writing_task_2: task2,
        writing_draft_revision: 1,
        writing_started_at: submittedAt,
        writing_updated_at: submittedAt,
        writing_submitted_at: submittedAt,
        combined_result: combinedResult
      }]
    };
  });
  const app = createApp({ config: makeConfig(), pool });

  const saved = await request(app)
    .post('/api/term-tests/writing')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ attemptToken, action: 'submit', task1, task2, baseRevision: 0 });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.writing, {
    task1,
    task2,
    revision: 1,
    started: true,
    submitted: true,
    deadlineAt: null,
    serverNow: null,
    timedOut: false,
    updatedAt: submittedAt,
    submittedAt,
    grading: null,
    accepted: true,
    reason: 'saved'
  });
  assert.deepEqual(pool.calls[0].params, [attemptToken]);
  assert.deepEqual(pool.calls[1].params, [attemptToken, task1, task2, 'submit', 60, 0]);

  const result = await request(app)
    .post('/api/term-tests/result')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ attemptToken });
  assert.equal(result.status, 200);
  assert.equal(result.body.writing.task1, task1);
  assert.equal(result.body.writing.task2, task2);
  assert.equal(result.body.writing.revision, 1);
  assert.equal(result.body.writing.submitted, true);
});

test('không lưu Writing nếu attempt token chưa có Reading hoàn chỉnh', async () => {
  const pool = makePool(async () => ({ rowCount: 0, rows: [] }));
  const app = createApp({ config: makeConfig(), pool });
  const response = await request(app)
    .post('/api/term-tests/writing')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      attemptToken: '00000000-0000-4000-8000-000000000099',
      action: 'draft',
      task1: 'Task 1',
      task2: 'Task 2',
      baseRevision: 0
    });
  assert.equal(response.status, 404);
  assert.equal(response.body.error, 'WRITING_ATTEMPT_NOT_FOUND');
});

test('phòng chờ chỉ nhận đề và khóa audio sau khi máy chủ ghi nhận bắt đầu Listening', async () => {
  const examSessionToken = '00000000-0000-4000-8000-000000000088';
  const startedAt = '2026-08-19T04:00:00.000Z';
  const deadlineAt = '2026-08-19T04:32:44.000Z';
  const pool = makePool(async (_sql, _params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow()] };
    if (callNumber === 2) return { rowCount: 0, rows: [] };
    if (callNumber === 3) return { rowCount: 0, rows: [] };
    if (callNumber === 4) {
      return {
        rowCount: 1,
        rows: [{
          exam_session_token: examSessionToken,
          listening_started_at: startedAt,
          listening_deadline_at: deadlineAt,
          listening_draft: { 1: 'bản Listening đã lưu' },
          listening_draft_revision: 4,
          server_now: startedAt
        }]
      };
    }
    return {
      rowCount: 1,
      rows: [{
        exam_session_token: examSessionToken,
        student_name: 'Học viên thử nghiệm',
        listening_started_at: startedAt,
        listening_deadline_at: deadlineAt,
        server_now: startedAt,
        listening_submitted_at: null,
        attempt_token: null
      }]
    };
  });
  const termTestAssetService = {
    getTiming: () => ({ listeningDurationSeconds: 1844, listeningReviewSeconds: 120, listeningTotalSeconds: 1964 }),
    getContent: async () => ({ baseTestSlug: 'term-test-2', protected: true }),
    getSessionAudioKey: () => Buffer.alloc(32, 7)
  };
  const app = createApp({ config: makeConfig(), pool, termTestAssetService });
  const prepared = await request(app)
    .post('/api/term-tests/term-test-2/session/prepare')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001'
    });
  assert.equal(prepared.status, 201);
  assert.equal(prepared.body.examSessionToken, examSessionToken);
  assert.equal(prepared.body.content, undefined);
  assert.equal(prepared.body.audioKey, undefined);
  assert.equal(prepared.body.listeningDraft['1'], 'bản Listening đã lưu');
  assert.equal(prepared.body.listeningDraftRevision, 4);
  assert.match(prepared.body.encryptedAudioUrl, /\/audio$/);
  assert.deepEqual(pool.calls[2].params, ['term-test-2', 1, '2139', '9001']);
  assert.equal(pool.calls[3].params[6], 0);

  const started = await request(app)
    .post('/api/term-tests/term-test-2/session/start')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ examSessionToken });
  assert.equal(started.status, 200);
  assert.equal(started.body.content.protected, true);
  assert.equal(typeof started.body.audioKey, 'string');
  assert.equal(started.body.listeningDeadlineAt, deadlineAt);
  assert.equal(pool.calls[4].params[2], 1964);
});

test('mã gửi bài của phiên Listening khác trả xung đột có kiểm soát', async () => {
  const examSessionToken = '00000000-0000-4000-8000-000000000088';
  const pool = makePool(async (_sql, _params, callNumber) => {
    if (callNumber === 1) {
      return {
        rowCount: 1,
        rows: [{
          listening_deadline_at: '2026-08-19T04:32:44.000Z',
          listening_draft_updated_at: '2026-08-19T04:01:00.000Z',
          server_now: '2026-08-19T04:01:00.000Z'
        }]
      };
    }
    if (callNumber === 2) {
      return {
        rowCount: 1,
        rows: [{
          ...storedTestRow({ test_slug: 'term-test-2' }),
          slug: 'term-test-2',
          version: 1,
          exam_session_token: examSessionToken,
          listening_timed_out: false,
          listening_draft: {}
        }]
      };
    }
    return { rowCount: 0, rows: [] };
  });
  const app = createApp({ config: makeConfig(), pool });
  const response = await request(app)
    .post('/api/term-tests/term-test-2/listening')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001',
      clientSubmissionId: '00000000-0000-4000-8000-000000000002',
      examSessionToken,
      answers: perfectAnswers()
    });
  assert.equal(response.status, 409);
  assert.equal(response.body.error, 'SUBMISSION_ID_CONFLICT');
  assert.equal(pool.calls.length, 3);
});

test('lượt cũ đã nộp Listening mở lại nội dung mà không khởi động phiên Listening mới', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const pool = makePool(async (_sql, _params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow()] };
    return {
      rowCount: 1,
      rows: [{
        attempt_token: attemptToken,
        exam_session_token: null,
        student_name: 'Học viên thử nghiệm',
        listening_submitted_at: '2026-08-19T04:00:00.000Z',
        reading_started_at: '2026-08-19T04:01:00.000Z',
        reading_deadline_at: '2026-08-19T05:01:00.000Z',
        completed_at: null,
        writing_started_at: null,
        writing_deadline_at: null,
        writing_submitted_at: null,
        listening_started_at: null,
        listening_deadline_at: null,
        server_now: '2026-08-19T04:05:00.000Z'
      }]
    };
  });
  const termTestAssetService = {
    getTiming: () => ({ listeningDurationSeconds: 1844, listeningReviewSeconds: 120, listeningTotalSeconds: 1964 }),
    getContent: async () => ({ baseTestSlug: 'term-test-2', protected: true })
  };
  const app = createApp({ config: makeConfig(), pool, termTestAssetService });
  const response = await request(app)
    .post('/api/term-tests/term-test-2/session/resume-attempt')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001',
      attemptToken
    });
  assert.equal(response.status, 200);
  assert.equal(response.body.attemptToken, attemptToken);
  assert.equal(response.body.listeningSubmitted, true);
  assert.equal(response.body.readingDeadlineAt, '2026-08-19T05:01:00.000Z');
  assert.equal(response.body.content.protected, true);
  assert.equal(response.body.audioKey, undefined);
  assert.equal(pool.calls.length, 2);
});

test('chọn lại tên trên máy khác tự nối lượt đã nộp Listening gần nhất', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const pool = makePool(async (_sql, _params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow({ test_slug: 'term-test-2' })] };
    if (callNumber === 2) {
      return {
        rowCount: 1,
        rows: [{
          attempt_token: attemptToken,
          exam_session_token: '00000000-0000-4000-8000-000000000088',
          student_name: 'Học viên thử nghiệm',
          listening_submitted_at: '2026-08-19T04:00:00.000Z',
          reading_started_at: '2026-08-19T04:01:00.000Z',
          reading_deadline_at: '2026-08-19T05:01:00.000Z',
          completed_at: '2026-08-19T05:00:00.000Z',
          writing_started_at: '2026-08-19T05:02:00.000Z',
          writing_deadline_at: '2026-08-19T06:02:00.000Z',
          writing_submitted_at: '2026-08-19T06:00:00.000Z',
          listening_started_at: '2026-08-19T03:27:16.000Z',
          listening_deadline_at: '2026-08-19T04:00:00.000Z',
          server_now: '2026-08-19T06:05:00.000Z'
        }]
      };
    }
    throw new Error('Không được tạo phiên Listening mới khi đã có lượt thi.');
  });
  const termTestAssetService = {
    getTiming: () => ({ listeningDurationSeconds: 1844, listeningReviewSeconds: 120, listeningTotalSeconds: 1964 })
  };
  const app = createApp({ config: makeConfig(), pool, termTestAssetService });
  const response = await request(app)
    .post('/api/term-tests/term-test-2/session/prepare')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001'
    });
  assert.equal(response.status, 200);
  assert.equal(response.body.attemptToken, attemptToken);
  assert.equal(response.body.listeningSubmitted, true);
  assert.equal(response.body.encryptedAudioUrl, undefined);
  assert.equal(pool.calls.length, 2);
  assert.deepEqual(pool.calls[1].params, ['term-test-2', 1, '2139', '9001']);
});

test('answer sheet nối lại đúng lượt Reading đang dở và trả bản nháp mới nhất', async () => {
  const attemptToken = '00000000-0000-4000-8000-000000000099';
  const readingDraft = { 1: 'bản đã lưu', 2: 'B' };
  const pool = makePool(async (_sql, _params, callNumber) => {
    if (callNumber === 1) return { rowCount: 1, rows: [storedTestRow()] };
    return {
      rowCount: 1,
      rows: [{
        attempt_token: attemptToken,
        exam_session_token: null,
        student_name: 'Học viên thử nghiệm',
        listening_submitted_at: '2026-08-26T01:00:00.000Z',
        reading_started_at: '2026-08-26T01:05:00.000Z',
        reading_deadline_at: '2026-08-26T02:05:00.000Z',
        reading_draft: readingDraft,
        reading_draft_revision: 8,
        server_now: '2026-08-26T01:30:00.000Z'
      }]
    };
  });
  const app = createApp({ config: makeConfig(), pool, logger: { info() {} } });
  const response = await request(app)
    .post('/api/term-tests/term-test-1/attempt/active')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({
      classCode: 'IC2139',
      studentRef: '00000000-0000-4000-8000-000000000001'
    });
  assert.equal(response.status, 200);
  assert.equal(response.body.attemptToken, attemptToken);
  assert.deepEqual(response.body.readingDraft, readingDraft);
  assert.equal(response.body.readingDraftRevision, 8);
  assert.deepEqual(pool.calls[1].params, ['term-test-1', 1, '2139', '9001']);
});

test('Mini Test trả kết quả nhưng không ghi nhầm điểm vào Portal Term Test', async () => {
  const syncPayloads = [];
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      attempt_token: '00000000-0000-4000-8000-000000000099',
      test_slug: 'mini-test-lesson-5',
      class_id: '2200',
      student_id: '9001',
      class_name: 'IC2200',
      student_name: 'Học viên thử nghiệm',
      completed_at: new Date().toISOString(),
      combined_result: { testSlug: 'mini-test-lesson-5', summary: { averageBand: 6.5 } }
    }]
  }));
  const app = createApp({
    config: makeConfig(),
    pool,
    syncErpGrades: async payload => {
      syncPayloads.push(payload);
      return { status: 'synced' };
    }
  });
  const response = await request(app)
    .post('/api/term-tests/result')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ attemptToken: '00000000-0000-4000-8000-000000000099' });
  assert.equal(response.status, 200);
  assert.equal(response.body.testSlug, 'mini-test-lesson-5');
  assert.equal(syncPayloads.length, 0);
});

test('lớp CODEXDEMO806 không bao giờ ghi điểm vào Portal', async () => {
  const syncPayloads = [];
  const pool = makePool(async () => ({
    rowCount: 1,
    rows: [{
      attempt_token: '00000000-0000-4000-8000-000000000100',
      test_slug: 'term-test-2',
      class_id: '-806',
      student_id: '-700',
      class_name: 'CODEXDEMO806',
      student_name: 'Học viên demo',
      completed_at: new Date().toISOString(),
      combined_result: { testSlug: 'term-test-2', summary: { averageBand: 6.5 } }
    }]
  }));
  const app = createApp({
    config: makeConfig(),
    pool,
    syncErpGrades: async payload => {
      syncPayloads.push(payload);
      return { status: 'synced' };
    }
  });
  const response = await request(app)
    .post('/api/term-tests/result')
    .set('Origin', 'https://tranhoangduc90.github.io')
    .send({ attemptToken: '00000000-0000-4000-8000-000000000100' });
  assert.equal(response.status, 200);
  assert.equal(response.body.portalSyncStatus, 'not_applicable');
  assert.equal(syncPayloads.length, 0);
});

test('Writing review is scoped to authorized class, selected final task and matching essay', async () => {
  const detail={taskNumber:1,wordCount:87,taskScore:3,prompt:'Compare figures.',essay:'Sales rose in 2010.',
    criteria:[{code:'TA',feedback:'Bài có 87 từ nên áp trần TA 3. Bỏ sót năm 2010.',components:[]}],report:''};
  const row={class_count:1,authorized_class_count:1,student_name:'Demo',writing_detail:detail};
  const pool=makePool(async()=>({rowCount:1,rows:[row]}));
  const app=createApp({config:makeConfig(),pool});
  const read=()=>request(app).get('/api/term-tests/teacher/writing-detail?class=IC2172&test=term-test-2&student=00000000-0000-4000-8000-000000000001&task=1').set('x-review-token','a-valid-test-token');
  assert.deepEqual((await read()).body.writing,detail);
  detail.reviewSourceMatches=true;
  const yearOnly=(await read()).body.writing;
  assert.equal(yearOnly.evidenceReview.checks.length,0);
  detail.essay='Sales rose to 10 million in 2010.';
  const first=(await read()).body.writing;
  assert.equal(first.taskScore,3);
  assert.equal(first.lengthReview.short,true);
  assert.deepEqual(first.lengthReview.possibleCaps,['criteria.0.feedback']);
  assert.equal(first.evidenceReview.code,'TA');
  assert.equal(first.evidenceReview.checks.length,1);
  assert.equal(Object.hasOwn(first,'reviewSourceMatches'),false);
  assert.deepEqual((await read()).body.writing,first);
  detail.reviewSourceMatches=false;
  const other=(await read()).body.writing;
  assert.equal(other.reviewUnavailable,'source');
  assert.equal(other.evidenceReview,undefined);
  assert.equal(other.lengthReview,undefined);
  row.authorized_class_count=0;
  const denied=await read();
  assert.equal(denied.status,403);
  assert.equal(denied.body.writing,undefined);
});
