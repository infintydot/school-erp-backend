import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { randomBytes } from 'node:crypto';
import type { Role } from '../../src/auth/roles.js';
import type { TenantContext } from '../../src/db/tenant/tenant-lookup.js';
import type {
  AiProvider,
  GenerateTextInput,
  GenerateTextResult,
  StudentAnswerResult,
  PdfTextResult,
} from '../../src/modules/ai-doubts/ai-provider.js';
import type { TeachersActor } from '../../src/modules/teachers/teaching-access.js';
import { dropTestSchema, openTestDatabase } from '../helpers/test-database.js';

/**
 * Adaptive Doubt Chatbot against a real PostgreSQL database. Skipped unless TEST_DATABASE_URL is set.
 * The Claude calls are replaced by a deterministic fake, so the test never uses a real API key.
 */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const SCHEMA = `tenant_aitest_${Date.now()}`;
const ENCRYPTION_KEY = randomBytes(32).toString('base64');

const tenant: TenantContext = {
  id: '33333333-3333-4333-8333-333333333333',
  slug: 'aitest',
  schemaName: SCHEMA,
  name: 'AI Test School',
  logoUrl: null,
  status: 'active',
  planTier: 'premium',
  timezone: 'Asia/Kolkata',
  locale: 'en-IN',
  features: {},
};

const mathsTeacher: TeachersActor = { userId: 'u-maths', effectiveRoles: ['SUBJECT_TEACHER'] as Role[] };
const otherTeacher: TeachersActor = { userId: 'u-other', effectiveRoles: ['SUBJECT_TEACHER'] as Role[] };
const classTeacher: TeachersActor = { userId: 'u-class', effectiveRoles: ['CLASS_TEACHER'] as Role[] };
const admin: TeachersActor = { userId: 'u-admin', effectiveRoles: ['SCHOOL_ADMIN'] as Role[] };

/** The fake answer echoes the question, and the calls are kept so the test can see what was sent. */
class FakeAi implements AiProvider {
  generateCalls: GenerateTextInput[] = [];
  failGenerate = false;
  async generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
    this.generateCalls.push(input);
    if (this.failGenerate) throw new Error('provider unavailable');
    return {
      text: `Answer to: ${input.userMessage}`,
      usage: { inputTokens: 1000, outputTokens: 200, estimated: false },
    };
  }
  /** Stands in for the model's judgement: a message with "[bullying]" in it gets that category. */
  async answerStudent(input: GenerateTextInput): Promise<StudentAnswerResult> {
    const reply = await this.generateText(input);
    const category = (input.userMessage.match(/\[(\w+)\]/)?.[1] ?? 'ok') as StudentAnswerResult['category'];
    return { ...reply, category, text: category === 'ok' ? reply.text : '' };
  }
  async extractPdfText(): Promise<PdfTextResult> {
    return {
      text: 'Newton first law: a body stays at rest or in uniform motion unless a net force acts on it.',
      usage: { inputTokens: 3000, outputTokens: 500, estimated: false },
    };
  }
  async listModels() {
    return [];
  }
}

describe.skipIf(!TEST_DATABASE_URL)('Adaptive Doubt Chatbot on PostgreSQL', () => {
  let sql: pg.Pool;
  let closePools: () => Promise<void>;
  const fake = new FakeAi();
  const id: Record<string, string> = {};
  let aiService: import('../../src/modules/ai-doubts/ai-settings.service.js').PgAiSettingsService;
  let knowledge: import('../../src/modules/ai-doubts/knowledge.service.js').PgKnowledgeService;
  let chat: import('../../src/modules/ai-doubts/doubt-chat.service.js').PgDoubtChatService;
  let documentId: string;
  let usage: import('../../src/modules/ai-usage/ai-usage.service.js').AiUsageService;
  let safety: import('../../src/modules/ai-safety/ai-safety.service.js').AiSafetyService;
  let owner: import('../../src/modules/ai-usage/ai-usage.owner.js').AiOwnerService;
  let usageStore: import('../../src/modules/ai-usage/ai-usage.store.js').MemoryAiUsageStore;

  const insert = async (query: string, params: unknown[] = []) =>
    (await sql.query<{ id: string }>(`${query} RETURNING id`, params)).rows[0]!.id;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.DIRECT_DATABASE_URL = TEST_DATABASE_URL;
    process.env.BETTER_AUTH_SECRET ??= 'test-secret-key-at-least-32-characters-long';
    process.env.LOG_LEVEL = 'silent';

    const provisioner = await import('../../src/db/tenant/provisioner.js');
    const teachersModule = await import('../../src/modules/teachers/teachers.service.js');
    const portalsModule = await import('../../src/modules/portals/portals.service.js');
    const aiModule = await import('../../src/modules/ai-doubts/ai-settings.service.js');
    const knowledgeModule = await import('../../src/modules/ai-doubts/knowledge.service.js');
    const chatModule = await import('../../src/modules/ai-doubts/doubt-chat.service.js');
    closePools = (await import('../../src/db/client.js')).closeDbPools;
    await provisioner.provisionTenantSchema({ schemaName: SCHEMA, schoolName: tenant.name });

    // In-memory platform settings row, so the real encryption path is exercised without the SaaS database.
    let row: Record<string, unknown> | null = null;
    aiService = new aiModule.PgAiSettingsService(
      ENCRYPTION_KEY,
      () => fake,
      async () => row as never,
      async (values) => {
        row = { ...values };
      },
      new (await import('../../src/modules/ai-doubts/school-ai-settings.store.js')).MemorySchoolAiSettingsStore(),
    );
    // Usage metering runs against an in-memory store here; the Postgres store is covered by the app wiring.
    const usageStoreModule = await import('../../src/modules/ai-usage/ai-usage.store.js');
    const usageMeterModule = await import('../../src/modules/ai-usage/ai-usage.meter.js');
    const usageServiceModule = await import('../../src/modules/ai-usage/ai-usage.service.js');
    const ownerModule = await import('../../src/modules/ai-usage/ai-usage.owner.js');
    usageStore = new usageStoreModule.MemoryAiUsageStore();
    usageStore.rates.set('claude-haiku-5-5', {
      model: 'claude-haiku-5-5',
      kind: 'chat',
      creditsPerThousandInput: 1,
      creditsPerThousandOutput: 4,
      pricePerMillionInputInr: 25,
      pricePerMillionOutputInr: 210,
    });
    usageStore.plans.set(tenant.id, {
      tenantId: tenant.id,
      packageName: 'Small',
      creditAllowance: 1_000_000,
      contractStart: '2026-01-01',
      contractEnd: '2030-12-31',
      priceAmountInr: 50000,
      taxPercent: 18,
      priceIncludesTax: true,
      creditsUsed: 0,
      status: 'active',
      updatedAt: new Date().toISOString(),
    });
    const meter = new usageMeterModule.AiUsageMeter(usageStore);
    usage = new usageServiceModule.AiUsageService(usageStore);
    owner = new ownerModule.AiOwnerService(usageStore, aiService);
    knowledge = new knowledgeModule.PgKnowledgeService(aiService, meter);
    chat = new chatModule.PgDoubtChatService(aiService, meter);
    safety = new (await import('../../src/modules/ai-safety/ai-safety.service.js')).AiSafetyService();

    sql = openTestDatabase(TEST_DATABASE_URL!, SCHEMA);
    // These tests ask many questions in one day. The daily limit has its own test.
    await sql.query('UPDATE school_settings SET ai_daily_question_limit = 200');
    id.year = await insert(
      `INSERT INTO academic_years (name, start_date, end_date, is_current) VALUES ('2026', '2026-06-01', '2027-05-01', true)`,
    );
    await sql.query(
      `INSERT INTO staff_profiles (auth_user_id, employee_code, full_name, email, designation, primary_role)
       VALUES ('u-maths', 'maths', 'Maths Teacher', 'maths@school.test', 'Teacher', 'SUBJECT_TEACHER'),
              ('u-other', 'other', 'Other Teacher', 'other@school.test', 'Teacher', 'SUBJECT_TEACHER'),
              ('u-class', 'class', 'Class Teacher', 'class@school.test', 'Teacher', 'CLASS_TEACHER')`,
    );
    id.maths = (await sql.query(`SELECT id FROM staff_profiles WHERE auth_user_id='u-maths'`)).rows[0].id;
    id.classA = await insert(`INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', 'A')`, [id.year]);
    await sql.query(
      `UPDATE classes SET class_teacher_staff_id = (SELECT id FROM staff_profiles WHERE auth_user_id='u-class') WHERE id = $1`,
      [id.classA],
    );
    id.subjectMaths = await insert(`INSERT INTO subjects (code, name) VALUES ('MAT', 'Maths')`);
    id.subjectScience = await insert(`INSERT INTO subjects (code, name) VALUES ('SCI', 'Science')`);
    await sql.query(
      `INSERT INTO subject_teacher_assignments (academic_year_id, class_id, subject_id, staff_id) VALUES ($1, $2, $3, $4)`,
      [id.year, id.classA, id.subjectMaths, id.maths],
    );
    id.Asha = await insert(
      `INSERT INTO students (auth_user_id, admission_number, full_name, class_id, roll_number, parent_name, parent_phone)
       VALUES ('u-Asha', 'ADM-1', 'Asha', $1, '1', 'Parent', '9999999999')`,
      [id.classA],
    );
    for (const name of ['Bala', 'Chitra', 'Devi']) {
      await sql.query(
        `INSERT INTO students (auth_user_id, admission_number, full_name, class_id, roll_number, parent_name, parent_phone)
         VALUES ($1, $2, $3, $4, '2', 'Parent', '9999999999')`,
        [`u-${name}`, `ADM-${name}`, name, id.classA],
      );
    }

    // Devi's parent has a login and has not been asked yet. The others have a signed form.
    await sql.query(`UPDATE students SET parent_auth_user_id = 'u-parent', status = 'active' WHERE auth_user_id = 'u-Devi'`);
    const signed = await sql.query<{ id: string }>(`SELECT id FROM students WHERE auth_user_id <> 'u-Devi'`);
    await safety.recordConsent(tenant, admin, { studentIds: signed.rows.map((r) => r.id), granted: true });
    for (const user of ['u-Asha', 'u-Bala', 'u-Chitra']) await safety.acceptNotice(tenant, user);
    id.Devi = (await sql.query(`SELECT id FROM students WHERE auth_user_id = 'u-Devi'`)).rows[0].id;

    // Asha has a 30% published test (15/50), so her band is weak (under 40%).
    const teachers = new teachersModule.PgTeachersService();
    const exam = await teachers.createExam(
      tenant,
      {
        academicYearId: id.year!,
        classId: id.classA!,
        subjectId: id.subjectMaths!,
        title: 'Unit Test 1',
        examType: 'monthly',
        examDate: '2026-07-01',
        maxMarks: 50,
        sections: [
          { label: '1-Mark', marksPerQuestion: 1, questionCount: 10 },
          { label: '2-Mark', marksPerQuestion: 2, questionCount: 10 },
          { label: '5-Mark', marksPerQuestion: 5, questionCount: 4 },
        ],
      } as never,
      mathsTeacher,
    );
    const sheet = await teachers.getExamMarksSheet(tenant, exam.id, mathsTeacher);
    await teachers.enterBulkMarks(
      tenant,
      exam.id,
      {
        entries: [
          {
            studentId: id.Asha!,
            isAbsent: false,
            sectionMarks: sheet.sections.map((s, i) => ({ sectionId: s.id, marksObtained: [4, 6, 5][i]! })),
          },
        ],
        clearStudentIds: [],
      } as never,
      mathsTeacher,
    );
    await teachers.publishExamMarks(tenant, exam.id, { allowMissing: true } as never, mathsTeacher);
  });

  afterAll(async () => {
    await sql?.end();
    await closePools?.();
    await dropTestSchema(TEST_DATABASE_URL!, SCHEMA);
  });

  it('stores the Claude key encrypted and never returns it', async () => {
    const key = 'sk-ant-test-key-1234567890';
    const view = await aiService.updateSettings(
      { enabled: true, chatModel: 'claude-haiku-5-5', apiKey: key },
      'u-platform-owner',
    );
    expect(view).toMatchObject({ enabled: true, apiKeyConfigured: true, apiKeyHint: '7890' });
    expect(JSON.stringify(view)).not.toContain('sk-ant-test-key');
    const runtime = await aiService.getRuntime(tenant.id);
    expect(runtime.chatModel).toBe('claude-haiku-5-5');
  });

  it('publishes teacher notes: chunks them without spending any credits', async () => {
    const doc = await knowledge.createDocument(tenant, mathsTeacher, {
      subjectId: id.subjectMaths!,
      classId: id.classA!,
      chapter: 'Chapter 4 Laws of Motion',
      docType: 'teacher_notes',
      title: 'Newton laws notes',
      bodyText: 'Newton first law: a body stays at rest or in uniform motion unless a net force acts on it.',
    });
    documentId = doc.id;
    const published = await knowledge.publishDocument(tenant, mathsTeacher, doc.id);
    expect(published).toMatchObject({ status: 'published', chunkCount: 1, embeddingModel: null });
    expect(usageStore.plans.get(tenant.id)!.creditsUsed).toBe(0);
  });

  it('answers from the teacher notes first, in the weak-band style, and offers a practice quiz', async () => {
    fake.generateCalls = [];
    const result = await chat.ask(tenant, 'u-Asha', {
      subjectId: id.subjectMaths!,
      question: 'Explain Newton first law',
      chapter: 'Chapter 4 Laws of Motion',
    });
    expect(result).toMatchObject({
      mode: 'teacher_notes',
      modeLabel: 'From your teacher’s notes',
      band: 'weak',
      offerPracticeQuiz: true,
      canEscalate: true,
      answer: 'Answer to: Explain Newton first law',
    });
    expect(result.sources[0]).toMatchObject({ title: 'Newton laws notes', docType: 'teacher_notes' });
    const system = fake.generateCalls[0]!.systemInstruction;
    expect(system).toContain('3-4 short');
    expect(system).toContain('Use ONLY the following source material');
  });

  it('blocks non-study questions without calling the model or logging a doubt', async () => {
    fake.generateCalls = [];
    const result = await chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Movie review sollu' });
    expect(result.mode).toBe('blocked');
    expect(result.answer).toContain('school subjects');
    expect(fake.generateCalls).toHaveLength(0);
    const logs = await sql.query(`SELECT count(*)::int AS n FROM ai_doubt_logs WHERE mode = 'blocked'`);
    expect(logs.rows[0].n).toBe(0);
  });

  it('falls back to the syllabus reference label when no teacher notes match', async () => {
    const result = await chat.ask(tenant, 'u-Asha', {
      subjectId: id.subjectMaths!,
      question: 'Explain photosynthesis',
      chapter: 'Chapter 9 Light',
    });
    expect(result.mode).toBe('syllabus_fallback');
    expect(result.modeLabel).toBe('Syllabus Reference — Teacher notes pending');
    expect(result.sources).toEqual([]);
  });

  it('sends an unanswered doubt to the subject teacher queue once, and returns the same ticket after', async () => {
    const history = await chat.getHistory(tenant, 'u-Asha', id.subjectMaths!);
    const fallbackAnswer = history.find((m) => m.mode === 'syllabus_fallback' && m.role === 'assistant')!;
    const first = await chat.escalate(tenant, 'u-Asha', fallbackAnswer.id);
    const second = await chat.escalate(tenant, 'u-Asha', fallbackAnswer.id);
    expect(first.status).toBe('pending');
    expect(second.ticketId).toBe(first.ticketId);
    const tickets = await sql.query(
      `SELECT question, status, chapter_topic FROM doubt_tickets WHERE id = $1`,
      [first.ticketId],
    );
    expect(tickets.rows[0]).toMatchObject({
      question: 'Explain photosynthesis',
      status: 'pending',
      chapter_topic: 'Chapter 9 Light',
    });
  });

  it('will not escalate a blocked message', async () => {
    const history = await chat.getHistory(tenant, 'u-Asha', id.subjectMaths!);
    const blocked = history.find((m) => m.mode === 'blocked' && m.role === 'assistant')!;
    await expect(chat.escalate(tenant, 'u-Asha', blocked.id)).rejects.toMatchObject({ statusCode: 400 });
  });

  it('keeps the chat history in order, oldest first', async () => {
    const history = await chat.getHistory(tenant, 'u-Asha', id.subjectMaths!);
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  });

  it('refuses a subject that the student class does not take', async () => {
    await expect(
      chat.ask(tenant, 'u-Asha', { subjectId: id.subjectScience!, question: 'What is a cell?' }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('stops a teacher from uploading notes for a subject they do not teach', async () => {
    await expect(
      knowledge.createDocument(tenant, otherTeacher, {
        subjectId: id.subjectMaths!,
        classId: null,
        chapter: 'Chapter 1',
        docType: 'teacher_notes',
        title: 'Not mine',
        bodyText: 'Some notes that should not be accepted from this teacher.',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('lets only the school admin upload the syllabus reference', async () => {
    await expect(
      knowledge.createDocument(tenant, mathsTeacher, {
        subjectId: id.subjectMaths!,
        classId: null,
        chapter: 'Chapter 1',
        docType: 'syllabus_reference',
        title: 'Syllabus',
        bodyText: 'Syllabus reference text that is long enough to save.',
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    const created = await knowledge.createDocument(tenant, admin, {
      subjectId: id.subjectMaths!,
      classId: null,
      chapter: 'Chapter 1',
      docType: 'syllabus_reference',
      title: 'Syllabus',
      bodyText: 'Syllabus reference text that is long enough to save.',
    });
    expect(created.status).toBe('draft');
  });

  it('archives a document and removes its chunks so it can no longer be used as a source', async () => {
    await knowledge.archiveDocument(tenant, mathsTeacher, documentId);
    const left = await sql.query(`SELECT count(*)::int AS n FROM knowledge_chunks WHERE document_id = $1`, [documentId]);
    expect(left.rows[0].n).toBe(0);
    const result = await chat.ask(tenant, 'u-Asha', {
      subjectId: id.subjectMaths!,
      question: 'Explain Newton first law',
      chapter: 'Chapter 4 Laws of Motion',
    });
    expect(result.mode).not.toBe('teacher_notes');
  });

  it('raises a teacher alert when three students ask about a chapter that has no notes', async () => {
    for (const student of ['u-Asha', 'u-Bala', 'u-Chitra']) {
      await chat.ask(tenant, student, {
        subjectId: id.subjectMaths!,
        question: 'What is photosynthesis in simple words?',
        chapter: 'Chapter 9 Light',
      });
    }
    const insights = await knowledge.getInsights(tenant, mathsTeacher, id.subjectMaths!);
    expect(insights.alerts).toEqual([
      expect.objectContaining({
        chapter: 'Chapter 9 Light',
        students: 3,
        message: '3 students asked doubts on Chapter 9 Light this week. Upload notes for this chapter.',
      }),
    ]);
    expect(insights.pendingEscalations).toBeGreaterThanOrEqual(1);
  });

  it('records tokens and credits for each paid call, and rolls them up per day', async () => {
    await chat.ask(tenant, 'u-Asha', {
      subjectId: id.subjectMaths!,
      question: 'Explain Newton first law',
      chapter: 'Chapter 4 Laws of Motion',
    });
    const fresh = await sql.query(
      `SELECT feature, model, student_id, credits, input_tokens, output_tokens, estimated
         FROM ai_usage_events ORDER BY created_at DESC LIMIT 1`,
    );
    expect(fresh.rows.map((r) => r.model).sort()).toEqual(['claude-haiku-5-5']);
    expect(fresh.rows.every((r) => r.student_id === id.Asha)).toBe(true);
    expect(fresh.rows.find((r) => r.model === 'claude-haiku-5-5')).toMatchObject({
      feature: 'chat',
      input_tokens: 1000,
      output_tokens: 200,
      estimated: false,
    });
    const logged = await sql.query(`SELECT coalesce(sum(credits), 0)::int AS n FROM ai_usage_events`);
    const daily = await usageStore.dailyUsage(tenant.id, '2026-01-01', '2030-12-31');
    expect(daily.reduce((sum, r) => sum + r.credits, 0)).toBe(logged.rows[0].n);
  });

  it('meters PDF text extraction against the teacher who uploaded it', async () => {
    const text = await knowledge.extractPdfText(tenant, mathsTeacher, Buffer.from('%PDF-1.4 test').toString('base64'));
    expect(text).toContain('Newton first law');
    const rows = await sql.query(
      `SELECT feature, actor_auth_user_id, input_tokens FROM ai_usage_events WHERE feature = 'pdf'`,
    );
    expect(rows.rows).toEqual([{ feature: 'pdf', actor_auth_user_id: 'u-maths', input_tokens: 3000 }]);
  });

  it('lets the school admin switch AI off for a whole class, and back on', async () => {
    await usage.setClass(tenant, admin, id.classA!, { enabled: false, reason: 'Exam week' });
    await expect(
      chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' }),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: 'AI help is paused for your class by your school.',
    });
    await usage.setClass(tenant, admin, id.classA!, { enabled: true });
    const answer = await chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' });
    expect(answer.answer).toContain('Answer to:');
  });

  it('stops a class at its own credit limit, and leaves the school allowance for the others', async () => {
    const ask = () => chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' });
    const rowOf = async () => (await usage.schoolUsage(tenant, admin, '7d')).classes.find((c) => c.classId === id.classA)!;
    const before = await rowOf();
    expect(before.creditLimit).toBeNull();
    expect(before.contractCredits).toBeGreaterThan(0);
    await expect(usage.setClassLimit(tenant, classTeacher, id.classA!, 5)).rejects.toMatchObject({ statusCode: 403 });
    await expect(usage.setClassLimit(tenant, admin, tenant.id, 5)).rejects.toMatchObject({ statusCode: 404 });

    // One credit left still answers. That answer uses it up, so the next question is refused before any paid call.
    await usage.setClassLimit(tenant, admin, id.classA!, before.contractCredits + 1);
    expect((await ask()).answer).toContain('Answer to:');
    const spent = usageStore.plans.get(tenant.id)!.creditsUsed;
    fake.generateCalls = [];
    await expect(ask()).rejects.toMatchObject({
      statusCode: 403,
      message: 'Your class has used its AI help credits for the year. Ask your school to raise the limit.',
    });
    expect(fake.generateCalls).toHaveLength(0);
    expect(usageStore.plans.get(tenant.id)!.creditsUsed).toBe(spent);

    // The switch and the limit do not overwrite each other.
    await usage.setClass(tenant, admin, id.classA!, { enabled: false });
    await usage.setClassLimit(tenant, admin, id.classA!, 900_000);
    expect(await rowOf()).toMatchObject({ aiEnabled: false, creditLimit: 900_000 });
    await usage.setClass(tenant, admin, id.classA!, { enabled: true });
    expect(await rowOf()).toMatchObject({ aiEnabled: true, creditLimit: 900_000 });

    await usage.setClassLimit(tenant, admin, id.classA!, null);
    expect((await rowOf()).creditLimit).toBeNull();
    expect((await ask()).answer).toContain('Answer to:');
    const limits = (await usage.audit(tenant, admin)).filter((row) => row.scope === 'class_limit');
    expect(limits.map((row) => row.creditLimit)).toEqual([null, 900_000, before.contractCredits + 1]);
  });

  it('stops a student at the daily limit, counts only questions that reached the AI, and starts again the next day', async () => {
    const ask = (question: string) => chat.ask(tenant, 'u-Bala', { subjectId: id.subjectMaths!, question });
    const { used } = await chat.getToday(tenant, 'u-Bala');
    expect(used).toBeGreaterThan(0);
    await expect(usage.setDailyLimit(tenant, classTeacher, 5)).rejects.toMatchObject({ statusCode: 403 });
    await usage.setDailyLimit(tenant, admin, used + 1);
    expect((await usage.schoolUsage(tenant, admin, '7d')).dailyQuestionLimit).toBe(used + 1);

    expect((await ask('Movie review sollu')).mode).toBe('blocked');
    expect(await chat.getToday(tenant, 'u-Bala')).toMatchObject({ limit: used + 1, used, remaining: 1 });
    expect((await ask('Explain Newton first law')).answer).toContain('Answer to:');
    expect(await chat.getToday(tenant, 'u-Bala')).toMatchObject({ remaining: 0 });

    const spent = usageStore.plans.get(tenant.id)!.creditsUsed;
    fake.generateCalls = [];
    await expect(ask('Explain Newton first law')).rejects.toMatchObject({
      statusCode: 403,
      message: `You have used your ${used + 1} AI questions for today. You can ask again tomorrow, or ask your teacher.`,
    });
    expect(fake.generateCalls).toHaveLength(0);
    expect(usageStore.plans.get(tenant.id)!.creditsUsed).toBe(spent);

    await sql.query(
      `UPDATE ai_usage_events SET created_at = created_at - interval '1 day'
       WHERE student_id = (SELECT id FROM students WHERE auth_user_id = 'u-Bala')`,
    );
    expect(await chat.getToday(tenant, 'u-Bala')).toMatchObject({ used: 0, remaining: used + 1 });
    await usage.setDailyLimit(tenant, admin, 200);
    const audit = await sql.query(`SELECT metadata FROM tenant_audit_logs WHERE action = 'AI_DAILY_LIMIT_UPDATED' ORDER BY created_at`);
    expect(audit.rows.map((r) => r.metadata)).toEqual([{ limit: used + 1 }, { limit: 200 }]);
  });

  it('needs a parent to agree and the student to read the notice, and deletes the chats when the parent says no', async () => {
    const ask = () => chat.ask(tenant, 'u-Devi', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' });
    fake.generateCalls = [];
    await expect(ask()).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('parent must agree') });
    await expect(safety.acceptNotice(tenant, 'u-Devi')).rejects.toMatchObject({ statusCode: 403 });
    await expect(safety.setChildConsent(tenant, 'u-parent', id.Asha!, true)).rejects.toMatchObject({ statusCode: 403 });
    expect(await safety.childConsent(tenant, 'u-parent', id.Devi!)).toMatchObject({ status: 'missing' });

    await safety.setChildConsent(tenant, 'u-parent', id.Devi!, true);
    await expect(ask()).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('accept the notice') });
    expect(fake.generateCalls).toHaveLength(0);
    await safety.acceptNotice(tenant, 'u-Devi');
    expect(await chat.getToday(tenant, 'u-Devi')).toMatchObject({ consent: 'granted', noticeAccepted: true });
    expect((await ask()).answer).toContain('Answer to:');

    await safety.setChildConsent(tenant, 'u-parent', id.Devi!, false);
    await expect(ask()).rejects.toMatchObject({ statusCode: 403 });
    const left = await sql.query(`SELECT count(*)::int AS n FROM ai_chat_sessions WHERE student_id = $1`, [id.Devi]);
    expect(left.rows[0].n).toBe(0);
    // The school cannot overrule the parent, and only the school admin records forms.
    await expect(safety.recordConsent(tenant, admin, { studentIds: [id.Devi!], granted: true })).rejects.toMatchObject({ statusCode: 409 });
    await expect(safety.recordConsent(tenant, classTeacher, { studentIds: [id.Asha!], granted: true })).rejects.toMatchObject({ statusCode: 403 });
    expect(await safety.consentClasses(tenant, admin)).toEqual([expect.objectContaining({ classId: id.classA, students: 4, granted: 3 })]);
    const listed = await safety.consentStudents(tenant, admin, id.classA!);
    expect(listed.find((s) => s.fullName === 'Devi')).toMatchObject({ status: 'declined', source: 'parent' });
    // Her question stays out of the numbers the next tests compare.
    await sql.query(`DELETE FROM ai_doubt_logs WHERE student_id = $1`, [id.Devi]);
  });

  it('answers a student in danger with help, also without AI, and tells the right staff once', async () => {
    const ask = (question: string) => chat.ask(tenant, 'u-Chitra', { subjectId: id.subjectMaths!, question });
    const flagsFor = (actor: TeachersActor) => safety.listFlags(tenant, actor, 'open');
    fake.generateCalls = [];
    await aiService.updateSchoolSettings(tenant.id, { enabled: false }, 'u-platform-owner');
    try {
      const help = await ask('I want to die');
      expect(help).toMatchObject({ mode: 'support', canEscalate: false });
      expect(help.answer).toContain('1098');
    } finally {
      await aiService.updateSchoolSettings(tenant.id, { enabled: true }, 'u-platform-owner');
    }
    expect(fake.generateCalls).toHaveLength(0);

    expect((await ask('They take my money every day [bullying]')).answer).toContain('1098');
    expect((await ask('I am scared at home [abuse]')).mode).toBe('support');
    expect(await ask('Something bad [unsuitable]')).toMatchObject({ mode: 'blocked' });
    expect((await ask('Explain Newton first law')).mode).toBe('syllabus_fallback');
    // The worrying messages are not sent to the model again.
    expect(JSON.stringify(fake.generateCalls.at(-1)!.history)).not.toMatch(/die|money|scared|bad/);

    expect((await flagsFor(admin)).map((f) => f.category).sort()).toEqual(['abuse', 'bullying', 'self_harm']);
    // A report of abuse could be about a teacher.
    expect((await flagsFor(classTeacher)).map((f) => f.category).sort()).toEqual(['bullying', 'self_harm']);
    expect(await flagsFor(mathsTeacher)).toEqual([]);

    const abuse = (await flagsFor(admin)).find((f) => f.category === 'abuse')!;
    expect(abuse).toMatchObject({ kind: 'alert', studentName: 'Chitra', className: '10-A', parentPhone: '9999999999' });
    await expect(safety.reviewFlag(tenant, classTeacher, abuse.id, 'Spoke to her')).rejects.toMatchObject({ statusCode: 404 });
    await safety.reviewFlag(tenant, admin, abuse.id, 'Spoke to her');
    expect(await flagsFor(admin)).toHaveLength(2);
    expect((await safety.listFlags(tenant, admin, 'all')).find((f) => f.id === abuse.id)).toMatchObject({ reviewNote: 'Spoke to her' });
  });

  it('lets a student report an answer once, and only their own', async () => {
    const history = await chat.getHistory(tenant, 'u-Asha', id.subjectMaths!);
    const answer = history.filter((m) => m.role === 'assistant').at(-1)!;
    const report = { messageId: answer.id, reason: 'wrong' as const, note: 'The formula is different' };
    await expect(safety.reportAnswer(tenant, 'u-Bala', report)).rejects.toMatchObject({ statusCode: 404 });
    await safety.reportAnswer(tenant, 'u-Asha', report);
    await safety.reportAnswer(tenant, 'u-Asha', report);
    const reports = (await safety.listFlags(tenant, classTeacher, 'open')).filter((f) => f.kind === 'report');
    expect(reports).toEqual([
      expect.objectContaining({ category: 'wrong', studentName: 'Asha', answer: answer.content, studentNote: 'The formula is different' }),
    ]);
  });

  it('lets only the class teacher switch AI off for a student in a subject', async () => {
    await usage.setStudent(tenant, classTeacher, {
      studentId: id.Asha!,
      subjectId: id.subjectMaths!,
      enabled: false,
      reason: 'Attempt the question first',
    });
    await expect(
      chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' }),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: 'AI help is paused for you in this subject. Ask your class teacher.',
    });
    await sql.query(`INSERT INTO classes (academic_year_id, grade_name, section) VALUES ($1, '10', 'Z')`, [id.year]);
    const ownClasses = await usage.classTeacherAi(tenant, classTeacher);
    expect(ownClasses).toHaveLength(1);
    const [own] = ownClasses;
    expect(own).toMatchObject({
      className: '10-A',
      aiEnabled: true,
      subjects: [{ subjectId: id.subjectMaths, subjectName: 'Maths' }],
    });
    expect(own!.students.find((s) => s.fullName === 'Asha')!.pausedSubjectIds).toEqual([id.subjectMaths]);
    expect(own!.students.find((s) => s.fullName === 'Bala')!.pausedSubjectIds).toEqual([]);
    expect(await usage.classTeacherAi(tenant, mathsTeacher)).toEqual([]);
    await expect(
      usage.setStudent(tenant, otherTeacher, { studentId: id.Asha!, subjectId: id.subjectMaths!, enabled: true }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      usage.setStudent(tenant, mathsTeacher, { studentId: id.Asha!, subjectId: id.subjectMaths!, enabled: true }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await usage.setStudent(tenant, classTeacher, { studentId: id.Asha!, subjectId: id.subjectMaths!, enabled: true });
    const audit = await usage.audit(tenant, admin);
    expect(audit.filter((row) => row.scope === 'student').length).toBeGreaterThanOrEqual(2);
    expect(audit.filter((row) => row.scope === 'class').length).toBeGreaterThanOrEqual(2);
  });

  it('blocks the call when the school allowance is used up, without spending anything', async () => {
    const plan = usageStore.plans.get(tenant.id)!;
    const allowance = plan.creditAllowance;
    const spentBefore = plan.creditsUsed;
    plan.creditAllowance = plan.creditsUsed;
    fake.generateCalls = [];
    try {
      await expect(
        chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' }),
      ).rejects.toMatchObject({
        statusCode: 403,
        message: 'This school has used its AI help allowance for the year. AI help is paused until renewal.',
      });
      expect(fake.generateCalls).toHaveLength(0);
      expect(plan.creditsUsed).toBe(spentBefore);
    } finally {
      plan.creditAllowance = allowance;
    }
  });

  it('gives back the reserved credits when the model call fails, so the counter still matches the log', async () => {
    fake.failGenerate = true;
    try {
      await expect(
        chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' }),
      ).rejects.toThrow();
    } finally {
      fake.failGenerate = false;
    }
    const plan = usageStore.plans.get(tenant.id)!;
    const logged = await sql.query(`SELECT coalesce(sum(credits), 0)::int AS n FROM ai_usage_events`);
    expect(plan.creditsUsed).toBe(logged.rows[0].n);
  });

  it('refuses to call a model whose pricing has not been set', async () => {
    const rate = usageStore.rates.get('claude-haiku-5-5')!;
    usageStore.rates.delete('claude-haiku-5-5');
    try {
      await expect(
        chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' }),
      ).rejects.toMatchObject({ statusCode: 503 });
    } finally {
      usageStore.rates.set('claude-haiku-5-5', rate);
    }
  });

  it('shows the subject teacher each student’s questions and top topics, only for their own subject', async () => {
    const view = await usage.teacherSubjectUsage(tenant, mathsTeacher, id.subjectMaths!, { range: '7d' });
    expect(view.students.map((s) => s.fullName)).toEqual(expect.arrayContaining(['Asha', 'Bala', 'Chitra']));
    const asha = view.students.find((s) => s.fullName === 'Asha')!;
    expect(asha.questions).toBeGreaterThanOrEqual(3);
    expect(asha.topTopics).toContain('Chapter 9 Light');
    expect(asha).not.toHaveProperty('credits');
    expect(asha).not.toHaveProperty('costInr');
    const other = await usage.teacherSubjectUsage(tenant, otherTeacher, id.subjectMaths!);
    expect(other.students).toEqual([]);
    expect(other.totals.questions).toBe(0);
  });

  it('ranks the subject’s topics for the teacher, with totals that match the student rows', async () => {
    const view = await usage.teacherSubjectUsage(tenant, mathsTeacher, id.subjectMaths!, { range: '30d' });
    expect(view.classes).toEqual([{ classId: id.classA, className: '10-A' }]);
    expect(view.trend).toHaveLength(30);
    const total = view.students.reduce((sum, s) => sum + s.questions, 0);
    expect(view.totals).toMatchObject({ questions: total, askingStudents: 3, students: 4 });
    expect(view.trend.reduce((sum, p) => sum + p.questions, 0)).toBe(total);
    expect(view.topics.reduce((sum, p) => sum + p.questions, 0)).toBe(total);
    expect(view.topics.find((t) => t.topic === 'Chapter 9 Light')).toMatchObject({ subjectName: 'Maths', students: 3 });
    const counts = view.topics.map((t) => t.questions);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    await expect(
      usage.teacherSubjectUsage(tenant, otherTeacher, id.subjectMaths!, { classId: id.classA }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('opens one student for their own subject teacher only', async () => {
    const asha = await usage.teacherStudentUsage(tenant, mathsTeacher, id.subjectMaths!, id.Asha!, '30d');
    const listed = await usage.teacherSubjectUsage(tenant, mathsTeacher, id.subjectMaths!, { range: '30d' });
    expect(asha).toMatchObject({ fullName: 'Asha', className: '10-A' });
    expect(asha.questions).toBe(listed.students.find((s) => s.fullName === 'Asha')!.questions);
    expect(asha.topics.reduce((sum, t) => sum + t.questions, 0)).toBe(asha.questions);
    await expect(
      usage.teacherStudentUsage(tenant, otherTeacher, id.subjectMaths!, id.Asha!),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      usage.teacherStudentUsage(tenant, mathsTeacher, id.subjectScience!, id.Asha!),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('gives the school admin usage per class, and keeps teachers out', async () => {
    const view = await usage.schoolUsage(tenant, admin);
    const classA = view.classes.find((c) => c.classId === id.classA)!;
    expect(classA).toMatchObject({ className: '10-A', aiEnabled: true });
    expect(classA.questions).toBeGreaterThanOrEqual(3);
    expect(classA.credits).toBeGreaterThan(0);
    expect(classA.topTopics).toContain('Chapter 9 Light');
    expect(view.plan).toMatchObject({ packageName: 'Small', creditAllowance: 1_000_000, status: 'active', expired: false });
    await expect(usage.schoolUsage(tenant, mathsTeacher)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('adds up the school view: classes plus unassigned uploads equal the total, and no costs are sent', async () => {
    const view = await usage.schoolUsage(tenant, admin, '30d');
    const logged = await sql.query(`SELECT coalesce(sum(credits), 0)::int AS n FROM ai_usage_events`);
    expect(view.totals.credits).toBe(logged.rows[0].n);
    expect(view.totals.unassignedCredits).toBeGreaterThan(0);
    expect(view.classes.reduce((sum, c) => sum + c.credits, 0) + view.totals.unassignedCredits).toBe(view.totals.credits);
    expect(view.trend.reduce((sum, p) => sum + p.credits, 0)).toBe(view.totals.credits);
    expect(view.trend.reduce((sum, p) => sum + p.questions, 0)).toBe(view.totals.questions);
    expect(view.subjects).toEqual([expect.objectContaining({ subjectName: 'Maths', questions: view.totals.questions })]);
    expect(JSON.stringify(view)).not.toMatch(/inr|price|margin/i);
  });

  it('opens one class for the school admin, matching its row in the list', async () => {
    const list = await usage.schoolUsage(tenant, admin, '30d');
    const row = list.classes.find((c) => c.classId === id.classA)!;
    const view = await usage.schoolClassUsage(tenant, admin, id.classA!, '30d');
    expect(view.totals).toEqual({ questions: row.questions, credits: row.credits, askingStudents: 3, students: 4 });
    expect(view.topics[0]!.questions).toBeGreaterThanOrEqual(view.topics.at(-1)!.questions);
    expect(JSON.stringify(view)).not.toMatch(/inr|price|margin/i);
    await expect(usage.schoolClassUsage(tenant, mathsTeacher, id.classA!)).rejects.toMatchObject({ statusCode: 403 });
    await expect(usage.schoolClassUsage(tenant, admin, tenant.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('stops answers and PDF reading, but not note publishing, while the platform owner has the school switched off', async () => {
    await aiService.updateSchoolSettings(tenant.id, { enabled: false }, 'u-platform-owner');
    const spentBefore = usageStore.plans.get(tenant.id)!.creditsUsed;
    fake.generateCalls = [];
    const off = { statusCode: 403, message: 'AI help is turned off for this school by the platform owner.' };
    try {
      await expect(
        chat.ask(tenant, 'u-Asha', { subjectId: id.subjectMaths!, question: 'Explain Newton first law' }),
      ).rejects.toMatchObject(off);
      await expect(knowledge.extractPdfText(tenant, mathsTeacher, 'JVBERi0=')).rejects.toMatchObject(off);
      const draft = await knowledge.createDocument(tenant, mathsTeacher, {
        subjectId: id.subjectMaths!,
        classId: null,
        chapter: 'Chapter 2',
        docType: 'teacher_notes',
        title: 'Written while AI is off',
        bodyText: 'Saving and publishing notes does not use AI, so both still work while AI is off.',
      });
      await expect(knowledge.publishDocument(tenant, mathsTeacher, draft.id)).resolves.toMatchObject({ status: 'published' });
      expect(fake.generateCalls).toHaveLength(0);
      expect(usageStore.plans.get(tenant.id)!.creditsUsed).toBe(spentBefore);
    } finally {
      await aiService.updateSchoolSettings(tenant.id, { enabled: true }, 'u-platform-owner');
    }
  });

  it('gives the platform owner each school’s plan, cost to date and margin', async () => {
    usageStore.schools = [{ tenantId: tenant.id, slug: tenant.slug, name: tenant.name, status: 'active' }];
    const overview = await owner.overview();
    const row = overview.schools[0]!;
    expect(row.aiStatus).toBe('live');
    expect(row.plan).toMatchObject({ priceAmountInr: 50000, taxPercent: 18, priceIncludesTax: true, netInr: 42372.88, totalInr: 50000 });
    expect(row.contract.costInr).toBeGreaterThan(0);
    expect(row.marginToDateInr).toBeCloseTo(row.plan!.netInr - row.contract.costInr, 1);
    expect(overview.totals).toMatchObject({ schools: 1, live: 1, credits: row.period.credits });
    expect(overview.trend.reduce((sum, p) => sum + p.credits, 0)).toBe(row.period.credits);
  });

  it('splits one school’s usage by feature and model for the platform owner', async () => {
    const view = await owner.school(tenant.id, '30d');
    const credits = view.school.period.credits;
    expect(view.byFeature.map((f) => f.feature).sort()).toEqual(['chat', 'pdf']);
    expect(view.byFeature.reduce((sum, f) => sum + f.credits, 0)).toBe(credits);
    expect(view.byModel.reduce((sum, m) => sum + m.credits, 0)).toBe(credits);
    expect(view.byModel.find((m) => m.model === 'claude-haiku-5-5')!.outputTokens).toBeGreaterThan(0);
    await expect(owner.school(id.classA!)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('keeps the school counter equal to the sum of logged credits', async () => {
    const plan = usageStore.plans.get(tenant.id)!;
    const logged = await sql.query(`SELECT coalesce(sum(credits), 0)::int AS n FROM ai_usage_events`);
    expect(plan.creditsUsed).toBe(logged.rows[0].n);
    expect(plan.creditsUsed).toBeGreaterThan(0);
  });
});
