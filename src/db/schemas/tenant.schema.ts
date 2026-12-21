import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/**
 * Tenant-scoped Drizzle schema.
 * Defined without an explicit pgSchema so Drizzle resolves all tables dynamically
 * against the active transaction's `SET LOCAL search_path TO "tenant_<slug>"`.
 */

// --- Migration v1: Baseline ---

export const schoolSettings = pgTable('school_settings', {
  id: uuid('id').defaultRandom().primaryKey(),
  schoolName: text('school_name').notNull(),
  academicYearCurrent: text('academic_year_current').notNull().default('2026-2027'),
  contactEmail: text('contact_email'),
  contactPhone: text('contact_phone'),
  address: text('address'),
  branding: jsonb('branding').$type<Record<string, unknown>>().notNull().default({}),
  /** Questions each student may ask the AI helper in a day, over all subjects. */
  aiDailyQuestionLimit: integer('ai_daily_question_limit').notNull().default(10),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tenantAuditLogs = pgTable(
  'tenant_audit_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    actorId: text('actor_id'),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    requestId: text('request_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('tenant_audit_logs_created_at_idx').on(table.createdAt),
    index('tenant_audit_logs_entity_idx').on(table.entityType, table.entityId),
  ],
);

// --- Migration v2: School Master Data & Academic Core (Phase 4) ---

export const academicYears = pgTable(
  'academic_years',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    isCurrent: boolean('is_current').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('academic_years_name_uidx').on(table.name)],
);

export const staffProfiles = pgTable(
  'staff_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    authUserId: text('auth_user_id'),
    employeeCode: text('employee_code').notNull(),
    fullName: text('full_name').notNull(),
    email: text('email').notNull(),
    phone: text('phone'),
    designation: text('designation').notNull(),
    department: text('department'),
    primaryRole: text('primary_role').notNull(), // SCHOOL_ADMIN | SUB_ADMIN | HR | ACADEMIC_COORDINATOR | EXAM_COORDINATOR | ACCOUNTS_STAFF | CLASS_TEACHER | SUBJECT_TEACHER | VAN_DRIVER
    departmentPermissions: text('department_permissions').array().notNull().default([]),
    qualification: text('qualification'),
    dateOfJoining: date('date_of_joining'),
    photoUrl: text('photo_url'),
    aadhaarNumber: text('aadhaar_number'),
    panNumber: text('pan_number'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('staff_profiles_employee_code_uidx').on(table.employeeCode),
    uniqueIndex('staff_profiles_email_uidx').on(table.email),
    uniqueIndex('staff_profiles_auth_user_id_uidx').on(table.authUserId),
    index('staff_profiles_role_active_idx').on(table.primaryRole, table.isActive),
  ],
);

/** A school's bell times. Each class follows one schedule. */
export const bellSchedules = pgTable('bell_schedules', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  workingDays: smallint('working_days').array().notNull(), // 1=Mon .. 6=Sat
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const bellPeriods = pgTable(
  'bell_periods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => bellSchedules.id, { onDelete: 'cascade' }),
    periodNumber: smallint('period_number'), // null = break, lunch or assembly
    label: text('label').notNull(),
    startTime: text('start_time').notNull(), // HH:MM
    endTime: text('end_time').notNull(), // HH:MM
  },
  (table) => [uniqueIndex('bell_periods_number_uidx').on(table.scheduleId, table.periodNumber)],
);

export const rooms = pgTable('rooms', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const classes = pgTable(
  'classes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    academicYearId: uuid('academic_year_id')
      .notNull()
      .references(() => academicYears.id, { onDelete: 'cascade' }),
    gradeName: text('grade_name').notNull(),
    section: text('section').notNull(),
    displayOrder: integer('display_order').notNull().default(0),
    capacity: integer('capacity').notNull().default(40),
    classTeacherStaffId: uuid('class_teacher_staff_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    bellScheduleId: uuid('bell_schedule_id').references(() => bellSchedules.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('classes_year_grade_section_uidx').on(
      table.academicYearId,
      table.gradeName,
      table.section,
    ),
    index('classes_class_teacher_idx').on(table.classTeacherStaffId),
  ],
);

export const subjects = pgTable(
  'subjects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    department: text('department'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('subjects_code_uidx').on(table.code)],
);

export const subjectTeacherAssignments = pgTable(
  'subject_teacher_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    academicYearId: uuid('academic_year_id')
      .notNull()
      .references(() => academicYears.id, { onDelete: 'cascade' }),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    weeklyPeriods: smallint('weekly_periods'), // null = no weekly limit set
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('sta_year_class_subject_uidx').on(
      table.academicYearId,
      table.classId,
      table.subjectId,
    ),
    index('sta_staff_id_idx').on(table.staffId),
  ],
);

export const students = pgTable(
  'students',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    authUserId: text('auth_user_id'),
    admissionNumber: text('admission_number').notNull(),
    rollNumber: text('roll_number'),
    fullName: text('full_name').notNull(),
    dateOfBirth: date('date_of_birth'),
    gender: text('gender'),
    bloodGroup: text('blood_group'),
    photoUrl: text('photo_url'),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
    parentName: text('parent_name').notNull(),
    parentPhone: text('parent_phone').notNull(),
    parentEmail: text('parent_email'),
    parentAuthUserId: text('parent_auth_user_id'),
    address: text('address'),
    status: text('status').notNull().default('active'), // active | graduated | transferred | inactive
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('students_admission_number_uidx').on(table.admissionNumber),
    index('students_class_status_idx').on(table.classId, table.status),
    index('students_auth_user_id_idx').on(table.authUserId),
    index('students_parent_auth_user_id_idx').on(table.parentAuthUserId),
  ],
);

const timetableSlotColumns = () => ({
  id: uuid('id').defaultRandom().primaryKey(),
  academicYearId: uuid('academic_year_id')
    .notNull()
    .references(() => academicYears.id, { onDelete: 'cascade' }),
  classId: uuid('class_id')
    .notNull()
    .references(() => classes.id, { onDelete: 'cascade' }),
  subjectId: uuid('subject_id')
    .notNull()
    .references(() => subjects.id, { onDelete: 'cascade' }),
  staffId: uuid('staff_id')
    .notNull()
    .references(() => staffProfiles.id, { onDelete: 'cascade' }),
  dayOfWeek: smallint('day_of_week').notNull(), // 1=Mon .. 6=Sat
  periodNumber: smallint('period_number').notNull(),
  startTime: text('start_time').notNull(), // HH:MM
  endTime: text('end_time').notNull(), // HH:MM
  roomNumber: text('room_number').references(() => rooms.name, { onUpdate: 'cascade' }),
  /** Clashed before the clash rules existed. Cleared when the slot is saved again or the clash is gone. */
  legacyClash: boolean('legacy_clash').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** The live timetable. Clashes are also blocked by exclusion constraints, see migrations 14 and 15. */
export const timetableSlots = pgTable('timetable_slots', timetableSlotColumns(), (table) => [
  uniqueIndex('timetable_class_day_period_uidx').on(table.classId, table.dayOfWeek, table.periodNumber),
  index('timetable_staff_day_idx').on(table.staffId, table.dayOfWeek),
]);

/** One row while the school has unpublished timetable changes, otherwise none. */
export const timetableDrafts = pgTable('timetable_drafts', {
  id: smallint('id').primaryKey().default(1),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  startedByAuthUserId: text('started_by_auth_user_id').notNull(),
});

export const timetableDraftSlots = pgTable('timetable_draft_slots', timetableSlotColumns(), (table) => [
  uniqueIndex('timetable_draft_slots_class_id_day_of_week_period_number_key').on(
    table.classId,
    table.dayOfWeek,
    table.periodNumber,
  ),
]);

/** Another teacher taking one lesson on one date. Counts only while the lesson's own teacher is away. */
export const lessonCovers = pgTable(
  'lesson_covers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    coverDate: date('cover_date').notNull(),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    periodNumber: smallint('period_number').notNull(),
    absentStaffId: uuid('absent_staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    coverStaffId: uuid('cover_staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    assignedByAuthUserId: text('assigned_by_auth_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('lesson_covers_lesson_uidx').on(table.coverDate, table.classId, table.periodNumber),
    index('lesson_covers_staff_date_idx').on(table.coverStaffId, table.coverDate),
  ],
);

export const announcements = pgTable(
  'announcements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    category: text('category').notNull().default('general'), // general | holiday | exam | event | urgent
    targetAudience: text('target_audience').notNull().default('all'), // all | teachers | students | parents
    targetClassId: uuid('target_class_id').references(() => classes.id, { onDelete: 'set null' }),
    publishedByUserId: text('published_by_user_id').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('announcements_audience_published_idx').on(table.targetAudience, table.publishedAt),
    index('announcements_target_class_idx').on(table.targetClassId),
  ],
);

// --- Migration v3: Class Teacher & Subject Teacher Modules (Phase 5) ---

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    attendanceDate: date('attendance_date').notNull(),
    status: text('status').notNull(), // present | absent | late | excused
    remarks: text('remarks'),
    markedByUserId: text('marked_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('attendance_student_date_uidx').on(table.studentId, table.attendanceDate),
    index('attendance_class_date_idx').on(table.classId, table.attendanceDate),
  ],
);

export const parentBroadcasts = pgTable(
  'parent_broadcasts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    dueDate: date('due_date'),
    sentByUserId: text('sent_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('parent_broadcasts_class_created_idx').on(table.classId, table.createdAt)],
);

export const behaviorRatings = pgTable(
  'behavior_ratings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    category: text('category').notNull(), // discipline | conduct | sports | extracurricular | participation
    rating: smallint('rating').notNull(), // 1..5 stars
    notes: text('notes'),
    ratedByUserId: text('rated_by_user_id').notNull(),
    ratedOn: date('rated_on').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('behavior_ratings_student_date_idx').on(table.studentId, table.ratedOn)],
);

export const ptaAppointments = pgTable(
  'pta_appointments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    requestedByUserId: text('requested_by_user_id').notNull(),
    teacherStaffId: uuid('teacher_staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    scheduledStart: timestamp('scheduled_start', { withTimezone: true }).notNull(),
    scheduledEnd: timestamp('scheduled_end', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('requested'), // requested | approved | rescheduled | completed | cancelled
    parentAgenda: text('parent_agenda'),
    meetingNotes: text('meeting_notes'),
    followUpAction: text('follow_up_action'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pta_teacher_status_start_idx').on(
      table.teacherStaffId,
      table.status,
      table.scheduledStart,
    ),
    index('pta_student_start_idx').on(table.studentId, table.scheduledStart),
  ],
);

export const exams = pgTable(
  'exams',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    academicYearId: uuid('academic_year_id')
      .notNull()
      .references(() => academicYears.id, { onDelete: 'cascade' }),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    examType: text('exam_type').notNull(), // daily | monthly | quarterly | half_yearly | annual
    examDate: date('exam_date').notNull(),
    startTime: text('start_time'), // HH:MM
    endTime: text('end_time'), // HH:MM
    roomNumber: text('room_number'),
    invigilatorStaffId: uuid('invigilator_staff_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    instructions: text('instructions'),
    maxMarks: doublePrecision('max_marks').notNull().default(100),
    chapterTopic: text('chapter_topic'),
    /** null = draft: students and parents must not see these marks. */
    marksPublishedAt: timestamp('marks_published_at', { withTimezone: true }),
    marksPublishedByUserId: text('marks_published_by_user_id'),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('exams_class_subject_date_idx').on(table.classId, table.subjectId, table.examDate)],
);

export const examMarks = pgTable(
  'exam_marks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    examId: uuid('exam_id')
      .notNull()
      .references(() => exams.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    marksObtained: doublePrecision('marks_obtained').notNull(),
    percentage: doublePrecision('percentage').notNull(),
    bucket: text('bucket').notNull(), // weak | average | good | high (see teachers/bucketing.ts) | absent
    isAbsent: boolean('is_absent').notNull().default(false),
    remarks: text('remarks'),
    enteredByUserId: text('entered_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('exam_marks_exam_student_uidx').on(table.examId, table.studentId),
    index('exam_marks_exam_bucket_idx').on(table.examId, table.bucket),
    index('exam_marks_student_idx').on(table.studentId),
  ],
);

/** Question-pattern split of an exam, e.g. "2-Mark": 10 questions x 2 marks. Optional per exam. */
export const examSections = pgTable(
  'exam_sections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    examId: uuid('exam_id')
      .notNull()
      .references(() => exams.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    label: text('label').notNull(),
    marksPerQuestion: doublePrecision('marks_per_question').notNull(),
    /** Questions the student has to answer ("any 4 of 6" = 4). */
    questionCount: integer('question_count').notNull(),
  },
  (table) => [uniqueIndex('exam_sections_exam_position_uidx').on(table.examId, table.position)],
);

export const examSectionMarks = pgTable(
  'exam_section_marks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    examMarkId: uuid('exam_mark_id')
      .notNull()
      .references(() => examMarks.id, { onDelete: 'cascade' }),
    sectionId: uuid('section_id')
      .notNull()
      .references(() => examSections.id, { onDelete: 'cascade' }),
    marksObtained: doublePrecision('marks_obtained').notNull(),
  },
  (table) => [
    uniqueIndex('exam_section_marks_mark_section_uidx').on(table.examMarkId, table.sectionId),
    index('exam_section_marks_section_idx').on(table.sectionId),
  ],
);

/** A student's target for one subject in one academic year, as a percentage of total marks. */
export const studentSubjectGoals = pgTable(
  'student_subject_goals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    academicYearId: uuid('academic_year_id')
      .notNull()
      .references(() => academicYears.id, { onDelete: 'cascade' }),
    targetPercentage: integer('target_percentage').notNull(),
    setByAuthUserId: text('set_by_auth_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('student_subject_goals_uidx').on(
      table.studentId,
      table.subjectId,
      table.academicYearId,
    ),
  ],
);

export const doubtTickets = pgTable(
  'doubt_tickets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    assignedStaffId: uuid('assigned_staff_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    chapterTopic: text('chapter_topic'),
    question: text('question').notNull(),
    status: text('status').notNull().default('pending'), // pending | resolved
    answer: text('answer'),
    resolvedByUserId: text('resolved_by_user_id'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('doubt_tickets_subject_status_idx').on(table.subjectId, table.status, table.createdAt),
    index('doubt_tickets_student_idx').on(table.studentId, table.createdAt),
  ],
);

export const syllabusTopics = pgTable(
  'syllabus_topics',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    academicYearId: uuid('academic_year_id')
      .notNull()
      .references(() => academicYears.id, { onDelete: 'cascade' }),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    chapterNumber: integer('chapter_number').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').notNull().default('pending'), // pending | in_progress | completed
    targetDate: date('target_date'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    updatedByUserId: text('updated_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('syllabus_class_subject_chapter_idx').on(
      table.classId,
      table.subjectId,
      table.chapterNumber,
    ),
  ],
);

// --- Migration v4: Student & Parent Portals (Phase 6) ---

export const homeworkAssignments = pgTable(
  'homework_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    assignedByUserId: text('assigned_by_user_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    attachmentUrl: text('attachment_url'),
    dueDate: date('due_date').notNull(),
    maxMarks: integer('max_marks'), // null = feedback only
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('homework_class_due_idx').on(table.classId, table.dueDate)],
);

export const homeworkSubmissions = pgTable(
  'homework_submissions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    homeworkId: uuid('homework_id')
      .notNull()
      .references(() => homeworkAssignments.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('submitted'), // submitted | late | reviewed | returned
    attemptNumber: integer('attempt_number').notNull().default(1),
    isLate: boolean('is_late').notNull().default(false),
    submissionText: text('submission_text'),
    attachmentUrl: text('attachment_url'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
    marksObtained: doublePrecision('marks_obtained'),
    teacherFeedback: text('teacher_feedback'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedByUserId: text('reviewed_by_user_id'),
  },
  (table) => [
    uniqueIndex('homework_submissions_hw_student_uidx').on(table.homeworkId, table.studentId),
    index('homework_submissions_student_idx').on(table.studentId),
  ],
);

/** Earlier attempts, copied here just before a student replaces them. */
export const homeworkSubmissionVersions = pgTable(
  'homework_submission_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => homeworkSubmissions.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    status: text('status').notNull(), // submitted | late | returned
    isLate: boolean('is_late').notNull(),
    submissionText: text('submission_text'),
    attachmentUrl: text('attachment_url'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull(),
    teacherFeedback: text('teacher_feedback'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedByUserId: text('reviewed_by_user_id'),
  },
  (table) => [
    uniqueIndex('homework_submission_versions_attempt_uidx').on(
      table.submissionId,
      table.attemptNumber,
    ),
  ],
);

/**
 * Files per attempt. A file kept from an earlier attempt gets a new row with the same objectKey,
 * so stored objects may only be deleted together with the whole submission.
 */
export const homeworkSubmissionFiles = pgTable(
  'homework_submission_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    submissionId: uuid('submission_id')
      .notNull()
      .references(() => homeworkSubmissions.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    position: integer('position').notNull().default(0),
    fileName: text('file_name').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    bucketName: text('bucket_name').notNull(),
    objectKey: text('object_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('homework_submission_files_attempt_idx').on(table.submissionId, table.attemptNumber),
  ],
);

export const studentBadges = pgTable(
  'student_badges',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    badgeCode: text('badge_code').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    icon: text('icon'),
    awardedByUserId: text('awarded_by_user_id').notNull(),
    awardedAt: timestamp('awarded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('student_badges_student_awarded_idx').on(table.studentId, table.awardedAt)],
);

export const libraryBooks = pgTable(
  'library_books',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    isbn: text('isbn'),
    title: text('title').notNull(),
    author: text('author').notNull(),
    category: text('category').notNull(),
    totalCopies: integer('total_copies').notNull().default(1),
    availableCopies: integer('available_copies').notNull().default(1),
    digitalUrl: text('digital_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('library_books_category_title_idx').on(table.category, table.title)],
);

export const libraryLoans = pgTable(
  'library_loans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    bookId: uuid('book_id')
      .notNull()
      .references(() => libraryBooks.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    borrowedAt: timestamp('borrowed_at', { withTimezone: true }).notNull().defaultNow(),
    dueDate: date('due_date').notNull(),
    returnedAt: timestamp('returned_at', { withTimezone: true }),
    status: text('status').notNull().default('borrowed'), // borrowed | returned | overdue
  },
  (table) => [index('library_loans_student_status_idx').on(table.studentId, table.status)],
);

export const aiSmartNotes = pgTable(
  'ai_smart_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    examId: uuid('exam_id').references(() => exams.id, { onDelete: 'set null' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    chapterTopic: text('chapter_topic').notNull(),
    targetBucket: text('target_bucket').notNull(), // weak | high
    summaryKeywords: jsonb('summary_keywords').$type<string[]>().notNull().default([]),
    shortAnswers: jsonb('short_answers')
      .$type<Array<{ question: string; answer: string }>>()
      .notNull()
      .default([]),
    bulletFlowchart: jsonb('bullet_flowchart').$type<string[]>().notNull().default([]),
    hotsQuestions: jsonb('hots_questions').$type<string[]>().notNull().default([]),
    referenceLinks: jsonb('reference_links')
      .$type<Array<{ title: string; url: string }>>()
      .notNull()
      .default([]),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ai_smart_notes_student_generated_idx').on(table.studentId, table.generatedAt)],
);

// --- Migration v5: Finance/Fees, HR/Payroll, Inventory & Live Bus Tracking (Phase 7) ---

export const feeStructures = pgTable(
  'fee_structures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    academicYearId: uuid('academic_year_id')
      .notNull()
      .references(() => academicYears.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'cascade' }),
    category: text('category').notNull(), // admission | term | uniform | book | transport | previous_due | other
    name: text('name').notNull(),
    amountMinorUnits: integer('amount_minor_units').notNull(),
    dueDate: date('due_date').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('fee_structures_year_class_idx').on(table.academicYearId, table.classId)],
);

export const studentFeeLedgers = pgTable(
  'student_fee_ledgers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    feeStructureId: uuid('fee_structure_id').references(() => feeStructures.id, {
      onDelete: 'set null',
    }),
    category: text('category').notNull(),
    title: text('title').notNull(),
    amountDueMinorUnits: integer('amount_due_minor_units').notNull(),
    amountPaidMinorUnits: integer('amount_paid_minor_units').notNull().default(0),
    dueDate: date('due_date').notNull(),
    status: text('status').notNull().default('pending'), // pending | partial | paid | overdue | waived
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('student_fee_ledgers_student_status_idx').on(table.studentId, table.status),
    index('student_fee_ledgers_due_date_idx').on(table.dueDate, table.status),
  ],
);

export const feePayments = pgTable(
  'fee_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ledgerId: uuid('ledger_id')
      .notNull()
      .references(() => studentFeeLedgers.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    amountMinorUnits: integer('amount_minor_units').notNull(),
    paymentMethod: text('payment_method').notNull(), // upi | card | netbanking | cash | cheque
    gatewayOrderId: text('gateway_order_id'),
    gatewayPaymentId: text('gateway_payment_id'),
    receiptNumber: text('receipt_number').notNull(),
    status: text('status').notNull().default('initiated'), // initiated | captured | failed | refunded
    paidAt: timestamp('paid_at', { withTimezone: true }),
    recordedByUserId: text('recorded_by_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('fee_payments_receipt_number_uidx').on(table.receiptNumber),
    uniqueIndex('fee_payments_gateway_payment_uidx').on(table.gatewayPaymentId),
    index('fee_payments_student_idx').on(table.studentId, table.createdAt),
    index('fee_payments_ledger_idx').on(table.ledgerId),
  ],
);

export const feeReminderLogs = pgTable(
  'fee_reminder_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ledgerId: uuid('ledger_id')
      .notNull()
      .references(() => studentFeeLedgers.id, { onDelete: 'cascade' }),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(), // ivr_call | whatsapp | sms | email | call
    status: text('status').notNull().default('queued'), // queued | sent | delivered | answered | failed
    message: text('message'),
    recipientPhone: text('recipient_phone'),
    sentByUserId: text('sent_by_user_id'),
    paymentLink: text('payment_link'),
    triggeredAt: timestamp('triggered_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('fee_reminder_logs_ledger_idx').on(table.ledgerId, table.triggeredAt)],
);

export const staffLeaveRequests = pgTable(
  'staff_leave_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    leaveType: text('leave_type').notNull(), // casual | sick | earned | lop
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    daysCount: integer('days_count').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'), // pending | approved | rejected
    reviewedByUserId: text('reviewed_by_user_id'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('staff_leave_staff_status_idx').on(table.staffId, table.status)],
);

export const payrollRuns = pgTable(
  'payroll_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    payMonth: text('pay_month').notNull(), // YYYY-MM
    workingDays: integer('working_days').notNull().default(26),
    lopDays: integer('lop_days').notNull().default(0),
    grossMinorUnits: integer('gross_minor_units').notNull(),
    lopDeductionMinorUnits: integer('lop_deduction_minor_units').notNull().default(0),
    pfDeductionMinorUnits: integer('pf_deduction_minor_units').notNull().default(0),
    otherDeductionsMinorUnits: integer('other_deductions_minor_units').notNull().default(0),
    netMinorUnits: integer('net_minor_units').notNull(),
    status: text('status').notNull().default('finalized'), // draft | finalized | paid
    payslipNumber: text('payslip_number').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('payroll_runs_staff_month_uidx').on(table.staffId, table.payMonth),
    uniqueIndex('payroll_runs_payslip_number_uidx').on(table.payslipNumber),
  ],
);

export const schoolExpenses = pgTable(
  'school_expenses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    category: text('category').notNull(), // electricity | bus_fuel | maintenance | supplies | other
    description: text('description').notNull(),
    amountMinorUnits: integer('amount_minor_units').notNull(),
    expenseDate: date('expense_date').notNull(),
    vendorName: text('vendor_name'),
    invoiceRef: text('invoice_ref'),
    recordedByUserId: text('recorded_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('school_expenses_date_category_idx').on(table.expenseDate, table.category)],
);

export const inventoryItems = pgTable(
  'inventory_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    category: text('category').notNull(), // uniform | book | library_asset | sports_asset | lab_equipment
    quantityInStock: integer('quantity_in_stock').notNull().default(0),
    reorderLevel: integer('reorder_level').notNull().default(10),
    unitCostMinorUnits: integer('unit_cost_minor_units').notNull().default(0),
    purchaseDate: date('purchase_date'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('inventory_items_sku_uidx').on(table.sku),
    index('inventory_items_category_idx').on(table.category),
  ],
);

export const busRoutes = pgTable(
  'bus_routes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    routeCode: text('route_code').notNull(),
    routeName: text('route_name').notNull(),
    vehicleNumber: text('vehicle_number').notNull(),
    driverName: text('driver_name').notNull(),
    driverPhone: text('driver_phone').notNull(),
    driverStaffId: uuid('driver_staff_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    driverAuthUserId: text('driver_auth_user_id'),
    tripStatus: text('trip_status').notNull().default('idle'), // idle | pickup_started | at_school | drop_started | completed
    stops: jsonb('stops')
      .$type<Array<{ name: string; seq: number; lat?: number; lng?: number; etaMinutes: number }>>()
      .notNull()
      .default([]),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('bus_routes_code_uidx').on(table.routeCode)],
);

export const studentBusAssignments = pgTable(
  'student_bus_assignments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    routeId: uuid('route_id')
      .notNull()
      .references(() => busRoutes.id, { onDelete: 'cascade' }),
    pickupStopName: text('pickup_stop_name').notNull(),
    dropStopName: text('drop_stop_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('student_bus_student_uidx').on(table.studentId),
    index('student_bus_route_idx').on(table.routeId),
  ],
);

export const busGpsPings = pgTable(
  'bus_gps_pings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    routeId: uuid('route_id')
      .notNull()
      .references(() => busRoutes.id, { onDelete: 'cascade' }),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    speedKmh: doublePrecision('speed_kmh').notNull().default(0),
    heading: doublePrecision('heading').notNull().default(0),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('bus_gps_route_recorded_idx').on(table.routeId, table.recordedAt)],
);

// --- Migration v6: Self-Service Onboarding Invites & Approval Queue ---

export const onboardingInvites = pgTable(
  'onboarding_invites',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').notNull(),
    targetType: text('target_type').notNull(), // staff | student
    label: text('label').notNull(),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
    defaultRole: text('default_role'), // SCHOOL_ADMIN | CLASS_TEACHER | SUBJECT_TEACHER
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdByUserId: text('created_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('onboarding_invites_code_uidx').on(table.code),
    index('onboarding_invites_type_active_idx').on(table.targetType, table.isActive),
  ],
);

export const onboardingRequests = pgTable(
  'onboarding_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inviteId: uuid('invite_id').references(() => onboardingInvites.id, { onDelete: 'set null' }),
    targetType: text('target_type').notNull(), // staff | student
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('pending'), // pending | approved | rejected
    applicantName: text('applicant_name').notNull(),
    applicantEmail: text('applicant_email'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    passwordHash: text('password_hash'),
    secondaryPasswordHash: text('secondary_password_hash'),
    reviewedByUserId: text('reviewed_by_user_id'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    rejectionReason: text('rejection_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('onboarding_requests_status_type_idx').on(table.status, table.targetType, table.createdAt),
    index('onboarding_requests_class_idx').on(table.classId, table.status),
  ],
);

// --- Migration v7: HR Attendance/Salary/Holidays, Dynamic Categories ---

export const staffAttendance = pgTable(
  'staff_attendance',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    attendanceDate: date('attendance_date').notNull(),
    checkInTime: text('check_in_time'), // HH:MM
    checkOutTime: text('check_out_time'), // HH:MM
    workingHours: doublePrecision('working_hours'),
    status: text('status').notNull().default('present'), // present | absent | half_day | late | on_leave
    remarks: text('remarks'),
    markedByUserId: text('marked_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('staff_attendance_staff_date_uidx').on(table.staffId, table.attendanceDate),
    index('staff_attendance_date_status_idx').on(table.attendanceDate, table.status),
  ],
);

export const staffSalaryStructures = pgTable(
  'staff_salary_structures',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    basicMinorUnits: integer('basic_minor_units').notNull().default(0),
    hraMinorUnits: integer('hra_minor_units').notNull().default(0),
    allowancesMinorUnits: integer('allowances_minor_units').notNull().default(0),
    pfPercentage: doublePrecision('pf_percentage').notNull().default(12),
    esiPercentage: doublePrecision('esi_percentage').notNull().default(0),
    taxMinorUnits: integer('tax_minor_units').notNull().default(0),
    bankAccountNumber: text('bank_account_number'),
    bankIfsc: text('bank_ifsc'),
    panNumber: text('pan_number'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('staff_salary_structures_staff_uidx').on(table.staffId)],
);

export const schoolHolidays = pgTable(
  'school_holidays',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    holidayDate: date('holiday_date').notNull(),
    holidayType: text('holiday_type').notNull().default('public'), // public | school | optional
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('school_holidays_date_idx').on(table.holidayDate)],
);

export const customCategories = pgTable(
  'custom_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    domain: text('domain').notNull(), // expense | inventory
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('custom_categories_domain_name_uidx').on(table.domain, table.name)],
);

// --- Migration v8: Staff KYC & Neon Object Storage Documents ---

export const staffDocuments = pgTable(
  'staff_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffProfiles.id, { onDelete: 'cascade' }),
    documentType: text('document_type').notNull(), // aadhaar | pan | degree_certificate | experience_certificate | police_verification | other
    title: text('title').notNull(),
    fileName: text('file_name').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    bucketName: text('bucket_name').notNull(),
    objectKey: text('object_key').notNull(),
    documentNumberMasked: text('document_number_masked'),
    verificationStatus: text('verification_status').notNull().default('uploaded'), // uploaded | verified | rejected
    remarks: text('remarks'),
    uploadedByUserId: text('uploaded_by_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('staff_documents_staff_created_idx').on(table.staffId, table.createdAt),
    uniqueIndex('staff_documents_object_key_uidx').on(table.objectKey),
  ],
);

/**
 * Adaptive Doubt Chatbot (Phase 4). Embeddings are stored as REAL[] and ranked in the app
 * after filtering by subject, class, chapter and doc type. No vector extension is needed.
 */
export const knowledgeDocuments = pgTable(
  'knowledge_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'cascade' }),
    chapter: text('chapter').notNull(),
    docType: text('doc_type').notNull(),
    title: text('title').notNull(),
    bodyText: text('body_text').notNull(),
    sourceFileName: text('source_file_name'),
    status: text('status').notNull().default('draft'),
    chunkCount: integer('chunk_count').notNull().default(0),
    embeddingModel: text('embedding_model'),
    uploadedByAuthUserId: text('uploaded_by_auth_user_id').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('knowledge_documents_subject_idx').on(table.subjectId, table.chapter, table.status)],
);

export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    embedding: doublePrecision('embedding').array().notNull(),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'cascade' }),
    chapter: text('chapter').notNull(),
    docType: text('doc_type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('knowledge_chunks_scope_idx').on(table.subjectId, table.docType, table.chapter)],
);

export const aiChatSessions = pgTable(
  'ai_chat_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('ai_chat_sessions_student_subject_uidx').on(table.studentId, table.subjectId)],
);

export const aiChatMessages = pgTable(
  'ai_chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => aiChatSessions.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    band: text('band'),
    mode: text('mode'),
    chapter: text('chapter'),
    sources: jsonb('sources'),
    /** For an answer: the id of the question it answers. Set in the same save. */
    questionMessageId: uuid('question_message_id'),
    escalatedTicketId: uuid('escalated_ticket_id').references(() => doubtTickets.id, {
      onDelete: 'set null',
    }),
    // clock_timestamp() gives each row its own time, so messages written in one transaction keep their order.
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (table) => [index('ai_chat_messages_session_idx').on(table.sessionId, table.createdAt)],
);

export const aiDoubtLogs = pgTable(
  'ai_doubt_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
    chapter: text('chapter').notNull(),
    band: text('band').notNull(),
    mode: text('mode').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ai_doubt_logs_subject_idx').on(table.subjectId, table.chapter, table.createdAt)],
);

/** Every AI call in the school, with the student, class and subject it was made for. Stays in the school's schema. */
export const aiUsageEvents = pgTable(
  'ai_usage_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    feature: text('feature').notNull(),
    model: text('model').notNull(),
    studentId: uuid('student_id').references(() => students.id, { onDelete: 'set null' }),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
    subjectId: uuid('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    actorAuthUserId: text('actor_auth_user_id'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    credits: integer('credits').notNull().default(0),
    costInr: numeric('cost_inr', { precision: 14, scale: 6 }).notNull().default('0'),
    estimated: boolean('estimated').notNull().default(false),
  },
  (table) => [
    index('ai_usage_events_class_idx').on(table.classId, table.createdAt),
    index('ai_usage_events_student_idx').on(table.studentId, table.subjectId, table.createdAt),
  ],
);

/** Class-level AI switch and yearly credit limit. No row means AI is on for the class, with no limit of its own. */
export const aiClassControls = pgTable('ai_class_controls', {
  classId: uuid('class_id')
    .primaryKey()
    .references(() => classes.id, { onDelete: 'cascade' }),
  aiEnabled: boolean('ai_enabled').notNull(),
  /** Credits the class may use in a contract year. Null means it only shares the school's credits. */
  creditLimit: integer('credit_limit'),
  updatedByAuthUserId: text('updated_by_auth_user_id').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Student-and-subject AI switch. No row means AI is on for that student in that subject. */
export const aiStudentControls = pgTable(
  'ai_student_controls',
  {
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    subjectId: uuid('subject_id')
      .notNull()
      .references(() => subjects.id, { onDelete: 'cascade' }),
    aiEnabled: boolean('ai_enabled').notNull(),
    updatedByAuthUserId: text('updated_by_auth_user_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.studentId, table.subjectId] })],
);

/** Every AI switch change, with who made it and why. */
export const aiControlAudit = pgTable('ai_control_audit', {
  id: uuid('id').defaultRandom().primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  actorAuthUserId: text('actor_auth_user_id').notNull(),
  scope: text('scope').notNull(),
  classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
  studentId: uuid('student_id').references(() => students.id, { onDelete: 'set null' }),
  subjectId: uuid('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
  aiEnabled: boolean('ai_enabled').notNull(),
  /** Set on `class_limit` rows. Null there means the limit was removed. */
  creditLimit: integer('credit_limit'),
  reason: text('reason'),
});

/** A parent's answer about the AI helper, given in their login or on a paper form. No row means nobody was asked. */
export const aiConsents = pgTable('ai_consents', {
  studentId: uuid('student_id')
    .primaryKey()
    .references(() => students.id, { onDelete: 'cascade' }),
  granted: boolean('granted').notNull(),
  source: text('source').notNull(), // parent | school
  guardianName: text('guardian_name').notNull(),
  recordedByAuthUserId: text('recorded_by_auth_user_id').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  studentNoticeAt: timestamp('student_notice_at', { withTimezone: true }),
});

/** Something a person at the school has to look at: a worrying message, or an answer a student reported. */
export const aiSafetyFlags = pgTable(
  'ai_safety_flags',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').references(() => classes.id, { onDelete: 'set null' }),
    subjectId: uuid('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    messageId: uuid('message_id').references(() => aiChatMessages.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(), // alert | report
    category: text('category').notNull(),
    question: text('question').notNull(),
    answer: text('answer'),
    studentNote: text('student_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedByAuthUserId: text('reviewed_by_auth_user_id'),
    reviewNote: text('review_note'),
  },
  (table) => [index('ai_safety_flags_class_idx').on(table.classId, table.createdAt)],
);

export const tenantSchema = {
  aiConsents,
  aiSafetyFlags,
  schoolSettings,
  tenantAuditLogs,
  academicYears,
  staffProfiles,
  bellSchedules,
  bellPeriods,
  rooms,
  classes,
  subjects,
  subjectTeacherAssignments,
  students,
  timetableSlots,
  timetableDrafts,
  timetableDraftSlots,
  lessonCovers,
  announcements,
  attendanceRecords,
  parentBroadcasts,
  behaviorRatings,
  ptaAppointments,
  exams,
  examMarks,
  examSections,
  examSectionMarks,
  studentSubjectGoals,
  knowledgeDocuments,
  knowledgeChunks,
  aiChatSessions,
  aiChatMessages,
  aiDoubtLogs,
  aiUsageEvents,
  aiClassControls,
  aiStudentControls,
  aiControlAudit,
  doubtTickets,
  syllabusTopics,
  homeworkAssignments,
  homeworkSubmissions,
  homeworkSubmissionVersions,
  homeworkSubmissionFiles,
  studentBadges,
  libraryBooks,
  libraryLoans,
  aiSmartNotes,
  feeStructures,
  studentFeeLedgers,
  feePayments,
  feeReminderLogs,
  staffLeaveRequests,
  payrollRuns,
  schoolExpenses,
  inventoryItems,
  busRoutes,
  studentBusAssignments,
  busGpsPings,
  onboardingInvites,
  onboardingRequests,
  staffAttendance,
  staffSalaryStructures,
  schoolHolidays,
  customCategories,
  staffDocuments,
};

export type TenantSchema = typeof tenantSchema;
